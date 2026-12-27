import { handler, HttpError, json } from '../_shared/http.ts';
import { serviceClient } from '../_shared/supabase.ts';
import { acceptsNotice, storeNotice, storeVerifier } from '../connect-billing/revenuecat.ts';
import { billingDatabase, persistEvent, settleStripe, unavailable } from '../connect-billing/repository.ts';
import { stripeAdapter } from '../connect-billing/stripe.ts';

const rejected = () => new HttpError(401, 'Invalid notification.');
const maxBytes = 512 * 1024;

async function readBody(req: Request) {
  if (Number(req.headers.get('content-length')) > maxBytes) throw new HttpError(413, 'Notification too large.');
  const reader = req.body?.getReader();
  if (!reader) throw rejected();
  let length = 0;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  let raw = '';
  for (;;) {
    const next = await reader.read();
    if (next.done) return raw + decoder.decode();
    length += next.value.byteLength;
    if (length > maxBytes) { await reader.cancel(); throw new HttpError(413, 'Notification too large.'); }
    raw += decoder.decode(next.value, { stream: true });
  }
}

Deno.serve(handler(async req => {
  if (req.method !== 'POST') throw new HttpError(405, 'Use POST.');
  const get = (key: string) => Deno.env.get(key);
  const signature = req.headers.get('stripe-signature');
  const auth = req.headers.get('authorization');
  try {
    if (signature) {
      if (auth) throw rejected();
      const stripe = stripeAdapter(get);
      if (!stripe) throw rejected();
      // Verify the unaltered body before interpreting any session or invoice.
      const outcome = await stripe.webhook(await readBody(req), signature);
      if (outcome.kind !== 'ignored') await settleStripe(billingDatabase(serviceClient()), outcome);
    } else {
      if (!acceptsNotice(get, auth)) throw rejected();
      const raw = await readBody(req);
      let parsed: unknown;
      try { parsed = JSON.parse(raw); } catch { throw rejected(); }
      const notice = storeNotice(get, parsed);
      if (notice) {
        const event = await storeVerifier(get).verify(notice.subject, notice.source, notice);
        if (!event) throw unavailable();
        await persistEvent(billingDatabase(serviceClient()), event);
      }
    }
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (error instanceof Error && error.message === 'Stripe webhook signature is invalid.') throw rejected();
    // Temporary failures should be delivered again. Don't log payloads or credentials.
    throw unavailable();
  }
  const result = json({ received: true });
  result.headers.set('Cache-Control', 'no-store');
  return result;
}));
