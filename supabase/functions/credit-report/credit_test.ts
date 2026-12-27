import { deepStrictEqual as equal, notEqual, ok, rejects, throws } from 'node:assert/strict';
import { type Claim, creditReviewKey, isFileRevision, type Provider, type Result, spinwheelSandbox, summarizeReport } from './spinwheel.ts';
import { type Access, executeCreditRequest, parseAction, simulatedReport } from './run.ts';

const id = 'c1000000-0000-4000-9000-000000000001';
const providerUser = 'c1000000-0000-4000-9000-000000000002';
const connectionId = 'c1000000-0000-4000-9000-000000000003';
const owner = 'c1000000-0000-4000-9000-000000000004';
const reviewSession = 'c1000000-0000-4000-9000-000000000005';
const reviewSecret = '3e'.repeat(32);
const time = Date.parse('2026-12-22T12:00:00Z');
const task = {
  id,
  providerUser,
  connectionId,
  mode: 'spinwheel-sandbox',
  claim: crypto.randomUUID(),
  bureau: 'TransUnion',
  acceptedAt: new Date(time).toISOString(),
  expiresAt: new Date(time + 900000).toISOString(),
  challengeUntil: new Date(time + 300000).toISOString(),
  leasedUntil: new Date(time + 45000).toISOString(),
} satisfies Claim;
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
const partial = (data: unknown) => Response.json({ status: { code: 200, desc: 'success' }, data }, { status: 206 });
const valid = {
  bureau: 'TransUnion',
  model: 'VANTAGE_SCORE_4_0',
  score: 712,
  asOf: '2026-12-21',
  reportedOn: '2026-12-22',
  fileDateKind: 'updated',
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
  const provider = (options: { reviewKey?: Uint8Array; reviewSession?: string | null } = {}) =>
    spinwheelSandbox({
      request, apiKey: 'fixture', phone: '+12025550123', now: () => time,
      reviewKey: creditReviewKey(reviewSecret), reviewSession, ...options,
    });
  return { calls, send: provider(), provider };
}
function revisionOf(result: Result) {
  const revision = result.report?.fileRevision;
  ok(isFileRevision(revision));
  return revision;
}
function summaryOf(result: Result) {
  ok(result.report);
  const { fileRevision: _fileRevision, ...summary } = result.report;
  return summary;
}
const pdfReview = { fileRevision: revisionOf(await mock(reply(profile)).send(task, 'read')) };
Deno.test('Sandbox SMS uses a server-selected test profile, recorded written consent and ephemeral verification code', async () => {
  const sms = { codeExpiresAt: time + 300000 };
  const { calls, send } = mock(
    reply({ ...metadata, connectionStatus: 'IN_PROGRESS', sms }, 201),
    reply({ ...metadata, connectionStatus: 'SUCCESS', networkToken: 'private' }),
  );
  equal(await send(newTask, 'connect'), {
    connection: { providerUser, connectionId, challengeUntil: new Date(sms.codeExpiresAt).toISOString() },
  });
  equal(await send(task, 'verify', { code: '123456' }), {});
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
  equal(await send(task, 'pull'), { report: { ...valid, ...pdfReview } });
  equal(await send(task, 'read'), { report: { ...valid, ...pdfReview } });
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
Deno.test('An available older file preserves its provider timestamp and separate score date', async () => {
  const earlier = { ...report, updatedOn: Date.parse('2026-12-10T00:00:00Z'), createdOn: Date.parse('2026-12-03T00:00:00Z'),
    creditScoreDetails: [{ ...detail, reportedDate: '2026-12-01' }] };
  const olderProfile = { ...profile, creditReports: [earlier] };
  const availableOnCreation = { ...profile, creditReports: [{ ...earlier, updatedOn: undefined }] };
  const pdf = '%PDF-1.7\nfixture\n%%EOF\n';
  const { send, calls } = mock(reply(olderProfile), reply(availableOnCreation), reply(olderProfile), new Response(pdf, {
    headers: { 'content-type': 'application/pdf' },
  }), reply(olderProfile));
  const reviewed = await send(task, 'read');
  equal(summaryOf(reviewed), { ...valid, reportedOn: '2026-12-10', asOf: '2026-12-01' });
  equal(summaryOf(await send(task, 'read')), { ...valid, reportedOn: '2026-12-03', fileDateKind: 'created', asOf: '2026-12-01' });
  equal(new TextDecoder().decode((await send(task, 'pdf', { fileRevision: revisionOf(reviewed) })).pdf), pdf);
  equal(calls.map(({ method, url }) => [method, url]), [
    ['GET', cache], ['GET', cache], ['GET', cache], ['GET', user + '/creditReport'], ['GET', cache],
  ]);
});
Deno.test('Wrong identity, ambiguous reports, expired access and malformed provider responses fail closed', async () => {
  for (
    const patch of [
      { userId: owner },
      { extUserId: owner },
      { connectionId: owner },
      { creditReports: [report, report] },
      ...[
        { updatedOn: time + 120000 },
        ...[{ creditScore: 880 }, {
          reportedDate: '2026-02-30',
        }, { reportedDate: '2027-12-21' }].map((fields) => ({ creditScoreDetails: [{ ...detail, ...fields }] })),
      ].map((fields) => ({ creditReports: [{ ...report, ...fields }] })),
    ]
  ) {
    await rejects(mock(reply({ ...profile, ...patch })).send(task, 'pull'));
  }
  for (const code of [400, 401, 403, 429, 500]) await rejects(mock(reply(profile, code)).send(task, 'read'));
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
      mock(reply({ ...metadata, connectionStatus: 'SUCCESS', ...patch })).send(task, 'verify', { code: '123456' }),
    );
  }
});
Deno.test('Partial profiles preserve identity checks and withhold cached reports', async () => {
  const frozen = { ...report, reportStatus: { status: 'FROZEN_REPORT' } };
  equal(await mock(partial({ ...profile, creditReports: [frozen] })).send(task, 'read'), { reportState: 'frozen' });
  const cachedFrozen = { ...report, connectionStatus: {
    statusCode: 2000, description: 'Frozen credit report detected.', isAuthSuccessful: true, dataStatus: { status: 'COMPLETED' },
  } };
  const blocked = { ...profile, creditReports: [cachedFrozen] };
  const access: Access = {
    status: () => Promise.resolve({ phase: 'available', id, bureau: task.bureau, mode: task.mode }),
    claim: () => Promise.resolve(task),
    finish: (_task, result) => {
      equal(result, { reportState: 'frozen' });
      return Promise.resolve(true);
    },
  };
  const { send, calls } = mock(partial(blocked));
  equal(await executeCreditRequest(access, { action: 'read', id }, () => send), { reportState: 'frozen' });
  equal(calls.map((call) => [call.method, call.url]), [['GET', cache]]);
  equal(await mock(partial(profile)).send(task, 'read'), { reportState: 'unavailable' });
  equal(await mock(partial(metadata)).send(task, 'read'), { reportState: 'unavailable' });
  for (const response of [partial(blocked), reply(blocked), partial(profile)]) {
    const { send, calls } = mock(response);
    equal(await send(task, 'pdf', pdfReview), { pdfState: 'review-required' });
    equal(calls.map((call) => call.url), [cache]);
  }
  await rejects(mock(partial({ ...metadata, userId: owner })).send(task, 'read'));
});

