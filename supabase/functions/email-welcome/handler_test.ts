import assert from 'node:assert/strict';
import { Buffer } from 'node:buffer';
import { createHmac } from 'node:crypto';
import { HttpError } from '../_shared/http.ts';
import { createWelcomeEmailHandler } from './handler.ts';

const userId = 'bbbbbbbb-0000-4000-8000-000000000001';
const email = 'recipient@example.test';
const secret = 'ab'.repeat(32);
const providerId = 'bbbbbbbb-0000-4000-8000-000000000010';
const sender = 'Mintea <notifications@example.test>';
const request = (method = 'POST') => new Request('https://supabase.example.test/email-welcome', {
  method,
  body: method === 'POST' ? JSON.stringify({
    userId: 'unrelated-user', to: 'different@example.test', idempotencyKey: 'untrusted-key',
  }) : undefined,
});

function fixture({
  env, currentUser = userId, confirmed = true, authenticated = true, allowFixtureSend = true,
  suppression = () => false, response = () => Response.json({ id: providerId }),
}: {
  env?: Record<string, string | undefined>;
  currentUser?: string;
  confirmed?: boolean;
  authenticated?: boolean;
  allowFixtureSend?: boolean;
  suppression?: () => boolean;
  response?: () => Response;
} = {}) {
  const settings: Record<string, string | undefined> = {
    EMAIL_DELIVERY_MODE: 'send',
    MINTEA_WELCOME_EMAIL_ENABLED: 'true',
    MINTEA_WELCOME_EMAIL_IDEMPOTENCY_SECRET: secret,
    MINTEA_NOTIFICATION_EMAIL_ENABLED: 'true',
    MINTEA_APP_URL: 'https://mintea.example.com',
    RESEND_API_KEY: 'synthetic-provider-api-key',
    EMAIL_FROM: sender,
    ...env,
  };
  const calls: string[] = [];
  const sent: { key: string | null; content: Record<string, string> }[] = [];
  const welcome = createWelcomeEmailHandler({
    allowFixtureSend,
    env: (name) => settings[name],
    authenticate() {
      calls.push('authenticate');
      if (!authenticated) throw new HttpError(401, 'Sign-in required');
      return Promise.resolve({
        userId: currentUser,
        loadRecipient() {
          calls.push('recipient');
          return Promise.resolve({ email: ' Recipient@Example.Test ', email_confirmed_at: confirmed ? '2026-12-27T04:40:00.000Z' : undefined });
        },
        isSuppressed(address) {
          calls.push('suppression');
          assert.equal(address, email);
          return Promise.resolve(suppression());
        },
      });
    },
    fetcher(url, init) {
      calls.push('provider');
      assert.equal(url, 'https://api.resend.com/emails');
      assert.equal(init?.method, 'POST');
      assert.equal(init.redirect, 'error');
      assert.equal(init.cache, 'no-store');
      assert.equal(init.signal?.aborted, false);
      sent.push({ key: new Headers(init.headers).get('Idempotency-Key'), content: JSON.parse(String(init.body)) });
      return Promise.resolve(response());
    },
  });
  return { welcome, calls, sent };
}

Deno.test('welcome stays excluded under the production gate with both legacy send switches enabled', async () => {
  const { welcome, calls, sent } = fixture({ allowFixtureSend: false });
  assert.equal((await welcome(request())).status, 503);
  assert.deepEqual(calls, ['authenticate']);
  assert.deepEqual(sent, []);
});

Deno.test('send mode and product email opt-in cannot enable welcome delivery on their own', async () => {
  for (const value of [undefined, 'false', 'TRUE', ' true ']) {
    const { welcome, calls } = fixture({ env: { MINTEA_WELCOME_EMAIL_ENABLED: value, RESEND_API_KEY: undefined } });
    const reply = await welcome(request());
    assert.equal(reply.status, 503);
    assert.deepEqual(await reply.json(), { delivered: false, status: 'paused' });
    assert.deepEqual(calls, ['authenticate']);
  }
});

