import assert from 'node:assert/strict';
import { createClient } from 'npm:@supabase/supabase-js@2.120.1';
import { beginOrResumeExchange, PlaidLinkConfirmationPending, PlaidLinkExchangeBusy, type ExchangeScope } from './exchange.ts';
import { HttpError } from '../_shared/http.ts';
import { PlaidApiError, PlaidDispatchWindowClosed, removePlaidAuthorization } from '../_shared/plaid.ts';
import { PlaidEnrollmentPaused } from '../_shared/plaidEnrollment.ts';

const scope: ExchangeScope = {
  p_owner_id: 'synthetic-owner', p_household_id: 'synthetic-household', p_environment: 'sandbox',
  p_session_id: 'synthetic-login', p_aal: 'aal2',
};
const grant = { item_id: 'synthetic-item', access_token: 'synthetic-grant' };
const providerError = (status: number, code: string, requestId: string | undefined = 'provider-fixture') =>
  new PlaidApiError(status, { error_type: 'INVALID_INPUT', error_code: code, request_id: requestId });

function fixture({ prepareError, dispatchError, cancelAfterClaim = false, cancelBeforeClaim = false, phase,
  checkOnce = false, pendingReplies = 0, stageFailures = 0, exchangeScope = scope, permitsEnrollment, permitsPaidEnrollment = () => false,
  closeResult = true, pilotPhase = 'exchange', lostPilotClaim = false, pilotBudget = 60_000, claimDelay = 0 }: {
  prepareError?: Error; dispatchError?: Error; cancelAfterClaim?: boolean; cancelBeforeClaim?: boolean;
  phase?: string; checkOnce?: boolean; pendingReplies?: number; stageFailures?: number; exchangeScope?: ExchangeScope;
  permitsEnrollment?: (environment: ExchangeScope['p_environment'], ownerId: string) => boolean;
  permitsPaidEnrollment?: (environment: ExchangeScope['p_environment']) => boolean;
  closeResult?: boolean; pilotPhase?: string; lostPilotClaim?: boolean; pilotBudget?: unknown; claimDelay?: number;
} = {}) {
  const calls: Array<[string, unknown]> = [];
  const controller = new AbortController();
  let closed = false;
  if (cancelBeforeClaim) controller.abort();
  const admin = createClient('https://synthetic.example.test', 'synthetic-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (input, options) => {
      const name = new URL(String(input)).pathname.split('/').at(-1)!;
      calls.push([name, JSON.parse(String(options?.body))]);
      switch (name) {
        case 'begin_plaid_exchange':
          if (exchangeScope.p_environment === 'sandbox' && cancelAfterClaim) controller.abort();
          return Promise.resolve(Response.json({ phase: closed ? 'review' : phase ?? (exchangeScope.p_environment === 'sandbox' ? 'exchange' : 'fresh'),
            claim_id: 'synthetic-exchange' }));
        case 'claim_plaid_pilot_exchange_v2':
        case 'claim_plaid_live_exchange_v3':
          if (cancelAfterClaim) controller.abort();
          if (pendingReplies-- > 0) return Promise.resolve(Response.json({
            phase: 'pending', claim_id: null, dispatch_budget_ms: null,
          }));
          if (claimDelay) await new Promise(resolve => setTimeout(resolve, claimDelay));
          return Promise.resolve(lostPilotClaim ? Response.json({ code: '57014' }, { status: 503 }) :
            Response.json({ phase: pilotPhase, claim_id: 'synthetic-exchange', dispatch_budget_ms: pilotBudget }));
        case 'stage_plaid_exchange':
          return Promise.resolve(stageFailures-- > 0 ? Response.json({ code: '57014' }, { status: 503 }) : Response.json(true));
        case 'close_plaid_exchange_without_grant':
          closed = closeResult;
          return Promise.resolve(Response.json(closeResult));
        default:
          throw new Error('Unexpected database operation');
      }
    } },
  });
  return { calls, run: () => beginOrResumeExchange(admin, exchangeScope, 'synthetic-public-token', controller.signal,
    { checkOnce, permitsEnrollment, permitsPaidEnrollment, prepare(path, body, environment) {
      calls.push(['prepare', { path, body, environment }]);
      if (prepareError) throw prepareError;
      return (signal) => {
        assert.ok(signal && !signal.aborted);
        if (dispatchError instanceof PlaidDispatchWindowClosed) throw dispatchError;
        calls.push(['dispatch', path]);
        return dispatchError ? Promise.reject(dispatchError) : Promise.resolve(grant);
      };
    }, waitForConfirmation(ms) {
      calls.push(['wait', ms]);
      return Promise.resolve();
    } }) };
}
const names = (calls: Array<[string, unknown]>) => calls.map(([name]) => name);
const isStatus = (status: number) => (error: unknown) => error instanceof HttpError && error.status === status;