Deno.test('A complete profile can omit the score, while unfinished provider data stays hidden', async () => {
  equal(await mock(reply({ ...metadata })).send(task, 'pull'), { reportState: 'pending' });
  equal(await mock(reply({ ...profile, creditReports: [{ ...report, sourceBureau: 'Equifax' }] })).send(task, 'pull'),
    { reportState: 'unavailable' });
  const otherModel = { ...detail, model: 'FICO_SCORE_8' };
  equal(summaryOf(await mock(reply({ ...profile, creditReports: [{ ...report, creditScoreDetails: [otherModel, detail] }] }))
    .send(task, 'read')), valid);
  for (const incomplete of [
    otherModel,
    { ...detail, model: undefined },
    { ...detail, creditScore: undefined },
    { ...detail, reportedDate: undefined },
  ]) {
    const missing = mock(reply({ ...profile, creditReports: [{ ...report, creditScoreDetails: [incomplete] }] }));
    equal(summaryOf(await missing.send(task, 'read')), { ...valid, score: null, asOf: null, factors: [] });
  }
  for (const [connectionStatus, reportState] of [
    [{ dataStatus: { status: 'IN_PROGRESS' } }, 'pending'],
    [{ dataStatus: { status: 'ERROR' } }, 'unavailable'],
    [{ isValid: false }, 'unavailable'],
  ] as const) {
    const incomplete = { ...profile, creditReports: [{ ...report, connectionStatus }] };
    equal(await mock(reply(incomplete)).send(task, 'read'), { reportState });
    const pdf = mock(reply(incomplete));
    equal(await pdf.send(task, 'pdf', pdfReview), { pdfState: 'review-required' });
    equal(pdf.calls.map((call) => call.url), [cache]);
  }
  const flagged = { ...report, reportStatus: { status: 'FRAUD_INDICATOR' },
    connectionStatus: { dataStatus: { status: 'IN_PROGRESS' } } };
  equal(await mock(reply({ ...profile, creditReports: [flagged] })).send(task, 'read'), { reportState: 'unavailable' });
});

