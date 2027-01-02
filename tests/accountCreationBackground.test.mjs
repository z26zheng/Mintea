import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import * as React from 'react';
import * as jsx from 'react/jsx-runtime';
import * as query from '@tanstack/react-query';
import ts from 'typescript';

import * as access from '../apps/mintea/lib/accountAccess.ts';
import * as recovery from '../apps/mintea/lib/accountCreationRecovery.ts';
import * as activity from '../apps/mintea/lib/recordedActivityOutcome.ts';
import { withRequestDeadline } from '../apps/mintea/lib/requestDeadline.ts';
import * as manual from '../packages/core/src/domain/manualAccounts.ts';
import { firstInvalidAddressField, parsePropertyMeasurement } from '../packages/core/src/domain/property.ts';
import { mountDomFixture } from './support/mountDomFixture.mjs';

function compile(file) {
  const { outputText } = ts.transpileModule(readFileSync(new URL('../apps/mintea/' + file, import.meta.url), 'utf8'), {
    fileName: file, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const load = new Function('require', 'exports', outputText);
  return modules => {
    const exports = {};
    load(id => modules[id] ?? {}, exports);
    return exports;
  };
}

const boundary = compile('lib/accountAccessBoundary.tsx');
const accountForm = compile('components/accounts/ManualAccountForm.tsx');
const accountRoute = compile('app/account/new.tsx');
const propertyRoute = compile('app/account/new-property.tsx');
const pass = ({ children }) => children;
const noop = () => {};
const originalTransfer = {
  accountId: 'source', destinationId: null, sourceCurrency: 'USD', amountCurrency: 'USD', sourceChosen: true,
  transactionAccount: { id: 'source', suggestedId: null }, amount: '25.75', description: 'Fictional transfer',
  date: '2026-12-30', tagIds: ['example-tag'], notes: 'Example memo', showDetails: true,
};

// Use real React Activity cleanup, the access monitor, route receipt and
// mutation lifecycle. Only controls, backing reads and the write are fictional.
async function startSave(t, kind, { withoutRecovery = false, recordActivity, transfer = false, pause = true, platform = 'ios' } = {}) {
  const { root, document } = mountDomFixture(t);
  const controls = new Map();
  const disk = new Map();
  const reply = Promise.withResolvers();
  const writes = [];
  const departures = [];
  const refreshes = [];
  let route = 'editor';
  let covered = false;
  let household = 'family';
  let fault;
  let pendingMembership;
  let monitor;
  let settled;
  const source = { id: 'source', owner_user_id: 'reader', household_id: 'family', visibility: 'private', plaid_item_id: null };
  let rows = transfer ? [source] : [];
  const origin = {};
  let transferSetup;
  let handoff;
  function makeQueryClient() {
    const cache = new query.QueryClient();
    const invalidate = cache.invalidateQueries.bind(cache);
    cache.invalidateQueries = (...args) => {
      const state = monitor.getSnapshot();
      refreshes.push(state.cache === cache && state.status === 'ready');
      return invalidate(...args);
    };
    return cache;
  }
  function Control(props) {
    React.useLayoutEffect(() => {
      controls.set(props.label, props);
      return () => { controls.delete(props.label); };
    });
    return React.createElement('span', null, props.label);
  }
  const ui = { Button: Control, Field: Control, Loading: pass, Card: pass, Screen: pass, IconBadge: noop,
    SegmentedControl: noop, ErrorNotice: noop, ModalHeader: noop, Money: noop };
  let visibility;
  document.visibilityState = 'visible';
  document.addEventListener = (type, handler) => { if (type === 'visibilitychange') visibility = handler; };
  document.removeEventListener = document.defaultView.addEventListener = document.defaultView.removeEventListener = noop;
  const native = { Platform: { OS: platform }, Keyboard: { dismiss: noop }, Text: pass, View: pass, ScrollView: pass,
    Pressable: pass, useWindowDimensions: () => ({ width: 390, fontScale: 1 }),
    AppState: { currentState: 'active', addEventListener(_, handler) { visibility = handler; return { remove: noop }; } } };
  function changeVisibility(visible) {
    document.visibilityState = visible ? 'visible' : 'hidden';
    native.AppState.currentState = visible ? 'active' : 'background';
    visibility(native.AppState.currentState);
  }
  const client = { from(table) {
    return {
      select() { return this; }, is() { return this; }, order() { return this; }, range() { return this; },
      async abortSignal() {
        if (table === 'household_members' && pendingMembership) await pendingMembership.promise;
        const data = table === 'accounts' ? rows : [{ user_id: auth.queryViewer, household_id: household, role: 'owner' }];
        return fault ?? { data, error: null, status: 200 };
      },
    };
  } };
  const auth = { client, queryViewer: 'reader', session: { user: { id: 'reader' } }, sessionScope: {}, mfaStatus: 'ready' };
  const user = { useAuth: () => {
    const sessionScope = auth.sessionScope;
    return { ...auth, isCurrentSession: () => sessionScope === auth.sessionScope };
  } };
  const router = { Link: pass, useIsFocused: () => true, useFocusEffect: noop, useRouter: () => ({}),
    useRoute: () => ({ key: route }), useNavigation: () => ({ isFocused: () => true }),
    useLocalSearchParams: () => ({ recordActivity, transferSetup, activityReturn: recordActivity && 'return-here' }) };
  const base = { react: React, 'react/jsx-runtime': jsx, 'react-native': native, 'expo-router': router };
  const gate = boundary({
    ...base, './auth': user, './accountAccess': access, '@tanstack/react-query': query, '../components/ui': ui,
    './authFlow': { sessionExitCopy: () => ({}) }, '../components/PublicResources': { PublicResourceLink: noop },
    './routeModal': { RouteFocusProvider: pass }, './tabRefresh': { linkTabRefresh: noop },
  });
  function save(_, input) { writes.push(input); return reply.promise; }
  const forms = {
    ...base, '../../lib/auth': user, '../../lib/accountAccessBoundary': gate, '../../lib/accountAccess': access,
    '../../lib/accountCreationRecovery': recovery, '../../lib/requestDeadline': { withRequestDeadline },
    '../../lib/recordedActivityOutcome': activity,
    '../../lib/sessionStorage': { sessionStorage: {
      async updateIfCurrent(key, matches, [[, value]]) {
        if (!matches(disk.get(key) ?? null)) return false;
        disk.set(key, value);
        return true;
      },
      async removeIfCurrent(key, matches) { return matches(disk.get(key) ?? null) && disk.delete(key); },
    } },
    '@tanstack/react-query': {
      ...query,
      useMutation(options) {
        const mutation = query.useMutation(options);
        return { ...mutation, mutate(input) { settled = mutation.mutateAsync(input); } };
      },
      useQuery({ queryKey: [key] }) {
        if (key.startsWith('pending-')) {
          const raw = disk.get(`mintea.${kind === 'manual' ? 'manual-account' : kind}-create.${auth.queryViewer}.${household}`);
          return { isError: withoutRecovery, isPending: false, data: raw && JSON.parse(raw) };
        }
        const data = key === 'profile' ? { id: auth.queryViewer, household_id: household, timezone: 'UTC' }
          : key === 'accounts' ? rows : 'USD';
        return { data, isSuccess: true, isFetchedAfterMount: true };
      },
    },
    '@mintea/core': {
      ...manual, firstInvalidAddressField, parsePropertyMeasurement, formatMoney: String, formatExactMoney: String,
      accountsQuery: () => ({ queryKey: ['accounts'] }), profileQuery: () => ({ queryKey: ['profile'] }),
      createProperty: save, createManualAccount: save,
    },
    '../ui': ui, '../../components/ui': ui, '../../components/RequireAuth': { RequireAuth: pass },
    '../useDraftExit': { useDraftExit: () => ({}) }, '../../components/useDraftExit': { useDraftExit: () => ({}) },
    '../family/NewAccountAudience': { useNewAccountAudience: () => ({}) },
    '../../components/family/NewAccountAudience': { useNewAccountAudience: () => ({}) },
    '../ManualCurrencyPicker': { ManualCurrencyPicker: noop }, '../SaveSummary': { SaveSummary: noop },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: noop },
    '../../lib/useDismiss': { useDismiss: () => () => { departures.push(route); } },
    '../../lib/useAccountSaveFocus': { useAccountSaveFocus: () => ({ request: noop }) },
    '../../lib/useInlineFocus': { useInlineFocus: () => ({ target: noop }) },
    '../../lib/breakpoints': { BREAKPOINTS: { md: 768 }, useBreakpoint: () => ({}) },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) }, '../../lib/useReportingDate': { useReportingDate: () => '2027-01-01' },
    '../../lib/formKeyboard': { formKeyboardDismissMode: noop },
    '../../lib/manualAccountEntry': { normalizeOpeningBalance: value => value, accountTypeColumns: () => 2 },
    '../../lib/routeModal': { useReplaceRouteModal: () => noop, useRememberCreatedAccountFocus: () => noop },
    '../../lib/useAccountDisambiguation': { useAccountDisambiguation: noop },
    '../../lib/accountDisambiguation': { accountChoiceLabel: row => row.name },
  };
  const property = kind === 'property';
  const Route = property ? propertyRoute(forms).default
    : accountRoute({ ...forms, '../../components/accounts/ManualAccountForm': accountForm(forms) }).default;
  function Scene() {
    const current = gate.useAccountAccess();
    monitor = current.monitor;
    handoff = current.transferSetup;
    // DeviceLockScene can stay hidden after the access monitor has resumed.
    return React.createElement(React.Activity, { mode: covered ? 'hidden' : 'visible' },
      React.createElement(gate.AccountAccessScene, { key: route }, React.createElement(Route)));
  }
  const render = () => React.act(async () => root.render(React.createElement(gate.AccountAccessQueries,
    { makeQueryClient }, React.createElement(Scene))));
  await render();
  if (transfer) {
    transferSetup = handoff.begin(origin, 'reader', household, 0, monitor.verifiedScope(), structuredClone(originalTransfer), auth.sessionScope);
  }
  if (recordActivity) {
    activity.activityAccountSetups.set(monitor, { token: 'return-here',
      scope: { viewerId: 'reader', householdId: household, revision: 0, sessionScope: auth.sessionScope } });
  }
  const fields = property ? { 'Property name': 'Fictional home', 'Street address': '123 Example Street',
    City: 'Example', 'State (two letters)': 'WA', 'ZIP code': '98101', 'Property value (USD)': '1000' }
    : { 'Account name': 'Fictional checking', 'Balance held (USD)': '10' };
  await React.act(() => {
    for (const [label, value] of Object.entries(fields)) controls.get(label).onChangeText(value);
  });
  const add = withoutRecovery ? property ? 'Add property without recovery' : 'Add without recovery'
    : property ? 'Add property' : 'Add account';
  assert.ok(controls.has(add) && !controls.get(add).disabled);
  await React.act(async () => {
    controls.get(add).onPress();
    await new Promise(resolve => query.notifyManager.schedule(resolve));
  });
  assert.equal(writes.length, 1);
  assert.equal(disk.size, withoutRecovery ? 0 : 1);
  if (pause) {
    await React.act(() => { changeVisibility(false); });
    assert.equal(controls.size, 0, 'Activity suspended the editor layout effects');
  }
  const account = { id: 'created', owner_user_id: 'reader', household_id: 'family', visibility: 'private',
    is_manual: true, is_asset: true, plaid_item_id: null, currency: 'USD', type: property ? 'real_estate' : 'depository',
    current_balance_cents: property ? writes[0].estimatedValueCents : writes[0].balanceCents, name: writes[0].name };
  return {
    controls, disk, departures, writes, refreshes,
    takeTransfer: () => handoff.take(origin, auth.queryViewer, monitor.getSnapshot().revision, monitor.verifiedScope(), auth.sessionScope),
    activityId: () => activity.activityAccountSetups.get(monitor)?.accountId,
    async holdMembershipAfterAddition() {
      // A foreground recheck sees the new account before its sibling
      // membership read returns. No visibility or AppState event is needed.
      rows = [source, account];
      pendingMembership = Promise.withResolvers();
      let verification;
      await React.act(async () => {
        verification = monitor.verify();
        await new Promise(resolve => query.notifyManager.schedule(resolve));
      });
      assert.equal(document.visibilityState, 'visible');
      assert.equal(monitor.getSnapshot().status, 'checking');
      assert.equal(monitor.getSnapshot().changedWhileChecking, true);
      assert.equal(monitor.verifiedScope(), undefined);
      assert.equal(controls.size, 0);
      return async error => {
        fault = error;
        await React.act(async () => {
          pendingMembership.resolve();
          pendingMembership = undefined;
          await verification;
        });
        assert.equal(monitor.getSnapshot().status, error ? 'unavailable' : 'ready');
      };
    },
    async observeAddition(id) { rows = [{ ...account, id }]; await this.resume(); },
    async succeed({ visible = true, returned = account } = {}) {
      if (visible && household === 'family' && auth.queryViewer === 'reader') rows = transfer ? [source, account] : [account];
      await React.act(async () => {
        reply.resolve(property ? { account: returned, property: { account_id: returned.id } } : returned);
        await settled;
        await new Promise(resolve => query.notifyManager.schedule(resolve));
      });
    },
    async loseReply() {
      await React.act(async () => {
        reply.reject(new Error('Lost reply'));
        await assert.rejects(settled, /Lost reply/);
        await new Promise(resolve => query.notifyManager.schedule(resolve));
      });
    },
    async resume(error) {
      fault = error;
      await React.act(async () => {
        if (document.visibilityState === 'hidden') changeVisibility(true);
        await monitor.verify({ block: true });
      });
      assert.equal(monitor.getSnapshot().status, error ? 'unavailable' : 'ready');
    },
    async cover(value) { covered = value; await render(); },
    async replaceRoute() { route = 'replacement'; await render(); },
    async replaceLogin(viewer = 'reader') {
      auth.queryViewer = viewer;
      auth.session = { user: { id: viewer } };
      auth.sessionScope = {};
      rows = [];
      await render();
    },
    async switchHousehold() { household = 'another'; rows = []; await this.resume(); },
  };
}

