import { deepStrictEqual as equal, ok, rejects, throws } from 'node:assert/strict';
import { type Claim, type Provider, spinwheelSandbox, summarizeReport } from './spinwheel.ts';
import { type Access, executeCreditRequest, parseAction, simulatedReport } from './run.ts';

const id = 'c1000000-0000-4000-9000-000000000001';
const providerUser = 'c1000000-0000-4000-9000-000000000002';
const connectionId = 'c1000000-0000-4000-9000-000000000003';
const owner = 'c1000000-0000-4000-9000-000000000004';
const time = Date.parse('2026-12-22T12:00:00Z');
const task: Claim = {
  id,
  providerUser,
  connectionId,
  mode: 'spinwheel-sandbox',
  claim: crypto.randomUUID(),
  bureau: 'TransUnion',
  acceptedAt: new Date(time).toISOString(),
  expiresAt: new Date(time + 900000).toISOString(),
  leasedUntil: new Date(time + 45000).toISOString(),
};
const newTask = { ...task, providerUser: null, connectionId: null };
const base = 'https://sandbox-api.spinwheel.io/v1/users';
const user = base + '/' + providerUser;
const cache = base + '?extUserId=' + id;
const metadata = { userId: providerUser, extUserId: id, connectionId };
const detail = {
  sourceBureau: 'TransUnion',
  model: 'VANTAGE_SCORE_4_0',
  creditScore: 712,
  reportedDate: '2026-12-21',
  factors: [{ code: 'ABC', description: 'explain: Extra. factor: Age of accounts. cando: Extra.' }, {
    description: 'account 99999999',
  }],
};
const report = {
  type: '1_BUREAU.FULL',
  sourceBureau: 'TransUnion',
  reportStatus: { status: 'SUCCESS' },
  updatedOn: time,
  creditScoreDetails: [detail],
  profile: { firstName: 'private' },
  summary: { securedDebtLiabilitiesCount: 2, unsecuredDebtLiabilitiesCount: 1 },
  inquiries: [{ name: 'secret' }],
  bankruptcies: [],
};
const profile = { ...metadata, creditReports: [report], networkToken: 'private' };
const reply = (data: unknown, status = 200) =>
  Response.json({ status: { code: status, desc: 'success' }, data }, { status });
