import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import * as handoff from '../apps/mintea/lib/budgetPurchaseHandoff.ts';
import { transitionCredential } from '../apps/mintea/lib/assuranceState.ts';
import { tryToIsoDateInTimeZone } from '../packages/core/src/domain/dates.ts';

const { budgetPurchaseRequest, discardBudgetPurchase, readBudgetPurchase, stageBudgetPurchase,
  subscribeBudgetPurchase, takeBudgetPurchase } = handoff;

test('a Budget purchase is available once, within the same authenticated reporting scope and forecast currency', (t) => {
  const session = {};
  const scope = { userId: 'reader', householdId: 'home', today: '2026-12-22', timezone: 'America/Los_Angeles', currency: 'USD' };
  const snapshots = [];
  t.after(subscribeBudgetPurchase(() => snapshots.push(budgetPurchaseRequest())));
  t.after(() => discardBudgetPurchase(budgetPurchaseRequest()));

  assert.equal(stageBudgetPurchase(session, scope, 0), false);
  assert.equal(stageBudgetPurchase(session, scope, 1.2), false);
  assert.equal(stageBudgetPurchase(session, scope, 725), true);
  const request = budgetPurchaseRequest();
  assert.deepEqual(request, {});
  assert.equal(readBudgetPurchase(request, {}, scope), null);
  for (const changed of [{ userId: 'other' }, { householdId: 'other' }, { today: '2026-12-23' }, { timezone: 'UTC' }]) {
    assert.equal(readBudgetPurchase(request, session, { ...scope, ...changed }), null);
  }
  assert.equal(takeBudgetPurchase(request, session, { ...scope, currency: 'CAD' }), null);
  assert.deepEqual(readBudgetPurchase(request, session, scope), { amountCents: 725, currency: 'USD' });
  assert.equal(takeBudgetPurchase(request, session, scope), 725);
  assert.equal(takeBudgetPurchase(request, session, scope), null);
  assert.deepEqual(snapshots, [request, null]);
});

test('a newer Budget purchase replaces the pending request and an expired request cannot be used', (t) => {
  const session = {};
  const scope = { userId: 'reader', householdId: 'home', today: '2026-12-22', timezone: 'UTC', currency: 'USD' };
  let time = Date.now();
  t.mock.method(Date, 'now', () => time);
  t.after(() => discardBudgetPurchase(budgetPurchaseRequest()));
  stageBudgetPurchase(session, scope, 725);
  const old = budgetPurchaseRequest();
  stageBudgetPurchase(session, scope, 1975);
  const current = budgetPurchaseRequest();
  assert.notEqual(current, old);
  discardBudgetPurchase(old);
  assert.equal(readBudgetPurchase(old, session, scope), null);
  assert.equal(budgetPurchaseRequest(), current);
  time += 120_000;
  assert.equal(readBudgetPurchase(current, session, scope), null);
  assert.equal(takeBudgetPurchase(current, session, scope), null);
});

test('cold Plan entry waits for the current profile and survives a copied credential', async (t) => {
  const timezone = 'UTC';
  const today = tryToIsoDateInTimeZone(new Date(), timezone);
  const scope = { userId: 'reader', householdId: 'home', today, timezone, currency: 'USD' };
  const profile = { id: scope.userId, household_id: scope.householdId, timezone };
  const session = { user: { id: scope.userId }, access_token: 'credential' };
  let credential = transitionCredential({ session: null, credentialScope: null }, 'INITIAL_SESSION', session);
  const owner = credential.credentialScope;
  const reads = [];
  const state = [];
  let slot;
  const effects = [];
  function useEffect(effect, deps) {
    const index = slot++;
    const previous = state[index];
    if (previous?.deps.every((value, index) => Object.is(value, deps[index]))) return;
    effects.push(() => {
      previous?.cleanup?.();
      state[index] = { deps, cleanup: effect() };
    });
  }
  const modules = {
    react: {
      useEffect, useLayoutEffect: useEffect,
      useRef(value) { return state[slot++] ??= { current: value }; },
      useState(initial) {
        const index = slot++;
        if (!(index in state)) state[index] = initial;
        return [state[index], (value) => { state[index] = value; }];
      },
      useSyncExternalStore: (_, read) => read(),
    },
    '@tanstack/react-query': { onlineManager: { isOnline: () => true } },
    '@mintea/core': { tryToIsoDateInTimeZone },
    '../../lib/auth': { useAuth: () => ({ ...credential, mfaStatus: 'ready' }) },
    '../../lib/budgetPurchaseHandoff': handoff,
    '../../lib/householdCalendar': { useHouseholdCalendar: () => calendar },
  };
  let trackingFetch = false;
  let fetching = true;
  const calendar = { ready: true, requireCurrent() {}, profile: { data: { ...profile, household_id: 'stale-cache' },
    get isFetching() { trackingFetch = true; return fetching; },
    refetch: ({ cancelRefetch }) => {
      assert.equal(cancelRefetch, false);
      return new Promise((resolve) => reads.push(resolve));
    } } };
  const source = readFileSync(new URL('../apps/mintea/components/planning/useBudgetPurchase.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const exports = {};
  new Function('require', 'exports', outputText)((name) => modules[name], exports);
  const render = (active = true) => {
    slot = 0;
    const offer = exports.useBudgetPurchase(active, today);
    effects.splice(0).forEach((effect) => effect());
    return offer;
  };
  t.after(() => discardBudgetPurchase(budgetPurchaseRequest()));

  stageBudgetPurchase(owner, scope, 725);
  assert.equal(render().status, 'checking');
  // TanStack Query only notifies the parent about properties observed while
  // fetching. An unchanged profile can settle before the verification callback.
  assert.equal(trackingFetch, true);
  credential = transitionCredential(credential, 'SIGNED_IN', { ...session, user: { ...session.user } });
  assert.equal(render().status, 'checking');
  assert.equal(reads.length, 1);
  stageBudgetPurchase(owner, scope, 1999);
  assert.equal(render().status, 'checking');
  reads[0]({ isSuccess: true, data: profile });
  await Promise.resolve();
  assert.equal(render().status, 'checking');
  reads[1]({ isSuccess: false });
  await Promise.resolve();
  assert.equal(budgetPurchaseRequest(), null);
  assert.equal(render().status, 'unavailable');

  stageBudgetPurchase(owner, scope, 999);
  assert.equal(render().status, 'checking');
  reads[2]({ isSuccess: true, data: profile });
  await Promise.resolve();
  assert.equal(render().status, 'checking');
  calendar.profile.data = profile;
  assert.equal(render().status, 'checking');
  fetching = false;
  const offer = render();
  assert.equal(offer.amountCents, 999);
  assert.equal(offer.take('CAD'), null);
  assert.equal(render(false), null);
  assert.equal(offer.take('USD'), null);
  assert.equal(render().status, 'checking');
  reads[3]({ isSuccess: true, data: profile });
  await Promise.resolve();
  assert.equal(render().take('USD'), 999);
  assert.equal(render(), null);
});
