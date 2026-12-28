import assert from 'node:assert/strict';
import { EmailDeliveryError, sendEmail } from './email.ts';

const message = {
  to: 'reader@example.test', subject: 'Mintea update', html: '<p>Open Mintea</p>', text: 'Open Mintea',
  idempotencyKey: 'notification/fixture',
};
const config = { apiKey: 'fixture-key', from: 'dispatch@example.test' };

function quotaResponse(name: string, retryAfter = '2') {
  return Response.json({ statusCode: 429, name, message: 'Private diagnostics for reader@example.test' }, {
    status: 429, headers: { 'Retry-After': retryAfter },
  });
}

async function expectDelay(response: Response, seconds: number) {
  await assert.rejects(sendEmail(message, { config, fetcher: async () => response }), error => {
    assert.ok(error instanceof EmailDeliveryError);
    assert.equal(error.status, 429);
    assert.equal(error.message, 'Email provider returned 429');
    assert.equal(error.retryAfterSeconds, seconds);
    return true;
  });
}

Deno.test('Resend daily quotas use midnight UTC, with a minimum and conservative provider hints', async () => {
  const originalNow = Date.now;
  try {
    Date.now = () => Date.parse('2026-12-31T12:34:56.789Z');
    await expectDelay(quotaResponse('daily_quota_exceeded'), 41_104);
    await expectDelay(quotaResponse('daily_quota_exceeded', '45000'), 45_000);
    await expectDelay(quotaResponse('daily_quota_exceeded', 'Fri, 01 Jan 2027 01:00:00 GMT'), 44_704);
    await expectDelay(quotaResponse('daily_quota_exceeded', '90000'), 86_400);

    Date.now = () => Date.parse('2026-12-31T23:59:30.000Z');
    await expectDelay(quotaResponse('daily_quota_exceeded', '0'), 60);
    Date.now = () => Number.NaN;
    await expectDelay(quotaResponse('daily_quota_exceeded'), 86_400);
  } finally {
    Date.now = originalNow;
  }
});

Deno.test('Resend monthly quotas use the existing maximum delay', async () => {
  await expectDelay(quotaResponse('monthly_quota_exceeded', '90'), 86_400);
  await expectDelay(quotaResponse('monthly_quota_exceeded', '172800'), 86_400);
});

Deno.test('ordinary and invalid Resend replies retain the bounded Retry-After behavior', async () => {
  const originalNow = Date.now;
  try {
    Date.now = () => Date.parse('2026-02-28T10:00:00.100Z');
    await expectDelay(quotaResponse('rate_limit_exceeded', 'Sat, 28 Feb 2026 10:02:01 GMT'), 121);
    await expectDelay(quotaResponse('rate_limit_exceeded', 'Sat, 28 Feb 2026 09:59:59 GMT'), 60);
    await expectDelay(quotaResponse('rate_limit_exceeded', 'Sun, 29 Feb 2026 10:02:01 GMT'), 60);
    await expectDelay(quotaResponse('rate_limit_exceeded', 'Sun, 28 Feb 2026 10:02:01 GMT'), 60);
  } finally {
    Date.now = originalNow;
  }

  for (const body of [null, '{"name":"monthly_quota_exceeded"', '{"error":{"name":"monthly_quota_exceeded"}}',
    '"monthly_quota_exceeded"', new Uint8Array([0xff])]) {
    await expectDelay(new Response(body, { status: 429, headers: { 'Retry-After': '75' } }), 75);
  }
});

Deno.test('Resend quota evidence is capped by bytes even without a length header', async () => {
  const payload = JSON.stringify({ name: 'monthly_quota_exceeded', message: 'é'.repeat(2100) });
  await expectDelay(new Response(payload, { status: 429 }), 60);
  await expectDelay(new Response('{"name":"monthly_quota_exceeded"}', {
    status: 429, headers: { 'Content-Length': '5000', 'Retry-After': '75' },
  }), 75);
});

Deno.test('Resend quota reads cancel stalled bodies without waiting for cancellation to finish', async () => {
  let cancelled = false;
  let finish!: () => void;
  const body = new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"name":"monthly_quota_exceeded"}'));
      finish = () => controller.close();
    },
    cancel() {
      cancelled = true;
      return new Promise(() => {});
    },
  });
  const fallback = setTimeout(() => { if (!cancelled) finish(); }, 2_000);
  try {
    await expectDelay(new Response(body, { status: 429, headers: { 'Retry-After': '75' } }), 75);
    assert.equal(cancelled, true);
    assert.equal(body.locked, false);
  } finally {
    clearTimeout(fallback);
  }
});