Deno.test('Documented order responses distinguish an in-flight pull from blocked or rate-limited reports', async () => {
  const concurrent = Response.json({ status: 429, error: 'Only one concurrent request is allowed per user' }, { status: 429 });
  const order = mock(concurrent, reply(profile));
  equal(await order.send(task, 'pull'), { reportState: 'pending' });
  equal(await order.send(task, 'read'), { report: { ...valid, ...pdfReview } });
  equal(order.calls.map((call) => [call.method, call.url]), [['POST', user + '/debtProfile'], ['GET', cache]]);
  for (const [code, desc, reportState] of [
    [400, 'FROZEN_REPORT', 'frozen'],
    [400, 'LOCKED_REPORT', 'unavailable'],
    [400, 'MANUAL_REVIEW_REQUIRED', 'unavailable'],
    [404, 'CREDIT_REPORT_NOT_FOUND', 'unavailable'],
    [409, 'REFERRED_FILE', 'unavailable'],
  ] as const) {
    const blocked = Response.json({ status: { code, desc }, data: profile }, { status: code });
    equal(await mock(blocked).send(task, 'pull'), { reportState });
  }
  const limit = Response.json({ status: { code: 429, desc: 'DAILY_USER_REQUEST_LIMIT_REACHED' } }, { status: 429 });
  await rejects(mock(limit).send(task, 'pull'), /could not be verified/);
});
Deno.test('PDF is gated on rechecking the matching profile, MIME, size and file boundaries', async () => {
  const bytes = new TextEncoder().encode('%PDF-1.7\nfixture\n%%EOF\n');
  const file = (body: Uint8Array | string, type = 'application/pdf', size = bytes.length) =>
    new Response(body as BodyInit, { headers: { 'content-type': type, 'content-length': String(size) } });
  const { send, calls } = mock(reply(profile), file(bytes), reply(profile));
  equal(await send(task, 'pdf', pdfReview), { pdf: bytes });
  equal(calls.map((c) => c.url), [cache, user + '/creditReport', cache]);
  for (
    const invalid of [
      file('fake'),
      file('%PDF-1.7'),
      file(bytes, 'text/html'),
      file(bytes, 'application/pdf', 6000000),
    ]
  ) {
    await rejects(mock(reply(profile), invalid).send(task, 'pdf', pdfReview));
  }
  const mismatch = mock(reply({ ...profile, userId: owner }));
  equal(await mismatch.send(task, 'pdf', pdfReview), { pdfState: 'review-required' });
  equal(mismatch.calls.length, 1);
});
Deno.test('PDF accepts reordered object fields but requires the original sequence of report entries', async () => {
  const file = () => new Response('%PDF-1.7\nfixture\n%%EOF\n', { headers: { 'content-type': 'application/pdf' } });
  const reverse = (record: Record<string, unknown>) => Object.fromEntries(Object.entries(record).reverse());
  const reordered = reverse({ ...report, summary: reverse(report.summary), creditScoreDetails: [reverse(detail)] });
  const same = mock(reply({ ...profile, creditReports: [reordered] }), file(), reply(profile));
  ok((await same.send(task, 'pdf', pdfReview)).pdf);
  const changed = { ...detail, factors: [...detail.factors].reverse() };
  const different = mock(reply(profile), file(), reply({ ...profile, creditReports: [{ ...report, creditScoreDetails: [changed] }] }));
  equal(await different.send(task, 'pdf', pdfReview), { pdfState: 'review-required' });
});