const denied = { status: 403, error: { code: '42501', message: 'Sign in again or verify your authenticator to access Mintea.' }, data: null };
const offline = { status: 0, error: new Error('Offline'), data: null };

for (const kind of ['manual', 'property']) {
  test(kind + ' visible save closes once and clears its own recovery marker', async t => {
    const view = await startSave(t, kind, { pause: false });
    await view.succeed();
    assert.deepEqual(view.departures, ['editor']);
    assert.equal(view.disk.size, 0);
  });

  for (const platform of ['ios', 'android', 'web']) {
    for (const withoutRecovery of [false, true]) {
      test(`${platform} ${kind} confirmation closes once after recheck ${withoutRecovery ? 'without' : 'with'} recovery`, async t => {
        const view = await startSave(t, kind, { withoutRecovery, platform });
        await view.succeed();
        assert.deepEqual(view.departures, []);
        await view.resume(offline);
        assert.deepEqual(view.departures, []);
        assert.deepEqual(view.refreshes, []);
        assert.equal(view.disk.size, withoutRecovery ? 0 : 1);
        await view.resume();
        await view.resume();
        assert.deepEqual(view.departures, ['editor']);
        assert.deepEqual(view.refreshes, [true]);
        assert.equal(view.disk.size, 0);
        assert.equal(view.writes.length, 1);
      });
    }
  }

  for (const field of ['owner_user_id', 'household_id']) {
    test(kind + ' ignores a hidden response with the wrong ' + field, async t => {
      const view = await startSave(t, kind);
      await view.succeed({ returned: { id: 'created', owner_user_id: 'reader', household_id: 'family', [field]: 'other' } });
      await view.resume();
      assert.deepEqual(view.departures, []);
      assert.deepEqual(view.refreshes, []);
      assert.equal(view.disk.size, 1);
    });
  }

  test(kind + ' success received during a failed check survives a retry with the same account list', async t => {
    const view = await startSave(t, kind);
    await view.resume(offline);
    await view.succeed({ visible: false });
    assert.deepEqual(view.departures, []);
    assert.equal(view.disk.size, 1);
    await view.resume();
    assert.deepEqual(view.departures, ['editor']);
    assert.equal(view.disk.size, 0);
    assert.equal(view.writes.length, 1);
  });

  test(kind + ' save confirmed before a denial stays hidden until the owner returns', async t => {
    const view = await startSave(t, kind);
    await view.succeed();
    await view.resume(denied);
    assert.deepEqual(view.departures, []);
    assert.equal(view.disk.size, 1);
    await view.resume();
    assert.deepEqual(view.departures, ['editor']);
    assert.equal(view.disk.size, 0);
    assert.equal(view.writes.length, 1);
  });

  test(kind + ' hidden confirmation cannot follow the reader to another household', async t => {
    const view = await startSave(t, kind);
    await view.succeed();
    await view.switchHousehold();
    assert.deepEqual(view.departures, []);
    assert.equal(view.disk.size, 1);
    assert.equal(view.writes.length, 1);
  });

  test(kind + ' confirmed save waits for the outer device cover to lift, even after access returns', async t => {
    const view = await startSave(t, kind);
    await view.cover(true);
    await view.succeed();
    await view.resume();
    assert.deepEqual(view.departures, []);
    assert.deepEqual(view.refreshes, []);
    assert.equal(view.disk.size, 1);
    await view.cover(false);
    assert.deepEqual(view.departures, ['editor']);
    assert.deepEqual(view.refreshes, [true]);
    assert.equal(view.disk.size, 0);
    assert.equal(view.writes.length, 1);
  });

  test(kind + ' saved confirmation cannot cross into a later login by the same reader', async t => {
    const view = await startSave(t, kind);
    await view.succeed();
    await view.replaceLogin();
    await view.resume();
    assert.deepEqual(view.departures, []);
    assert.deepEqual(view.refreshes, []);
    assert.equal(view.disk.size, 1);
    assert.equal(view.writes.length, 1);
  });

  for (const id of ['created', 'unrelated']) {
    test(kind + ' completion after a verified ' + id + ' addition respects the new editor', async t => {
      const view = await startSave(t, kind);
      await view.observeAddition(id);
      assert.deepEqual(view.departures, []);
      await view.succeed({ visible: false });
      assert.deepEqual(view.departures, id === 'created' ? ['editor'] : []);
      assert.equal(view.disk.size, id === 'created' ? 0 : 1);
      assert.equal(view.writes.length, 1);
    });
  }

  test(kind + ' confirmation does not discard a replacement recovery marker', async t => {
    const view = await startSave(t, kind);
    await view.succeed();
    const [key] = view.disk.keys();
    const next = JSON.stringify(recovery.newAccountCreationAttempt('second-attempt-123456'));
    view.disk.set(key, next);
    await view.resume();
    assert.equal(view.disk.get(key), next);
    assert.equal(view.writes.length, 1);
  });

  test(kind + ' lost reply leaves the explicit recovery check available without retrying the write', async t => {
    const view = await startSave(t, kind);
    await view.loseReply();
    await view.resume();
    assert.ok(view.controls.has(kind === 'property' ? 'Check property save' : 'Check account save'));
    assert.deepEqual(view.departures, []);
    assert.equal(view.disk.size, 1);
    assert.equal(view.writes.length, 1);
  });

  for (const [reason, retire] of [
    ['route change', view => view.replaceRoute()],
    ['replacement login', view => view.replaceLogin()],
    ['different reader', view => view.replaceLogin('second')],
    ['household change', view => view.switchHousehold()],
    ['confirmed access denial', view => view.resume(denied)],
    ['denial and re-verification', async view => { await view.resume(denied); await view.resume(); }],
  ]) {
    test(kind + ' late reply after ' + reason + ' cannot close a new form or erase recovery', async t => {
      const view = await startSave(t, kind);
      await retire(view);
      await view.succeed();
      await view.resume();
      assert.deepEqual(view.departures, []);
      assert.deepEqual(view.refreshes, []);
      assert.equal(view.disk.size, 1);
      assert.equal(view.writes.length, 1);
    });
  }
}

