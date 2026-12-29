import assert from 'node:assert/strict';
import { createHash, createHmac } from 'node:crypto';
import { alertUnsubscribe } from './alertUnsubscribe.ts';
import { sendEmail } from './email.ts';

const origin = 'https://project.example.com';
const secret = '0f'.repeat(32);
const userId = 'c1000000-0000-4000-8000-000000000001';
const input = { userId, idempotencyKey: `notification/${userId}/1`, email: 'Reader+alerts@example.test' };
const env = (name: string): string | undefined => ({
  SUPABASE_URL: 'HTTPS://Project.Example.com/', MINTEA_ALERT_UNSUBSCRIBE_SECRET: secret,
} as Record<string, string>)[name];

Deno.test('alert unsubscribe uses a purpose-bound stable HMAC and stores a digest of the ASCII token', async () => {
  const result = await alertUnsubscribe(input, env);
  const token = createHmac('sha256', Buffer.from(secret, 'hex'))
    .update(JSON.stringify(['mintea:alert-unsubscribe:v1', userId, input.idempotencyKey, input.email.toLowerCase()]))
    .digest('hex');
  assert.deepEqual(result, {
    url: `${origin}/functions/v1/notification-email-feedback/unsubscribe?token=${token}`,
    token,
    digest: createHash('sha256').update(token, 'ascii').digest('hex'),
  });
  assert.deepEqual(await alertUnsubscribe({ ...input, email: ` ${input.email.toUpperCase()} ` }, env), result);
  for (const change of [{ userId: userId.slice(0, -1) + '2' }, { idempotencyKey: input.idempotencyKey.slice(0, -1) + '2' },
    { email: 'another@example.test' }]) {
    assert.notEqual((await alertUnsubscribe({ ...input, ...change }, env)).digest, result.digest);
  }
  assert.notEqual((await alertUnsubscribe(input, (name) =>
    name === 'MINTEA_ALERT_UNSUBSCRIBE_SECRET' ? 'f0'.repeat(32) : env(name))).digest, result.digest);
  assert.doesNotMatch(result.url, /c1000000|Reader|example\.test|notification%2F/i);
});

Deno.test('alert unsubscribe rejects invalid Edge configuration or delivery scopes with fixed errors', async () => {
  for (const site of [undefined, '', 'http://project.example.com', 'https://localhost', 'https://127.0.0.1',
    `${origin}:443`, `${origin}/elsewhere`, `${origin}?secret=privateHint`, `${origin}#privateHint`,
    'https://user:privateHint@project.example.com']) {
    await assert.rejects(alertUnsubscribe(input, (name) => name === 'SUPABASE_URL' ? site : env(name)),
      { message: 'Alert unsubscribe needs a public HTTPS Supabase URL' });
  }
  for (const invalid of [undefined, '', 'f'.repeat(63), 'z'.repeat(64), `${secret}\n`]) {
    await assert.rejects(alertUnsubscribe(input, (name) => name === 'MINTEA_ALERT_UNSUBSCRIBE_SECRET' ? invalid : env(name)),
      { message: 'Alert unsubscribe requires a configured 32-byte secret' });
  }
  for (const change of [{ userId: '' }, { idempotencyKey: '' }, { idempotencyKey: 'x'.repeat(257) },
    { email: 'Display Name <reader@example.test>' }, { email: 'a@example.test\nb@example.test' }]) {
    await assert.rejects(alertUnsubscribe({ ...input, ...change }, env),
      { message: 'Alert unsubscribe requires a valid delivery scope' });
  }
});

Deno.test('email handoff includes only the fixed one-click headers for a valid project opt-out URL', async () => {
  const { url } = await alertUnsubscribe(input, env);
  const requests: Record<string, unknown>[] = [];
  const options = { env, config: { apiKey: 'fixture-key', from: 'Mintea <mintea@example.test>' },
    fetcher: (_url: string | URL | Request, init?: RequestInit) => {
      assert.equal(new Headers(init?.headers).has('List-Unsubscribe'), false);
      requests.push(JSON.parse(String(init?.body)));
      return Promise.resolve(Response.json({ id: 'fixture_delivery' }));
    } };
  const mail = { to: input.email, subject: 'An update from Mintea', html: '<p>Open Mintea</p>', text: 'Open Mintea',
    idempotencyKey: input.idempotencyKey };
  await sendEmail({ ...mail, unsubscribeUrl: url }, options);
  assert.deepEqual(requests[0].headers, {
    'List-Unsubscribe': `<${url}>`, 'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  });
  await sendEmail(mail, options);
  assert.equal('headers' in requests[1], false);

  const token = new URL(url).searchParams.get('token');
  for (const unsubscribeUrl of ['', url.replace('project.', 'elsewhere.'), url.replace('https:', 'http:'),
    url.replace('/functions/v1/', '/'), url.replace('/unsubscribe?', '/unsubscribe/?'), `${url} `, `${url}\r\nX-Fake: value`,
    `${url}#x`, `${url}&token=${token}`, url.replace('token=', 'email=reader@example.test&token='),
    url.replace(String(token), 'A'.repeat(64)), url.replace(String(token), '%61'.repeat(64))]) {
    await assert.rejects(sendEmail({ ...mail, unsubscribeUrl }, options), { message: 'Email unsubscribe URL is invalid' });
  }
  assert.equal(requests.length, 2);
});
