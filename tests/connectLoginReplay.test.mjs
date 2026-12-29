import assert from 'node:assert/strict';
import test from 'node:test';
import { replayConnectLogins } from '../scripts/pricing/connect-login-replay.mjs';
import { connectOffers } from '../scripts/pricing/households.mjs';

const offerCode = connectOffers.at(-1).code;
const replay = (events, opening = {}) => replayConnectLogins({
  offerCode, providerItemLimit: 4, coverage: 'verified', carryIns: [], events, ...opening,
});
const link = attempt => ({ type: 'link', attempt });
const exchange = attempt => ({ type: 'exchange', attempt });
const resolve = (attempt, outcome) => ({ type: 'resolve', attempt, outcome });
const save = (attempt, login) => ({ ...resolve(attempt, 'saved'), login });
const repair = login => ({ type: 'repair', login });
const remove = login => ({ type: 'confirm-removal', login });
const newWindow = window => ({ type: 'new-window', window });
const coverage = state => ({ type: 'coverage', state });
const pair = (linkAttempt, exchangeAttempt, login = 1) => ({
  type: 'settle-pair', linkAttempt, exchangeAttempt, login, evidence: 'verified-same-billed-item',
});
const decisions = report => report.steps.map(({ decision }) => decision);
const held = step => [step.usedConcurrentSlots, step.usedCustomerWindowSlots, step.usedProviderUnits];
const available = step => [step.remainingCustomerSlots, step.remainingProviderUnits, step.remainingExchanges, step.fundedLinkFlows];

test('two logins can finish on four provider units without pair evidence, while two units fund one login', () => {
  const first = [link(1), exchange(2), save(2, 1)];
  const second = [link(3), exchange(4), save(4, 2)];
  const funded = replay([...first, ...second]);
  assert.deepEqual(available(funded.initial), [2, 4, 2, 2]);
  assert.deepEqual(held(funded.steps[0]), [0, 0, 1]);
  assert.deepEqual(held(funded.steps[1]), [1, 1, 2]);
  assert.deepEqual(decisions(funded), ['reserved', 'reserved', 'saved', 'reserved', 'reserved', 'saved']);
  assert.deepEqual(held(funded.steps.at(-1)), [2, 2, 4]);

  const limited = replay([...first, link(3)], { providerItemLimit: 2 });
  assert.deepEqual(available(limited.initial), [2, 2, 2, 1]);
  assert.deepEqual(held(limited.steps.at(-1)), [1, 1, 2]);
  assert.deepEqual(available(limited.steps.at(-1)), [1, 0, 0, 0]);
  assert.equal(limited.steps.at(-1).decision, 'provider-limit');
});

test('overlapping Links leave both exchanges funded only while two provider units remain', () => {
  const start = [link(1), link(2)];
  const funded = replay([...start, exchange(3), exchange(4), save(4, 2), save(3, 1)]);
  assert.deepEqual(decisions(funded), ['reserved', 'reserved', 'reserved', 'reserved', 'saved', 'saved']);
  assert.deepEqual(held(funded.steps[1]), [0, 0, 2]);
  assert.deepEqual(held(funded.steps.at(-1)), [2, 2, 4]);
  for (const providerItemLimit of [3, 4]) {
    const competing = providerItemLimit === 4 ? [...start, link(5)] : start;
    const limited = replay([...competing, exchange(3), exchange(4), save(3, 1)], { providerItemLimit });
    assert.deepEqual(decisions(limited).slice(-3), ['reserved', 'provider-limit', 'saved']);
    assert.deepEqual(held(limited.steps.at(-1)), [1, 1, providerItemLimit]);
    assert.deepEqual(available(limited.steps.at(-1)), [1, 0, 0, 0]);
  }
});

test('two exchanges competing for the last seat cannot overbook it even with provider headroom', () => {
  const report = replay([link(1), exchange(2), exchange(3), exchange(2), exchange(3), save(2, 2)], { carryIns: [1] });
  assert.deepEqual(held(report.steps[0]), [1, 1, 2]);
  assert.deepEqual(available(report.steps[0]), [1, 2, 1, 1]);
  assert.deepEqual(decisions(report), ['reserved', 'reserved', 'customer-limit', 'existing-attempt', 'customer-limit', 'saved']);
  assert.deepEqual(held(report.steps.at(-1)), [2, 2, 3]);
  assert.deepEqual(available(report.steps.at(-1)), [0, 1, 0, 0]);
});