Deno.test('PDF requires a fresh review after an invisible file change, without ordering another report', async () => {
  const updated = { ...profile, creditReports: [{ ...report, inquiries: [{ name: 'new fixture inquiry' }] }] };
  const file = new Response('%PDF-1.7\nfixture\n%%EOF\n', { headers: { 'content-type': 'application/pdf' } });
  const { send, calls } = mock(reply(updated), reply(updated), reply(updated), file, reply(updated));

  equal(await send(task, 'pdf', pdfReview), { pdfState: 'review-required' });
  equal(calls.map((call) => call.url), [cache]);
  const reviewed = await send(task, 'read');
  equal(summaryOf(reviewed), valid);
  const revision = revisionOf(reviewed);
  notEqual(revision, pdfReview.fileRevision);
  ok((await send(task, 'pdf', { fileRevision: revision })).pdf);
  equal(calls.map((call) => [call.method, call.url]), [
    ['GET', cache], ['GET', cache], ['GET', cache], ['GET', user + '/creditReport'], ['GET', cache],
  ]);
});

Deno.test('An ambiguous or malformed profile requires a fresh review on either side of a PDF request', async () => {
  const malformedReports = [
    { ...profile, creditReports: [report, report] },
    { ...profile, creditReports: [{ ...report, updatedOn: 'invalid' }] },
    { ...profile, creditReports: [null] },
    { ...profile, creditReports: {} },
    { ...profile, userId: owner },
  ];
  const jsonHeaders = { 'content-type': 'application/json' };
  const encoder = new TextEncoder();
  const invalidUtf8 = new Uint8Array([
    ...encoder.encode(`{"status":{"code":200},"data":${JSON.stringify(profile)},"notes":"`),
    0xff,
    ...encoder.encode('"}'),
  ]);
  for (const evidence of [
    ...malformedReports.map((data) => () => reply(data)),
    () => reply(null),
    () => reply([]),
    () => reply('malformed'),
    () => Response.json(null),
    () => Response.json([]),
    () => Response.json({ status: null, data: profile }),
    () => Response.json({ status: { code: 503 }, data: profile }),
    () => Response.json({ status: { code: 200 } }),
    () => new Response('{', { headers: jsonHeaders }),
    () => new Response(null, { headers: jsonHeaders }),
    () => new Response(invalidUtf8, { headers: jsonHeaders }),
    () => new Response('<p>Unexpected response</p>', { headers: { 'content-type': 'text/html' } }),
    () => new Response('{}', { headers: { ...jsonHeaders, 'content-length': String(9 * 1024 * 1024) } }),
    () => new Response(new Uint8Array(8 * 1024 * 1024 + 1), { headers: jsonHeaders }),
  ]) {
    const before = mock(evidence());
    equal(await before.send(task, 'pdf', pdfReview), { pdfState: 'review-required' });
    equal(before.calls.map(call => call.url), [cache]);
    const after = mock(reply(profile), new Response('%PDF-1.7\nfixture\n%%EOF\n', {
      headers: { 'content-type': 'application/pdf' },
    }), evidence());
    equal(await after.send(task, 'pdf', pdfReview), { pdfState: 'review-required' });
    equal(after.calls.map(call => call.url), [cache, user + '/creditReport', cache]);
  }
});

Deno.test('Failed requests and interrupted profile streams remain retryable on both sides of a PDF read', async () => {
  const prefix = () => [reply(profile), new Response('%PDF-1.7\nfixture\n%%EOF\n', {
    headers: { 'content-type': 'application/pdf' },
  })];
  for (const afterPdf of [false, true]) {
    const failedRequest = mock(...(afterPdf ? prefix() : []));
    await rejects(failedRequest.send(task, 'pdf', pdfReview), /No response/);

    const unavailable = mock(...(afterPdf ? prefix() : []), new Response(null, { status: 503 }));
    await rejects(unavailable.send(task, 'pdf', pdfReview), /could not be verified/);

    const interrupted = new Response(new ReadableStream({
      start: (controller) => controller.error(new Error('Profile stream interrupted')),
    }), { headers: { 'content-type': 'application/json' } });
    const failure = mock(...(afterPdf ? prefix() : []), interrupted);
    await rejects(failure.send(task, 'pdf', pdfReview), /Profile stream interrupted/);
    for (const attempt of [failedRequest, unavailable, failure]) {
      equal(attempt.calls.map(call => call.url), afterPdf ? [cache, user + '/creditReport', cache] : [cache]);
    }
  }
});