Deno.test('explicit live retry checks once, respects enrollment and leaves a busy receipt alone', async () => {
  const live = { ...scope, p_environment: 'production' } as const;
  const denied = fixture({ checkOnce: true, exchangeScope: live, permitsEnrollment: () => false });
  await assert.rejects(denied.run(), PlaidEnrollmentPaused);
  assert.deepEqual(names(denied.calls), ['begin_plaid_exchange']);

  const pending = fixture({ checkOnce: true, exchangeScope: live, permitsEnrollment: () => true, pendingReplies: 1 });
  await assert.rejects(pending.run(), PlaidLinkConfirmationPending);
  assert.deepEqual(names(pending.calls), ['begin_plaid_exchange', 'claim_plaid_pilot_exchange_v2']);

  const busy = fixture({ checkOnce: true, exchangeScope: live, phase: 'busy', permitsEnrollment: () => true });
  await assert.rejects(busy.run(), PlaidLinkExchangeBusy);
  assert.deepEqual(names(busy.calls), ['begin_plaid_exchange']);

  const funded = fixture({ checkOnce: true, exchangeScope: live, permitsEnrollment: () => true });
  await funded.run();
  assert.deepEqual(names(funded.calls), [
    'begin_plaid_exchange', 'claim_plaid_pilot_exchange_v2', 'prepare', 'dispatch', 'stage_plaid_exchange',
  ]);
});

Deno.test('configuration and pre-claim cancellation failures create no receipt and dispatch nothing', async () => {
  const missing = fixture({ prepareError: new Error('test configuration missing') });
  await assert.rejects(missing.run(), isStatus(503));
  assert.deepEqual(names(missing.calls), ['prepare']);

  const canceled = fixture({ cancelBeforeClaim: true });
  await assert.rejects(canceled.run(), isStatus(409));
  assert.deepEqual(names(canceled.calls), ['prepare']);
});

Deno.test('after-claim cancellation before dispatch closes only the issued unstaged attempt', async () => {
  const worker = fixture({ cancelAfterClaim: true });
  await assert.rejects(worker.run(), isStatus(409));
  assert.deepEqual(names(worker.calls), ['prepare', 'begin_plaid_exchange', 'close_plaid_exchange_without_grant']);
  assert.deepEqual(worker.calls[2][1], {
    p_owner_id: scope.p_owner_id, p_attempt_id: 'synthetic-exchange', p_reason: 'not_dispatched',
    p_fingerprint: (worker.calls[1][1] as { p_fingerprint: string }).p_fingerprint,
  });
});