test('a Link check leaves the final provider unit available to a competing exchange', () => {
  const report = replay([link(1), link(1), exchange(2), exchange(3)], { providerItemLimit: 2 });
  assert.deepEqual(decisions(report), ['reserved', 'existing-attempt', 'reserved', 'provider-limit']);
  assert.deepEqual(held(report.steps[1]), [0, 0, 1]);
  assert.deepEqual(held(report.steps[3]), [1, 1, 2]);
  assert.deepEqual(available(report.steps[3]), [1, 0, 0, 0]);
});

test('a carry-in and a new Item reach the billed cap even after confirmed removal', () => {
  const report = replay([
    exchange(2), save(2, 2), repair(1), exchange(3), remove(1), link(1), exchange(4),
    newWindow(2), exchange(5),
  ], { carryIns: [1] });
  assert.deepEqual(held(report.initial), [1, 1, 1]);
  assert.deepEqual(available(report.initial), [1, 3, 1, 1]);
  assert.deepEqual(decisions(report), [
    'reserved', 'saved', 'same-login', 'customer-limit', 'removed',
    'customer-limit', 'customer-limit', 'window-opened', 'reserved',
  ]);
  assert.deepEqual(held(report.steps[3]), [2, 2, 2]);
  assert.deepEqual(held(report.steps[4]), [1, 2, 2]);
  assert.deepEqual(held(report.steps[7]), [1, 1, 1]);
});

test('a confirmed non-dispatch releases its hold and an uncertain attempt survives retries and rollover', () => {
  const report = replay([
    link(1), exchange(2), resolve(2, 'uncertain'), exchange(2), resolve(1, 'not-dispatched'),
    exchange(3), resolve(3, 'not-dispatched'), newWindow(2), exchange(2), exchange(4),
  ]);
  assert.deepEqual(decisions(report), [
    'reserved', 'reserved', 'uncertain', 'existing-attempt', 'not-dispatched',
    'reserved', 'not-dispatched', 'window-opened', 'existing-attempt', 'reserved',
  ]);
  assert.deepEqual(held(report.steps[1]), [1, 1, 2]);
  assert.deepEqual(held(report.steps[3]), [1, 1, 2]);
  assert.deepEqual(held(report.steps[4]), [1, 1, 1]);
  assert.deepEqual(held(report.steps[8]), [1, 1, 1]);
});

test('a confirmed removal of an unattached provider grant still counts through that window', () => {
  const report = replay([exchange(1), resolve(1, 'uncertain'), resolve(1, 'removed'), newWindow(2), resolve(1, 'removed')]);
  assert.deepEqual(held(report.steps[2]), [0, 1, 1]);
  assert.deepEqual(held(report.steps[3]), [0, 0, 0]);
  assert.equal(report.steps[4].decision, 'existing-outcome');
  assert.deepEqual(held(report.steps[4]), [0, 0, 0]);
});

test('an unresolved Link carries provider exposure across the window without holding a customer seat', () => {
  const report = replay([link(1), resolve(1, 'uncertain'), newWindow(2), link(2), resolve(1, 'removed')], { providerItemLimit: 2 });
  assert.deepEqual(held(report.steps[2]), [0, 0, 1]);
  assert.equal(report.steps[3].decision, 'provider-limit');
  assert.deepEqual(held(report.steps[4]), [0, 0, 1]);
  assert.deepEqual(available(report.steps[4]), [2, 1, 1, 0]);
});

test('late proof releases provider exposure only and leaves the two-unit Link headroom check in place', () => {
  const start = [link(1), exchange(2), save(2, 1)];
  const opening = { providerItemLimit: 2 };
  const uncorrelated = replay([...start, link(3)], opening);
  assert.deepEqual(held(uncorrelated.steps[2]), [1, 1, 2]);

  const reconciled = replay([...start, pair(1, 2), pair(1, 2), link(3)], opening);
  assert.deepEqual(decisions(reconciled).slice(3), ['pair-settled', 'existing-pair', 'provider-limit']);
  assert.deepEqual(held(reconciled.steps[3]), [1, 1, 1]);
  assert.deepEqual(available(reconciled.steps[5]), [1, 1, 1, 0]);

  const withCarryIn = { ...opening, carryIns: [1] };
  const oneCarryIn = replay([link(1)], withCarryIn);
  assert.equal(oneCarryIn.steps[0].decision, 'provider-limit');
  assert.throws(() => replay([link(1), exchange(2), pair(1, 2)], withCarryIn), /correlation scope/);
});