Deno.test('A PDF review cannot be replayed under another grant, session, or signing key', async () => {
  const differentGrant = crypto.randomUUID();
  const otherGrant = mock(reply({ ...profile, extUserId: differentGrant }));
  equal(await otherGrant.send({ ...task, id: differentGrant }, 'pdf', pdfReview), { pdfState: 'review-required' });
  equal(otherGrant.calls.map((call) => call.url), [base + '?extUserId=' + differentGrant]);

  for (const options of [
    { reviewSession: crypto.randomUUID() },
    { reviewKey: creditReviewKey('07'.repeat(32)) },
  ]) {
    const { calls, provider } = mock(reply(profile));
    equal(await provider(options)(task, 'pdf', pdfReview), { pdfState: 'review-required' });
    equal(calls.map((call) => call.url), [cache]);
  }
});

Deno.test('PDF review configuration is optional and signing requires an independent key', async () => {
  for (const secret of [undefined, 'abcd1234', 'g'.repeat(64), reviewSecret + '\n']) {
    equal(creditReviewKey(secret), undefined);
  }
  equal(creditReviewKey(reviewSecret, undefined, reviewSecret, 'other'), undefined);
  ok(creditReviewKey(reviewSecret, 'other'));
  const { calls, provider } = mock(reply(profile));
  const noReview = provider({ reviewKey: undefined });
  equal(await noReview(task, 'read'), { report: valid });
  equal(await noReview(task, 'pdf', pdfReview), { pdfState: 'review-required' });
  equal(calls.map((call) => call.url), [cache]);
});

Deno.test('PDF requests require a supported review marker and a released authorization claim', async () => {
  const request = { viewer: owner, id, action: 'pdf' };
  for (const body of [request, { ...request, fileRevision: 'r2.' + '1'.repeat(64) }, { ...request, fileRevision: pdfReview.fileRevision + '\n' }]) {
    throws(() => parseAction(body, owner), /Check the credit request/);
  }
  const parsed = parseAction({ ...request, ...pdfReview }, owner);
  equal(parsed, { id, action: 'pdf', ...pdfReview });

  const fixture = '%PDF-1.7\nfixture\n%%EOF\n';
  const { send, calls } = mock(
    reply(profile), new Response(fixture, { headers: { 'content-type': 'application/pdf' } }), reply(profile),
  );
  const access: Access = {
    status: () => Promise.resolve({ phase: 'available', id, bureau: task.bureau, mode: task.mode }),
    claim: () => Promise.resolve(task),
    finish: (_task, result) => {
      equal(new TextDecoder().decode(result?.pdf), fixture);
      return Promise.resolve(false);
    },
  };
  await rejects(executeCreditRequest(access, parsed, () => send), /could not be verified/);
  equal(calls.map((call) => call.url), [cache, user + '/creditReport', cache]);
});

Deno.test('PDF is withheld if the test user or bureau file changes during download', async () => {
  for (const latest of [
    reply({ ...profile, userId: owner }),
    reply({ ...profile, extUserId: crypto.randomUUID() }),
    reply({ ...profile, creditReports: [] }),
    reply({ ...profile, creditReports: [report, report] }),
    reply({ ...profile, creditReports: [{ ...report, sourceBureau: 'Equifax' }] }),
    reply({ ...profile, creditReports: [{ ...report, updatedOn: time + 1 }] }),
    reply({ ...profile, creditReports: [{ ...report, inquiries: [{ name: 'revised' }] }] }),
    reply({ ...profile, creditReports: [{ ...report, reportStatus: { status: 'FROZEN_REPORT' } }] }),
    partial(profile), new Response(null, { status: 503 }),
  ]) {
    const { send, calls } = mock(reply(profile), new Response('%PDF-1.7\nfixture\n%%EOF\n', {
      headers: { 'content-type': 'application/pdf' },
    }), latest);
    const result = await send(task, 'pdf', pdfReview).catch(() => null);
    ok(!result?.pdf);
    equal(calls.map((call) => [call.method, call.url]), [['GET', cache], ['GET', user + '/creditReport'], ['GET', cache]]);
  }
});