Deno.test('only authoritative provider authentication and validation rejections settle no grant', async () => {
  for (const error of [providerError(401, 'INVALID_API_KEYS'), providerError(400, 'INVALID_FIELD')]) {
    const worker = fixture({ dispatchError: error });
    await assert.rejects(worker.run(), isStatus(409));
    assert.deepEqual(names(worker.calls), ['prepare', 'begin_plaid_exchange', 'dispatch', 'close_plaid_exchange_without_grant']);
    assert.equal((worker.calls[3][1] as { p_reason: string }).p_reason, 'provider_rejected');
  }
  for (const error of [providerError(400, 'INVALID_PUBLIC_TOKEN'), providerError(429, 'INVALID_API_KEYS'),
    providerError(502, 'INVALID_FIELD'), providerError(400, 'INVALID_FIELD', ''), new SyntaxError('invalid response'),
    new DOMException('fixture paused', 'TimeoutError')]) {
    const worker = fixture({ dispatchError: error });
    await assert.rejects(worker.run(), isStatus(503));
    assert.deepEqual(names(worker.calls), ['prepare', 'begin_plaid_exchange', 'dispatch']);
  }
});

Deno.test('a lost stage response retries just the database write and does not request removal', async () => {
  const saved = fixture({ stageFailures: 1 });
  assert.equal((await saved.run()).stagedNewGrant, true);
  assert.deepEqual(names(saved.calls), ['prepare', 'begin_plaid_exchange', 'dispatch', 'stage_plaid_exchange', 'stage_plaid_exchange']);
  assert.deepEqual(saved.calls[3][1], saved.calls[4][1]);

  const uncertain = fixture({ stageFailures: 2 });
  await assert.rejects(uncertain.run(), isStatus(503));
  assert.deepEqual(names(uncertain.calls), ['prepare', 'begin_plaid_exchange', 'dispatch', 'stage_plaid_exchange', 'stage_plaid_exchange']);

  const existing = fixture({ phase: 'resume' });
  assert.equal((await existing.run()).stagedNewGrant, false);
  assert.deepEqual(names(existing.calls), ['prepare', 'begin_plaid_exchange']);
});

Deno.test('paused live exchange never obtains a lease or loads provider credentials', async () => {
  const live = { ...scope, p_environment: 'production' } as const;
  const paused = fixture({ exchangeScope: live, permitsEnrollment: () => false, prepareError: new Error('missing key') });
  await assert.rejects(paused.run(), PlaidEnrollmentPaused);
  assert.deepEqual(names(paused.calls), ['begin_plaid_exchange']);
  for (const result of [{ pilotPhase: 'paused' }, { lostPilotClaim: true }]) {
    const exhausted = fixture({ ...result, exchangeScope: live, permitsEnrollment: () => true });
    await assert.rejects(exhausted.run(), PlaidEnrollmentPaused);
    assert.deepEqual(names(exhausted.calls), ['begin_plaid_exchange', 'claim_plaid_pilot_exchange_v2']);
  }
  const oldDatabase = fixture({ exchangeScope: live, permitsEnrollment: () => true, phase: 'exchange' });
  await assert.rejects(oldDatabase.run(), PlaidEnrollmentPaused);
  assert.deepEqual(names(oldDatabase.calls), ['begin_plaid_exchange', 'close_plaid_exchange_without_grant']);
  const unconfirmed = fixture({ exchangeScope: live, phase: 'exchange', closeResult: false });
  await assert.rejects(unconfirmed.run(), (error: unknown) => isStatus(503)(error) && !(error instanceof PlaidEnrollmentPaused));
  assert.deepEqual(names(unconfirmed.calls), ['begin_plaid_exchange', 'close_plaid_exchange_without_grant']);
});

Deno.test('live saved receipts resume while paused and busy or uncertain receipts stay under review', async () => {
  const live = { ...scope, p_environment: 'production' } as const;
  const permitsEnrollment = () => assert.fail('Recovery must not consult the new enrollment policy');
  const saved = fixture({ exchangeScope: live, permitsEnrollment, phase: 'resume', prepareError: new Error('missing key') });
  assert.equal((await saved.run()).attempt.p_attempt_id, 'synthetic-exchange');
  assert.deepEqual(names(saved.calls), ['begin_plaid_exchange']);
  for (const phase of ['busy', 'review']) {
    const worker = fixture({ exchangeScope: live, permitsEnrollment, phase });
    await assert.rejects(worker.run(), isStatus(409));
    assert.deepEqual(names(worker.calls), ['begin_plaid_exchange']);
  }
});