test('late evidence for a removed login keeps one charge through this window only', () => {
  const removed = [link(1), exchange(2), save(2, 1), remove(1)];
  const proof = pair(1, 2);
  const report = replay([...removed, proof, proof, repair(1), newWindow(2), proof]);
  assert.deepEqual(decisions(report).slice(4),
    ['pair-settled', 'existing-pair', 'login-unavailable', 'window-opened', 'existing-pair']);
  assert.deepEqual(held(report.steps[3]), [0, 1, 2]);
  assert.deepEqual(held(report.steps[4]), [0, 1, 1]);
  assert.deepEqual(held(report.steps[6]), [0, 1, 1]);
  assert.deepEqual(held(report.steps.at(-1)), [0, 0, 0]);
  assert.throws(() => replay([...removed, newWindow(2), proof]), /correlation window/);
  assert.throws(() => replay([...removed, pair(1, 2, 3)]), /correlation login/);
});

test('a confirmed Link removal reaches the saved login only with exact same-Item evidence', () => {
  const start = [link(1), exchange(2), save(2, 1), resolve(1, 'removed')];
  const proof = pair(1, 2);
  const report = replay([...start, repair(1), proof, repair(1), remove(1), proof, newWindow(2), proof]);
  assert.deepEqual(decisions(report).slice(4), ['same-login', 'pair-settled', 'login-unavailable',
    'existing-outcome', 'existing-pair', 'window-opened', 'existing-pair']);
  assert.deepEqual(held(report.steps[4]), [1, 1, 2]);
  assert.deepEqual(held(report.steps[5]), [0, 1, 1]);
  assert.deepEqual(held(report.steps[8]), [0, 1, 1]);
  assert.deepEqual(held(report.steps.at(-1)), [0, 0, 0]);
  assert.throws(() => replay([...start, pair(1, 2, 2)]), /correlation login/);
  assert.throws(() => replay([...start, newWindow(2), proof]), /correlation window/);
});

test('pairing requires positive evidence and a saved exchange following the exact Link attempt', () => {
  const admitted = [link(1), exchange(2)];
  const saved = [...admitted, save(2, 1)];
  assert.throws(() => replay([...saved, { ...pair(1, 2), evidence: 'unknown' }]), /correlation evidence/);
  assert.throws(() => replay([...saved, pair(1, 2), { ...pair(1, 2), evidence: false }]), /correlation evidence/);
  assert.throws(() => replay([link(1), pair(1, 2), exchange(2)]), /correlation scope/);
  assert.throws(() => replay([...admitted, pair(1, 2)]), /correlation outcome/);
  assert.throws(() => replay([...saved, pair(2, 1)]), /correlation scope/);
  assert.throws(() => replay([...saved, pair(3, 2)]), /correlation scope/);
  assert.throws(() => replay([...saved, pair(1, 3)]), /correlation scope/);
  assert.throws(() => replay([...saved, pair(1, 2, 3)]), /correlation login/);
  assert.throws(() => replay([...saved, pair(1, 2), exchange(3), save(3, 2), pair(1, 2, 2)]), /correlation login/);
  assert.throws(() => replay([...saved, pair(1, 2), exchange(3), save(3, 2), pair(1, 3, 2)]), /correlation outcome/);
  assert.throws(() => replay([...saved, resolve(1, 'not-dispatched'), pair(1, 2)]), /correlation outcome/);

  const reversed = [exchange(2), link(1), exchange(2), save(2, 1)];
  const threeLogins = { offerCode: connectOffers[0].code };
  assert.deepEqual(decisions(replay(reversed, threeLogins)), ['reserved', 'reserved', 'existing-attempt', 'saved']);
  assert.throws(() => replay([...reversed, pair(1, 2)], threeLogins), /correlation scope/);
});

