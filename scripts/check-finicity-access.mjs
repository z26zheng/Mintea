import { pathToFileURL } from 'node:url';
import { hasDuplicateFinicityFields } from './bank-feed/finicity-json.mjs';

const origin = 'https://api.finicity.com';
const maximumProofBytes = 64 * 1024;

function credential(value) {
  return typeof value === 'string' && value.length > 0 && value.length <= 4096 && !/[^\x21-\x7e]/.test(value);
}

export async function checkFinicityAccess(env, request = fetch) {
  const {
    MINTEA_FINICITY_SANDBOX_APP_KEY: key,
    MINTEA_FINICITY_SANDBOX_PARTNER_ID: partnerId,
    MINTEA_FINICITY_SANDBOX_PARTNER_SECRET: partnerSecret,
    MINTEA_FINICITY_TEST_CUSTOMER: customerId,
    MINTEA_FINICITY_TEST_USERNAME: username,
  } = env;
  if (env.MINTEA_FINICITY_ACCESS_QA !== '1' || env.NODE_TLS_REJECT_UNAUTHORIZED === '0' ||
      ![key, partnerId, partnerSecret].every(credential) ||
      typeof customerId !== 'string' || !/^[1-9]\d{0,15}$/.test(customerId) ||
      !Number.isSafeInteger(Number(customerId)) ||
      typeof username !== 'string' || !/^[A-Za-z0-9_-]{6,255}$/.test(username)) {
    return { error: 'invalid_configuration' };
  }

  const signal = AbortSignal.timeout(15_000);
  let remaining = maximumProofBytes;
  async function send(url, init) {
    signal.throwIfAborted();
    const response = await request(url, {
      ...init,
      cache: 'no-store',
      credentials: 'omit',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
      signal,
    });
    const type = response.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
    if (signal.aborted || response.redirected || (response.url && response.url !== url) ||
        response.status !== 200 || type !== 'application/json' ||
        !response.body || Number(response.headers.get('content-length')) > remaining) {
      void response.body?.cancel().catch(() => {});
      signal.throwIfAborted();
      return null;
    }
    const reader = response.body.getReader();
    const stop = () => { void reader.cancel().catch(() => {}); };
    const decoder = new TextDecoder('utf-8', { fatal: true });
    let text = '';
    signal.addEventListener('abort', stop, { once: true });
    try {
      for (;;) {
        const { done, value } = await reader.read();
        signal.throwIfAborted();
        if (done) break;
        remaining -= value.byteLength;
        if (remaining < 0) return null;
        text += decoder.decode(value, { stream: true });
      }
      text += decoder.decode();
      const body = JSON.parse(text, (key, value, context) => {
        if ((key === 'displaying' || key === 'found') && typeof value === 'number' && context?.source !== '1') return null;
        return value;
      });
      return hasDuplicateFinicityFields(text) ? null : body;
    } finally {
      signal.removeEventListener('abort', stop);
      stop();
      reader.releaseLock();
    }
  }

  const headers = { Accept: 'application/json', 'Finicity-App-Key': key };
  let failure = 'sandbox_authentication_failed';
  try {
    // Mastercard locks the partner after repeated failures. Authenticate once.
    const auth = await send(origin + '/aggregation/v2/partners/authentication', {
      method: 'POST',
      headers: { ...headers, 'Content-Type': 'application/json' },
      body: JSON.stringify({ partnerId, partnerSecret }),
    });
    if (!credential(auth?.token)) return { error: failure };

    failure = 'testing_customer_unverified';
    const lookupUrl = new URL('/aggregation/v1/customers', origin);
    lookupUrl.search = new URLSearchParams({ type: 'testing', username }).toString();
    const page = await send(lookupUrl.href, {
      method: 'GET',
      headers: { ...headers, 'Finicity-App-Token': auth.token },
    });
    if (page?.displaying !== 1 || page.moreAvailable !== false || (page.found !== undefined && page.found !== 1) ||
        !Array.isArray(page.customers) || page.customers.length !== 1) return { error: failure };

    const [customer] = page.customers;
    if (customer?.id !== customerId || customer.username !== username || customer.type !== 'testing') {
      return { error: failure };
    }
    return { status: 'testing_customer_verified' };
  } catch {
    return { error: signal.aborted ? 'timeout' : failure };
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const result = process.argv.length === 2
    ? await checkFinicityAccess(process.env)
    : { error: 'invalid_configuration' };
  if ('error' in result) {
    console.error(JSON.stringify(result));
    process.exitCode = 1;
  } else {
    console.log(JSON.stringify(result));
  }
}