Deno.test('An unscoped PDF request requires one full report from the selected bureau', async () => {
  const equifax = { ...report, sourceBureau: 'Equifax' };
  const mixed = { ...profile, creditReports: [report, equifax] };
  for (
    const evidence of [
      metadata,
      { ...profile, creditReports: [] },
      { ...profile, creditReports: [equifax] },
      mixed,
      { ...profile, creditReports: [report, report] },
      { ...profile, creditReports: [report, { ...report, type: '1_BUREAU.SUMMARY' }] },
    ]
  ) {
    const { send, calls } = mock(reply(evidence), new Response('%PDF-1.7\nfixture\n%%EOF\n', {
      headers: { 'content-type': 'application/pdf' },
    }));
    const result = await send(task, 'pdf', pdfReview).catch(() => null);
    ok(!result?.pdf);
    equal(calls.map((call) => call.url), [cache]);
  }
  equal(await mock(reply(mixed)).send(task, 'read'), { report: valid });
});
Deno.test('Revocation resolves the exact enrollment and never deletes another provider user', async () => {
  const partial = () => Response.json({ status: { code: 200 }, data: metadata }, { status: 206 });
  const good = mock(partial(), reply(null));
  equal(await good.send(newTask, 'revoke'), { cleanupOutcome: 'deleted' });
  equal(good.calls.map((c) => [c.method, c.url]), [['GET', cache], ['DELETE', user]]);
  for (const fields of [{ extUserId: owner }, { userId: owner }]) {
    const wrong = mock(reply({ ...profile, ...fields }));
    await rejects(wrong.send(task, 'revoke'));
    equal(wrong.calls.length, 1);
  }
  await rejects(mock(new Response('Missing', { status: 404 })).send(task, 'revoke'));
  const gone = () => Response.json({ status: { code: 404, desc: 'User not found' } }, { status: 404 });
  equal(await mock(gone()).send(newTask, 'revoke'), { cleanupOutcome: 'absent' });
  const stable = mock(gone(), gone());
  equal(await stable.send(task, 'revoke'), { cleanupOutcome: 'absent' });
  equal(stable.calls.map((c) => [c.method, c.url]), [['GET', cache], ['DELETE', user]]);
  equal(await mock(reply(profile), gone()).send(task, 'revoke'), { cleanupOutcome: 'confirmed-absent' });
});
Deno.test('Only failures before the connect request was sent are definitive', async () => {
  const expired = mock();
  equal(await expired.send({ ...newTask, leasedUntil: task.acceptedAt }, 'connect'), { connectOutcome: 'not-started' });
  equal(expired.calls, []);
  const lost = mock();
  await rejects(lost.send(newTask, 'connect'));
  equal(lost.calls.length, 1);
});
Deno.test('Browser cannot specify credentials, owner, issuer endpoint, private identity fields or a different model', () => {
  const validRequest = {
    action: 'connect', viewer: owner, bureau: 'TransUnion', disclosure: '2026-12-22', reviewedMode: 'spinwheel-sandbox',
  };
  equal(parseAction(validRequest, owner), {
    action: 'connect', bureau: 'TransUnion', disclosure: '2026-12-22', reviewedMode: 'spinwheel-sandbox',
  });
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
      { reviewedMode: 'production' },
      { dateOfBirth: '1990-01-01' },
    ]
  ) {
    throws(() => parseAction({ ...validRequest, ...fields }, owner));
  }
  throws(() => parseAction({ action: 'connect', viewer: owner, bureau: 'TransUnion', disclosure: '2026-12-22' }, owner));
  throws(() => parseAction({ viewer: owner, action: 'verify', id, code: '12345' }, owner));
});
Deno.test('A change in test mode rejects the reviewed consent before claiming or loading a provider', async () => {
  for (const mode of ['spinwheel-sandbox', 'simulator'] as const) {
    const reviewedMode = mode === 'simulator' ? 'spinwheel-sandbox' : 'simulator';
    const calls: string[] = [];
    const access: Access = {
      status: () => Promise.resolve({ phase: 'off', mode }),
      claim: (claimedMode) => {
        calls.push(`claim ${claimedMode}`);
        return Promise.resolve({ ...newTask, mode });
      },
      finish: () => Promise.resolve(true),
    };
    const load = () => {
      calls.push('load');
      return () => { calls.push('connect'); return Promise.resolve({}); };
    };
    const request = { action: 'connect', bureau: task.bureau, disclosure: '2026-12-22', reviewedMode } as const;
    await rejects(executeCreditRequest(access, request, load), /test access changed/i);
    equal(calls, []);
    equal(await executeCreditRequest(access, { ...request, reviewedMode: mode }, load), { done: true });
    equal(calls, ['load', `claim ${mode}`, 'connect']);
  }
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
  const waitingReport: Provider = () => Promise.resolve({ reportState: 'pending' });
  await rejects(executeCreditRequest(access, request, () => waitingReport), /could not be verified/);
  equal(await executeCreditRequest({ ...access, finish: () => Promise.resolve(true) }, request, () => waitingReport), {
    reportState: 'pending',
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
Deno.test('A leased withdrawal reports pending cleanup without invoking the provider', async () => {
  const access: Access = {
    status: () => Promise.resolve({ phase: 'busy', id, bureau: task.bureau, mode: task.mode }),
    claim: (_mode, action) => {
      equal(action, 'revoke');
      return Promise.resolve({ waiting: true });
    },
    finish: () => Promise.reject(new Error('The cleanup lease was not acquired')),
  };
  const provider: Provider = () => Promise.reject(new Error('The provider should not be called'));
  let calls = 0;
  const pending = await executeCreditRequest(access, { id, action: 'revoke' }, () => (...args) => {
    calls++;
    return provider(...args);
  });
  equal(pending, { closing: true });
  equal(calls, 0);
});

Deno.test('Local-only illustration stays separate from partner responses and rejects any other verifier', async () => {
  const sample = { ...task, mode: 'simulator' } as const;
  await rejects(simulatedReport(task, 'connect'));
  await rejects(simulatedReport(sample, 'verify', { code: '123456' }));
  equal(await simulatedReport(sample, 'verify', { code: '000000' }), {});
  equal((await simulatedReport(sample, 'read')).report?.score, 738);
  await rejects(simulatedReport(sample, 'pdf'));
});

Deno.test('A verification claim with an elapsed or missing challenge makes no provider request', async () => {
  for (const challengeUntil of [undefined, new Date(time).toISOString()]) {
    const { send, calls } = mock();
    await rejects(send({ ...task, challengeUntil }, 'verify', { code: '123456' }));
    equal(calls, []);
  }
});

Deno.test('A late but matched SMS reply retains the provider mapping for cleanup', async () => {
  const { send } = mock(reply({ ...metadata, connectionStatus: 'IN_PROGRESS', sms: { codeExpiresAt: time } }, 201));
  equal(await send(newTask, 'connect'), {
    connection: { providerUser, connectionId, challengeUntil: new Date(time).toISOString() },
  });
});

Deno.test('A cleanup receipt can confirm a lost reply without loading a provider or touching a new grant', async () => {
  for (const status of [
    { phase: 'off', mode: null },
    { phase: 'available', id: owner, bureau: 'Equifax', mode: 'spinwheel-sandbox' },
  ] as const) {
    const access: Access = {
      status: () => Promise.resolve(status),
      claim: (mode, action, target) => {
        equal([mode, action, target], [null, 'revoke', id]);
        return Promise.resolve({ removed: true });
      },
      finish: () => Promise.reject(new Error('A receipt needs no claim release')),
    };
    equal(await executeCreditRequest(access, { action: 'revoke', id }, () => {
      throw new Error('A receipt needs no provider');
    }), { done: true });
  }
});

Deno.test('A closed grant cannot claim a read or trigger the provider', async () => {
  const access: Access = {
    status: () => Promise.resolve({ phase: 'close', id, bureau: task.bureau, mode: task.mode }),
    claim: () => Promise.reject(new Error('A closed grant needs no read claim')),
    finish: () => Promise.reject(new Error('A closed grant needs no read release')),
  };
  await rejects(executeCreditRequest(access, { action: 'read', id }, () => () => {
    throw new Error('A closed grant cannot contact the provider');
  }), /unavailable/);
});