test('new proof cannot change a closed window and exact settled proof replays without changing current capacity', () => {
  const saved = [link(1), exchange(2), save(2, 1)];
  const proof = pair(1, 2);
  for (const outcome of ['removed', 'not-dispatched', 'uncertain']) {
    assert.throws(() => replay([...saved, proof, resolve(1, outcome)]), /after settlement/);
  }
  const duplicate = replay([link(1), resolve(1, 'uncertain'), exchange(2), save(2, 1),
    proof, resolve(1, 'uncertain'), newWindow(2), repair(1)]);
  assert.equal(duplicate.steps.at(-1).decision, 'same-login');
  assert.deepEqual(held(duplicate.steps.at(-1)), [1, 1, 1]);
  assert.throws(() => replay([link(1), newWindow(2), exchange(2), save(2, 1), proof]), /correlation scope/);
  assert.throws(() => replay([...saved, newWindow(2), proof]), /correlation window/);
  const report = replay([...saved, proof, remove(1), newWindow(2), proof]);
  assert.equal(report.steps.at(-1).decision, 'existing-pair');
  assert.deepEqual(held(report.steps.at(-2)), [0, 0, 0]);
  assert.deepEqual(available(report.steps.at(-1)), [2, 4, 2, 2]);
});

test('loss of coverage blocks new work without refunding a hold or disabling settlement', () => {
  const report = replay([
    exchange(1), coverage('lapsed'), exchange(2), repair(1), exchange(1),
    save(1, 2), remove(2), newWindow(2), coverage('unknown'), exchange(3), coverage('verified'), exchange(4),
  ], { carryIns: [1] });
  assert.deepEqual(decisions(report), [
    'reserved', 'coverage-recorded', 'coverage-unavailable', 'coverage-unavailable', 'existing-attempt',
    'saved', 'removed', 'window-opened', 'coverage-recorded', 'coverage-unavailable', 'coverage-recorded', 'reserved',
  ]);
  assert.deepEqual(held(report.steps[1]), [2, 2, 2]);
  assert.deepEqual(held(report.steps[6]), [1, 2, 2]);
  assert.deepEqual(available(report.steps[9]), [1, 3, 0, 0]);
  assert.deepEqual(available(report.steps[10]), [1, 3, 1, 1]);
});

test('malformed scopes, terminal changes and unrecognized fixture inputs stop the replay', () => {
  assert.throws(() => replay([], { offerCode: 'unknown' }), /opening state/);
  for (const limit of [null, -1, 1.5, '2', Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(() => replay([], { providerItemLimit: limit }), /opening state/);
  }
  assert.throws(() => replayConnectLogins({ offerCode, coverage: 'verified', carryIns: [], events: [] }), /scenario/);
  assert.throws(() => replay([], { coverage: null }), /opening state/);
  assert.throws(() => replay([], { carryIns: [1, 1] }), /opening state/);
  assert.throws(() => replay([newWindow(3)]), /provider window/);
  assert.throws(() => replay([newWindow(2), newWindow(2)]), /provider window/);
  assert.throws(() => replay([newWindow(2), newWindow(1)]), /provider window/);
  assert.throws(() => replay([exchange(1), link(1)]), /attempt replay/);
  assert.throws(() => replay([exchange(1), save(2, 1)]), /unreserved attempt/);
  assert.throws(() => replay([exchange(1), save(1, 1), resolve(1, 'not-dispatched')]), /after settlement/);
  assert.throws(() => replay([exchange(1), save(1, 1), save(1, 2)]), /saved login replay/);
  assert.throws(() => replay([exchange(1), save(1, 1)], { carryIns: [1] }), /saved login/);
  assert.throws(() => replay([remove(1)]), /confirmed removal/);
  assert.deepEqual(decisions(replay([repair(1)])), ['login-unavailable']);
  assert.throws(() => replay([{ ...link(1), token: 'fixture-token' }]), /attempt/);
});

test('zero provider allocation preserves existing holds while refusing new provider work', () => {
  const report = replay([link(1), exchange(2), repair(1)], { providerItemLimit: 0, carryIns: [1] });
  assert.deepEqual(held(report.initial), [1, 1, 1]);
  assert.deepEqual(available(report.initial), [1, 0, 0, 0]);
  assert.deepEqual(decisions(report), ['provider-limit', 'provider-limit', 'same-login']);
});

test('the selected offer determines customer capacity independently of the provider allocation', () => {
  const events = Object.freeze([Object.freeze(link(1)), Object.freeze(exchange(2))]);
  const opening = { offerCode: connectOffers[0].code, carryIns: [1] };
  const report = replay(events, opening);
  assert.deepEqual(available(report.initial), [2, 3, 2, 1]);
  assert.deepEqual(held(report.steps[1]), [2, 2, 3]);
  assert.deepEqual(replay(events, opening), report);
});