test('first account confirmed while hidden offers recording only after rechecking the owner', async t => {
  const view = await startSave(t, 'manual', { recordActivity: '1' });
  await view.succeed();
  await view.resume(offline);
  assert.equal(view.controls.has('Record activity'), false);
  assert.equal(view.activityId(), undefined);
  await view.resume();
  assert.deepEqual(view.departures, []);
  assert.equal(view.controls.get('Record activity')?.disabled, false);
  assert.equal(view.activityId(), 'created');
  assert.equal(view.disk.size, 0);
  await React.act(() => { view.controls.get('Done').onPress(); });
  assert.deepEqual(view.departures, ['editor']);
  assert.equal(view.writes.length, 1);
});

test('a confirmed transfer destination resumes only the matching draft once after verification', async t => {
  const view = await startSave(t, 'manual', { transfer: true });
  await view.succeed();
  assert.deepEqual(view.departures, []);
  await view.resume();
  assert.deepEqual(view.departures, ['editor']);
  assert.deepEqual(view.takeTransfer(), originalTransfer);
  assert.equal(view.takeTransfer(), undefined);
  assert.equal(view.writes.length, 1);
});

for (const platform of ['web', 'ios', 'android']) {
  test(platform + ' an account addition before membership preserves the original transfer once', async t => {
    const view = await startSave(t, 'manual', { transfer: true, pause: false, platform });
    const release = await view.holdMembershipAfterAddition();
    await view.succeed();
    assert.equal(view.controls.size, 0);
    assert.deepEqual(view.departures, []);
    assert.deepEqual(view.refreshes, []);
    assert.equal(view.disk.size, 1);
    await release();
    assert.deepEqual(view.departures, ['editor']);
    assert.deepEqual(view.refreshes, [true]);
    assert.equal(view.disk.size, 0);
    assert.deepEqual(view.takeTransfer(), originalTransfer);
    assert.equal(view.takeTransfer(), undefined);
    assert.equal(view.writes.length, 1);
  });
}