Deno.test('welcome requires a signed-in caller and local log mode ignores live credentials', async () => {
  const anonymous = fixture({ authenticated: false });
  assert.equal((await anonymous.welcome(request())).status, 401);
  assert.equal((await anonymous.welcome(request('GET'))).status, 405);
  assert.deepEqual(anonymous.calls, ['authenticate']);

  for (const mode of [undefined, 'log']) {
    const simulation = fixture({ env: { EMAIL_DELIVERY_MODE: mode, MINTEA_WELCOME_EMAIL_IDEMPOTENCY_SECRET: undefined } });
    const reply = await simulation.welcome(request());
    assert.deepEqual(await reply.json(), { delivered: false, status: 'log-only' });
    assert.deepEqual(simulation.calls, ['authenticate', 'recipient', 'suppression']);
  }
});

Deno.test('welcome sends to the verified Auth address with a stable keyed identifier', async () => {
  const { welcome, calls, sent } = fixture({ env: { MINTEA_NOTIFICATION_EMAIL_ENABLED: 'false' } });
  for (let attempt = 0; attempt < 2; attempt += 1) {
    const reply = await welcome(request());
    assert.equal(reply.status, 200);
    assert.deepEqual(await reply.json(), { delivered: true, status: 'accepted' });
  }
  const expected = 'welcome/v1/' + createHmac('sha256', Buffer.from(secret, 'hex'))
    .update(`mintea:welcome-email:v1:${userId}`).digest('hex');
  assert.deepEqual(sent.map(({ key }) => key), [expected, expected]);
  assert.deepEqual(calls.slice(0, 4), ['authenticate', 'recipient', 'suppression', 'provider']);
  assert.equal(sent[0].content.to, email);
  assert.equal(sent[0].content.from, sender);
  assert.match(sent[0].content.text, /https:\/\/mintea\.example\.com\//);
  assert.doesNotMatch(JSON.stringify(sent[0]), /bbbbbbbb|different@example\.test|untrusted-key|unrelated-user/);

  for (const other of [
    fixture({ currentUser: 'bbbbbbbb-0000-4000-8000-000000000002' }),
    fixture({ env: { MINTEA_WELCOME_EMAIL_IDEMPOTENCY_SECRET: 'cd'.repeat(32) } }),
  ]) {
    assert.equal((await other.welcome(request())).status, 200);
    assert.notEqual(other.sent[0].key, expected);
  }
});

Deno.test('missing or invalid welcome key material never falls back to a raw identifier', async () => {
  for (const value of [undefined, '', 'ff'.repeat(31), 'gg'.repeat(32), secret + '\n']) {
    const { welcome, calls } = fixture({ env: { MINTEA_WELCOME_EMAIL_IDEMPOTENCY_SECRET: value } });
    const reply = await welcome(request());
    assert.equal(reply.status, 503);
    assert.deepEqual(await reply.json(), { error: 'Welcome email is unavailable' });
    assert.deepEqual(calls, ['authenticate']);
  }
});

Deno.test('unconfirmed, suppressed and unchecked addresses never reach Resend', async () => {
  for (const blocked of [fixture({ confirmed: false }), fixture({ suppression: () => true })]) {
    assert.deepEqual(await (await blocked.welcome(request())).json(), { delivered: false, status: 'suppressed' });
    assert.equal(blocked.calls.includes('provider'), false);
  }
  const failure = fixture({ suppression: () => { throw new Error('Private database message'); } });
  const reply = await failure.welcome(request());
  assert.equal(reply.status, 500);
  assert.deepEqual(await reply.json(), { error: 'Unexpected server error. Please try again.' });
  assert.equal(failure.calls.includes('provider'), false);
});

Deno.test('a provider rejection, redirect, or transport error yields one unconfirmed handoff', async () => {
  for (const response of [
    () => Response.json({ message: 'Do not disclose ' + email }, { status: 422 }),
    () => Response.redirect('https://unexpected.example.test/collect', 307),
    () => Response.json({ id: email }),
    () => { throw new Error('Do not disclose ' + secret); },
  ]) {
    const { welcome, sent } = fixture({ response });
    const reply = await welcome(request());
    assert.equal(reply.status, 502);
    assert.deepEqual(await reply.json(), { error: 'Welcome email handoff could not be confirmed' });
    assert.equal(sent.length, 1);
  }
});