Deno.test('paid exchange uses its dedicated claim and never retries a denied claim through the pilot', async () => {
  const live = { ...scope, p_environment: 'production' } as const;
  const policy = { exchangeScope: live, permitsEnrollment: () => false, permitsPaidEnrollment: () => true };
  const funded = fixture(policy);
  assert.equal((await funded.run()).stagedNewGrant, true);
  assert.deepEqual(names(funded.calls), ['begin_plaid_exchange', 'claim_plaid_live_exchange_v3', 'prepare', 'dispatch', 'stage_plaid_exchange']);
  assert.equal((funded.calls[1][1] as { p_allow_pilot: boolean }).p_allow_pilot, false);

  const rejected = fixture({ ...policy, permitsEnrollment: () => true, pilotPhase: 'paused' });
  await assert.rejects(rejected.run(), PlaidEnrollmentPaused);
  assert.deepEqual(names(rejected.calls), ['begin_plaid_exchange', 'claim_plaid_live_exchange_v3']);
});

Deno.test('an admitted live exchange dispatches once and preserves an in-flight grant', async () => {
  const live = { ...scope, p_environment: 'production' } as const;
  let admissions = 0;
  function permitsEnrollment(environment: string, readerId: string) {
    assert.equal(environment, live.p_environment);
    assert.equal(readerId, live.p_owner_id);
    return ++admissions === 1;
  }
  const worker = fixture({ exchangeScope: live, permitsEnrollment });
  await worker.run();
  assert.deepEqual(names(worker.calls), ['begin_plaid_exchange', 'claim_plaid_pilot_exchange_v2', 'prepare', 'dispatch', 'stage_plaid_exchange']);
  assert.equal(admissions, 1);

  const failed = fixture({ exchangeScope: live, permitsEnrollment: () => true, prepareError: new Error('missing key') });
  await assert.rejects(failed.run(), isStatus(503));
  assert.deepEqual(names(failed.calls), ['begin_plaid_exchange', 'claim_plaid_pilot_exchange_v2', 'prepare', 'close_plaid_exchange_without_grant']);

  const lost = fixture({ exchangeScope: live, permitsEnrollment: () => true, dispatchError: new Error('fixture response lost') });
  await assert.rejects(lost.run(), isStatus(503));
  assert.deepEqual(names(lost.calls), ['begin_plaid_exchange', 'claim_plaid_pilot_exchange_v2', 'prepare', 'dispatch']);

  const canceled = fixture({ exchangeScope: live, permitsEnrollment: () => true, cancelAfterClaim: true });
  await assert.rejects(canceled.run(), isStatus(409));
  assert.deepEqual(names(canceled.calls), ['begin_plaid_exchange', 'claim_plaid_pilot_exchange_v2', 'close_plaid_exchange_without_grant']);
});