for (const [reason, error] of [['a temporary error', offline], ['a confirmed denial', denied]]) {
  test('an account addition before membership waits through ' + reason, async t => {
    const view = await startSave(t, 'manual', { transfer: true, pause: false, platform: 'web' });
    const release = await view.holdMembershipAfterAddition();
    await view.succeed();
    await release(error);
    assert.deepEqual(view.departures, []);
    assert.deepEqual(view.refreshes, []);
    assert.equal(view.disk.size, 1);
    await view.resume();
    assert.deepEqual(view.departures, ['editor']);
    // An acknowledgment is not permission to restore a draft after denial.
    assert.deepEqual(view.takeTransfer(), error === denied ? undefined : originalTransfer);
    assert.equal(view.takeTransfer(), undefined);
    assert.equal(view.disk.size, 0);
    assert.equal(view.writes.length, 1);
  });
}

for (const [reason, change] of [
  ['a new login', view => view.replaceLogin()],
  ['a different reader', view => view.replaceLogin('another')],
  ['a different household', view => view.switchHousehold()],
  ['a replacement editor', view => view.replaceRoute()],
]) {
  test('a pending manual save cannot resume a transfer in ' + reason, async t => {
    const view = await startSave(t, 'manual', { transfer: true, pause: false, platform: 'web' });
    const release = await view.holdMembershipAfterAddition();
    await view.succeed();
    await release(offline);
    await change(view);
    await view.resume();
    assert.deepEqual(view.departures, []);
    assert.deepEqual(view.refreshes, []);
    assert.equal(view.takeTransfer(), undefined);
    assert.equal(view.disk.size, 1);
    assert.equal(view.writes.length, 1);
  });
}