const valid = {
  bureau: 'TransUnion',
  model: 'VANTAGE_SCORE_4_0',
  score: 712,
  asOf: '2026-12-21',
  reportedOn: '2026-12-22',
  inquiries: 1,
  bankruptcies: 0,
  secured: 2,
  unsecured: 1,
  factors: ['Age of accounts.'],
};
function mock(...responses: Response[]) {
  const calls: { url: string; method: string; body: unknown }[] = [];
  const request: typeof fetch = (input, init) => {
    equal(new Headers(init?.headers).get('Authorization'), 'Bearer fixture');
    equal(init?.redirect, 'error');
    equal(init?.cache, 'no-store');
    ok(init?.signal);
    calls.push({
      url: String(input),
      method: init?.method ?? 'GET',
      body: init?.body ? JSON.parse(String(init.body)) : null,
    });
    const response = responses.shift();
    return response ? Promise.resolve(response) : Promise.reject(new Error('No response'));
  };
  const send = spinwheelSandbox({ request, apiKey: 'fixture', phone: '+12025550123', now: () => time });
  return { calls, send };
}
Deno.test('Sandbox SMS uses a server-selected test profile, recorded written consent and ephemeral verification code', async () => {
  const sms = { codeExpiresAt: time + 300000 };
  const { calls, send } = mock(
    reply({ ...metadata, connectionStatus: 'IN_PROGRESS', sms }, 201),
    reply({ ...metadata, connectionStatus: 'SUCCESS', networkToken: 'private' }),
  );
  equal(await send(newTask, 'connect'), {
    connection: { providerUser, connectionId, challengeUntil: new Date(sms.codeExpiresAt).toISOString() },
  });
  equal(await send(task, 'verify', '123456'), {});
  equal(calls, [{
    url: base + '/connect/sms',
    method: 'POST',
    body: {
      extUserId: id,
      phoneNumber: '+12025550123',
      dateOfBirth: '1967-06-08',
      audit: { consentTimestamp: task.acceptedAt, tosLanguage: 'en', tosVersion: 'v1.1', consentType: 'WRITTEN' },
    },
  }, { url: user + '/connect/sms/verify', method: 'POST', body: { code: '123456' } }]);
});
Deno.test('A single explicit request pins bureau and model, cached reads never order a second pull', async () => {
  const { send, calls } = mock(reply(profile), reply(profile));
  equal(await send(task, 'pull'), { report: valid });
  equal(await send(task, 'read'), { report: valid });
  equal(calls, [{
    url: user + '/debtProfile',
    method: 'POST',
    body: {
      creditReport: { sourceBureau: task.bureau, type: report.type },
      creditScore: { sourceBureau: task.bureau, model: detail.model },
    },
  }, { url: cache, method: 'GET', body: null }]);
  const cannotScore = summarizeReport(
    { ...profile, creditReports: [{ ...report, creditScoreDetails: [] }] },
    task,
    time,
  );
  equal(cannotScore.score, null);
  equal(cannotScore.asOf, null);
});
Deno.test('Wrong identity, unrelated bureau, stale authorization, provider errors and partial files fail closed', async () => {
  for (
    const patch of [
      { userId: owner },
      { extUserId: owner },
      { creditReports: [report, report] },
      ...[
        { sourceBureau: 'Equifax' },
        { reportStatus: { status: 'FROZEN_REPORT' } },
        { updatedOn: time + 120000 },
        { type: 'partial' },
        ...[{ sourceBureau: 'Equifax' }, { model: 'FICO_SCORE_8' }, { creditScore: 880 }, {
          reportedDate: '2026-02-30',
        }, { reportedDate: '2027-12-21' }].map((fields) => ({ creditScoreDetails: [{ ...detail, ...fields }] })),
      ].map((fields) => ({ creditReports: [{ ...report, ...fields }] })),
    ]
  ) {
    await rejects(mock(reply({ ...profile, ...patch })).send(task, 'pull'));
  }
  for (const code of [206, 400, 401, 403, 429, 500]) await rejects(mock(reply(profile, code)).send(task, 'read'));
  for (
    const patch of [{ providerUser: '../../other' }, { leasedUntil: task.acceptedAt }, {
      expiresAt: task.acceptedAt,
    }]
  ) {
    const { send, calls } = mock();
    await rejects(send({ ...task, ...patch }, 'pull'));
    equal(calls, []);
  }
  for (
    const patch of [{ userId: owner }, { connectionId: owner }, { extUserId: owner }, {
      connectionStatus: 'FAILED',
    }]
  ) {
    await rejects(
      mock(reply({ ...metadata, connectionStatus: 'SUCCESS', ...patch })).send(task, 'verify', '123456'),
    );
  }
});
Deno.test('PDF is gated on rechecking the matching profile, MIME, size and file boundaries', async () => {
  const bytes = new TextEncoder().encode('%PDF-1.7\nfixture\n%%EOF\n');
  const file = (body: Uint8Array | string, type = 'application/pdf', size = bytes.length) =>
    new Response(body as BodyInit, { headers: { 'content-type': type, 'content-length': String(size) } });
  const { send, calls } = mock(reply(profile), file(bytes));
  equal(await send(task, 'pdf'), { pdf: bytes });
  equal(calls.map((c) => c.url), [cache, user + '/creditReport']);
  for (
    const invalid of [
      file('fake'),
      file('%PDF-1.7'),
      file(bytes, 'text/html'),
      file(bytes, 'application/pdf', 6000000),
    ]
  ) {
    await rejects(mock(reply(profile), invalid).send(task, 'pdf'));
  }
  const mismatch = mock(reply({ ...profile, userId: owner }));
  await rejects(mismatch.send(task, 'pdf'));
  equal(mismatch.calls.length, 1);
});
Deno.test('Revocation resolves the exact enrollment and never deletes another provider user', async () => {
  const good = mock(reply(profile), reply(null));
  equal(await good.send(newTask, 'revoke'), {});
  equal(good.calls.map((c) => [c.method, c.url]), [['GET', cache], ['DELETE', user]]);
  for (const fields of [{ extUserId: owner }, { userId: owner }]) {
    const wrong = mock(reply({ ...profile, ...fields }));
    await rejects(wrong.send(task, 'revoke'));
    equal(wrong.calls.length, 1);
  }
  await rejects(mock(new Response('Missing', { status: 404 })).send(task, 'revoke'));
  const gone = Response.json({ status: { code: 404, desc: 'User not found' } }, { status: 404 });
  equal(await mock(reply(profile), gone).send(task, 'revoke'), {});
});
Deno.test('Browser cannot specify credentials, owner, issuer endpoint, private identity fields or a different model', () => {
  const validRequest = { action: 'connect', viewer: owner, bureau: 'TransUnion', disclosure: '2026-12-22' };
  equal(parseAction(validRequest, owner), { action: 'connect', bureau: 'TransUnion', disclosure: '2026-12-22' });
  for (
    const fields of [
      { viewer: id },
      { action: 'end' },
      { bureau: 'Experian' },
      { disclosure: 'old' },
      { id },
      { providerUser },
      { phoneNumber: '123' },
      { model: 'FICO' },
      { key: 'fixture' },
      { mode: 'production' },
      { dateOfBirth: '1990-01-01' },
    ]
  ) {
    throws(() => parseAction({ ...validRequest, ...fields }, owner));
  }
  throws(() => parseAction({ viewer: owner, action: 'verify', id, code: '12345' }, owner));
});
Deno.test('Storage commit is required and a stale claim cannot return data, IDs, provider errors or PDFs', async () => {
  const access: Access = {
    status: () => Promise.resolve({ phase: 'verified', id, bureau: task.bureau, mode: task.mode }),
    claim: () => Promise.resolve(task),
    finish: () => Promise.resolve(false),
  };
  const request = { action: 'pull', id, bureau: task.bureau, disclosure: '2026-12-22' } as const;
  const provider: Provider = () => Promise.resolve({ report: summarizeReport(profile, task, time) });
  await rejects(executeCreditRequest(access, request, () => provider), /could not be verified/);
  await rejects(
    executeCreditRequest(access, request, () => () => Promise.reject(new Error('private'))),
    /could not be verified/,
  );
  equal(await executeCreditRequest({ ...access, finish: () => Promise.resolve(true) }, request, () => provider), {
    report: valid,
  });
  equal(
    await executeCreditRequest({ ...access, claim: () => Promise.resolve({ waiting: true }) }, {
      id,
      action: 'revoke',
    }, () => null),
    { closing: true },
  );
  equal(await executeCreditRequest(access, { action: 'status' }, () => null), {
    status: { phase: 'close', id, bureau: task.bureau, mode: task.mode },
  });
});
Deno.test('Local-only illustration stays separate from partner responses and rejects any other verifier', async () => {
  const sample = { ...task, mode: 'simulator' } as const;
  await rejects(simulatedReport(task, 'connect'));
  await rejects(simulatedReport(sample, 'verify', '123456'));
  equal(await simulatedReport(sample, 'verify', '000000'), {});
  equal((await simulatedReport(sample, 'read')).report?.score, 738);
  await rejects(simulatedReport(sample, 'pdf'));
});