Deno.test('only explicit pending Link evidence can wait, and an exchange still dispatches at most once', async () => {
  const live = { ...scope, p_environment: 'production' } as const;
  const expected = { exchangeScope: live, permitsEnrollment: () => true };
  const delayed = fixture({ ...expected, pendingReplies: 2 });
  await delayed.run();
  const claim = 'claim_plaid_pilot_exchange_v2';
  assert.deepEqual(names(delayed.calls), ['begin_plaid_exchange', claim, 'wait', claim, 'wait', claim,
    'prepare', 'dispatch', 'stage_plaid_exchange']);
  assert.deepEqual(delayed.calls[1], delayed.calls[5]);

  const missing = fixture({ ...expected, pendingReplies: 20 });
  await assert.rejects(missing.run(), PlaidLinkConfirmationPending);
  assert.equal(names(missing.calls).filter(name => name === claim).length, 6);
  assert.deepEqual(missing.calls.filter(([name]) => name === 'wait').map(([, ms]) => ms), [250, 500, 1000, 2000, 3000]);
  assert.ok(!names(missing.calls).includes('prepare'));

  const malformed = fixture({ ...expected, pilotPhase: 'pending' });
  await assert.rejects(malformed.run(), error => isStatus(409)(error) && !(error instanceof PlaidLinkConfirmationPending));
  assert.deepEqual(names(malformed.calls), ['begin_plaid_exchange', claim]);

  const canceled = fixture({ ...expected, cancelAfterClaim: true, pendingReplies: 1 });
  await assert.rejects(canceled.run(), isStatus(409));
  assert.deepEqual(names(canceled.calls), ['begin_plaid_exchange', claim]);

  let active = true;
  const paused = fixture({ ...expected, pendingReplies: 1, permitsEnrollment: () => {
    const granted = active;
    active = false;
    return granted;
  } });
  await assert.rejects(paused.run(), PlaidEnrollmentPaused);
  assert.deepEqual(names(paused.calls), ['begin_plaid_exchange', claim, 'wait']);
});

Deno.test('a late live exchange closes its lease without dispatching and exact retry only reads the receipt', async () => {
  const live = { ...scope, p_environment: 'production' } as const;
  for (const [pilotBudget, claimDelay] of [[null, 0], [0, 0], ['1000', 0], [60_001, 0], [1, 20]] as const) {
    const worker = fixture({ exchangeScope: live, permitsEnrollment: () => true, pilotBudget, claimDelay });
    await assert.rejects(worker.run(), PlaidEnrollmentPaused);
    assert.deepEqual(names(worker.calls), ['begin_plaid_exchange', 'claim_plaid_pilot_exchange_v2', 'close_plaid_exchange_without_grant']);
    assert.equal((worker.calls[2][1] as { p_reason: string }).p_reason, 'not_dispatched');
    await assert.rejects(worker.run(), isStatus(409));
    assert.deepEqual(names(worker.calls.slice(3)), ['begin_plaid_exchange']);
  }
  const late = fixture({
    exchangeScope: live, permitsEnrollment: () => true, pilotBudget: 1_000,
    dispatchError: new PlaidDispatchWindowClosed(),
  });
  await assert.rejects(late.run(), PlaidEnrollmentPaused);
  assert.deepEqual(names(late.calls), ['begin_plaid_exchange', 'claim_plaid_pilot_exchange_v2', 'prepare', 'close_plaid_exchange_without_grant']);
  assert.equal((late.calls[3][1] as { p_reason: string }).p_reason, 'not_dispatched');
});

Deno.test('a bank disconnection needs explicit provider confirmation', async () => {
  const signal = new AbortController().signal;
  await removePlaidAuthorization('fixture-access', 'sandbox', signal, (path, body, environment, requestSignal) => {
    assert.equal(path, '/item/remove');
    assert.deepEqual(body, { access_token: 'fixture-access' });
    assert.equal(environment, 'sandbox');
    assert.equal(requestSignal, signal);
    return Promise.resolve({ request_id: 'current-provider-receipt' });
  });
  await removePlaidAuthorization('fixture-access', 'sandbox', signal, () => Promise.resolve({ removed: true }));
  for (const reply of [{}, { removed: false }, { request_id: '' }, { request_id: '   ' },
    { removed: false, request_id: 'negative-legacy-response' },
    { request_id: 'failed-request', error_code: 'INVALID_INPUT' },
    { removed: true, error_type: 'INVALID_REQUEST' }]) {
    await assert.rejects(removePlaidAuthorization('fixture-access', 'sandbox', signal, () => Promise.resolve(reply)), /did not confirm/);
  }
  const alreadyRemoved = new PlaidApiError(400, { error_code: 'ITEM_NOT_FOUND' });
  await removePlaidAuthorization('fixture-access', 'sandbox', signal, () => Promise.reject(alreadyRemoved));
});
