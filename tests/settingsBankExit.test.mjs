import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate as flush } from 'node:timers/promises';
import test from 'node:test';
import { MutationObserver, onlineManager, QueryClient } from '@tanstack/react-query';
import ts from 'typescript';
import { accountTypeLabels } from '../apps/mintea/lib/accountDisambiguation.ts';
import { simplefinAccessLabel, simplefinImportHref } from '../apps/mintea/lib/bankConnectionNavigation.ts';
import { getPublicSupportContact, publicProviderNotice } from '../apps/mintea/lib/publicResources.ts';
import { allowsSimplefinActivity } from '../apps/mintea/lib/simplefin.ts';
import { bankReviewStatus } from '../apps/mintea/components/settings/bankReviewState.ts';
import { sameSettingsConnection } from '../apps/mintea/components/settings/settingsDrafts.ts';
import * as mutations from '../apps/mintea/components/settings/settingsMutations.ts';
import * as deadlines from '../apps/mintea/lib/requestDeadline.ts';
import { moveInlineRadio } from '../apps/mintea/lib/choiceKeyboard.ts';
import { assessConnection } from '../packages/core/src/domain/connectionHealth.ts';

function bankAction(file, component, platform = 'web', support = {}) {
  const source = readFileSync(new URL(`../apps/mintea/components/settings/${file}.tsx`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(`${source}\nexport { ${component} };`, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const queryClient = new QueryClient({ defaultOptions: { mutations: { networkMode: 'online', retry: false } } });
  const requests = [];
  const routes = [];
  const signals = [];
  const reads = new Map();
  const queries = new Map();
  const slots = [];
  let cursor = 0;
  let operation;
  let reply;
  let accountReply;
  let focused = true;
  let accountAccess = null;
  const navigation = { isFocused: () => focused, addListener: () => () => {} };
  let sessionScope = {};
  let exchangeReview = null;
  let enrollmentPaused = false;
  let statusReply = async () => 'none';
  let retryConfirmation = async () => null;
  let checkAvailability;
  let verifiedAvailability = false;
  const makeExchangeStore = () => {
    let unavailableReview = null;
    let latestAvailabilityCheck;
    return {
      read: () => exchangeReview,
      readUnavailableReview: () => unavailableReview?.review === exchangeReview ? unavailableReview : null,
      beginReviewAvailabilityCheck(review) {
        if (!review || review !== exchangeReview) return;
        unavailableReview = null;
        const check = { review };
        latestAvailabilityCheck = check;
        return (availability) => {
          if (latestAvailabilityCheck === check && review === exchangeReview && availability === 'unavailable') unavailableReview = check;
        };
      },
      isEnrollmentPaused: () => enrollmentPaused,
      getRevision: () => 0,
      observe: (_, status) => {
        if (status !== 'none') exchangeReview = { phase: status === 'pending' ? 'pending' : 'unconfirmed' };
        return exchangeReview;
      },
      acknowledge: (review, status) => {
        if (review === exchangeReview) exchangeReview = status === 'none' ? null : { ...review, differentBank: status };
      },
    };
  };
  let exchangeStore = makeExchangeStore();
  const client = {};
  const node = (type, props) => ({ type, props });
  const modules = {
    react: {
      useEffect: () => {},
      useLayoutEffect(effect, deps) {
        const index = cursor++;
        const prior = slots[index];
        if (prior && deps.every((dependency, i) => Object.is(dependency, prior.deps[i]))) return;
        prior?.dispose?.();
        slots[index] = { deps, dispose: effect() };
      },
      useId: () => 'disconnect-description',
      useRef: (current) => slots[cursor++] ??= { current },
      useState(initial) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = initial;
        return [slots[index], (next) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }];
      },
    },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: platform }, Pressable: 'Pressable', Text: 'Text', View: 'View' },
    'expo-constants': { default: {} },
    'expo-router': { useIsFocused: () => focused, useNavigation: () => navigation,
      useRouter: () => ({ push: (href) => routes.push(href) }) },
    '@expo/vector-icons/Ionicons': {},
    '@tanstack/react-query': {
      onlineManager,
      useQueryClient: () => queryClient,
      useIsMutating: () => 0,
      useQuery: (options) => {
        const { queryKey } = options;
        queries.set(queryKey[0], options);
        return reads.get(queryKey[0]) ?? { data: queryClient.getQueryData(queryKey) };
      },
      useMutation: (options) => {
        const observer = slots[cursor++] ??= new MutationObserver(queryClient, options);
        observer.setOptions(options);
        return { ...observer.getCurrentResult(), mutate: (variables) => { operation = observer.mutate(variables).catch((error) => error); } };
      },
    },
    '@mintea/core': {
      queryKeys: { accounts: ['accounts'], plaidItems: ['plaid-items'], profile: ['profile'] },
      profileQuery: () => ({ queryKey: ['profile'] }),
      assessConnection,
      fetchPlaidItems: (_client, signal, options) => { requests.push(options); signals.push(signal); return Promise.resolve([]); },
      fetchAccounts: (_client, signal) => accountReply(signal),
      formatFullDate: (date) => date,
      tryToIsoDateInTimeZone: (date, timeZone) => date.toLocaleDateString('sv-SE', { timeZone }),
      normalizePlaidPhoneNumber: (phone) => phone,
      disconnectPlaidItem: (_client, id, mode, _options, signal) => {
        requests.push([id, mode]); signals.push(signal); return reply?.(signal);
      },
      approvePlaidActivityReview: (_client, { id }, approved, signal) => { requests.push([id, approved]); signals.push(signal); return reply?.(signal); },
      syncPlaidItem: (_client, id, options) => { requests.push([id, options]); return reply?.(); },
      syncIssueNotice: () => null,
      updatePlaidItemPhone: (_client, { id }, phone) => { requests.push([id, phone]); return reply?.(); },
    },
    '../../lib/auth': { useAuth: () => {
      const scope = sessionScope;
      return { client, sessionScope, session: { user: { id: 'reader' } }, isCurrentSession: () => scope === sessionScope };
    } },
    '../../lib/accountDisambiguation': { accountTypeLabels },
    '../../lib/accountAccessBoundary': { useAccountAccess: () => accountAccess },
    '../../lib/deviceLock': { useDeviceLock: () => null },
    '../../lib/requestDeadline': deadlines,
    '../../lib/usePlaidConnect': { plaidExchangeReviewBusy: (review) => review?.phase === 'exchanging' || review?.phase === 'recovering',
      usePlaidConnect: () => ({ retryConfirmation }),
      usePlaidExchangeReview: () => ({ review: exchangeReview, enrollmentPaused, unavailableReview: exchangeStore.readUnavailableReview(),
        checkStatus: statusReply, checkAvailability, store: exchangeStore }) },
    './SavedBankAuthorization': { SavedBankAuthorization: 'SavedBankAuthorization', bankConnectionSnapshot: JSON.stringify },
    '../../lib/routeModal': { useRouteModal: () => (...args) => routes.push(args) },
    '../../lib/choiceKeyboard': { moveInlineRadio },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../ui': { Button: 'Button', Card: 'Card', Divider: 'Divider', ErrorNotice: 'ErrorNotice', Field: 'Field', Skeleton: 'Skeleton' },
    '../AccountRefresh': { useAccountRefresh: () => ({}), RefreshFeedback: 'RefreshFeedback' },
    '../PlaidConnectOptions': { PlaidConnectOptions: 'PlaidConnectOptions', PlaidConnectionFeedback: 'PlaidConnectionFeedback' },
    '../PlaidLink': { LinkAccountButton: 'LinkAccountButton' },
    '../BankAvailability': { BankAvailability: 'BankAvailability' },
    './BankAvailability': { BankAvailability: 'BankAvailability' },
    '../SimplefinConnection': { SimplefinConnection: 'SimplefinConnection' },
    '../ConnectionHealth': { ConnectionDetail: 'ConnectionDetail' },
    './PlaidActivityReviews': { PlaidActivityReviews: 'PlaidActivityReviews' },
    './SettingsLinks': { SettingsDisclosure: 'SettingsDisclosure', SettingsHeading: 'SettingsHeading' },
    './bankReviewState': { bankReviewStatus },
    './DisconnectBank': { DisconnectBank: 'DisconnectBank' },
    './ConnectBankBalance': { ConnectBankBalance: 'ConnectBankBalance' },
    './settingsDrafts': { sameSettingsConnection },
    './settingsMutations': mutations,
    './settingsCatalog': { settingsTopics: { connect: { label: 'Connect a bank' } } },
    '../../lib/bankConnectionLabels': { bankConnectionLabels: () => new Map() },
    '../../lib/bankConnectionNavigation': { bankConnectionIntent: { read: () => undefined }, simplefinImportHref },
  };
  const { outputText: failureSource } = ts.transpileModule(readFileSync(new URL('../apps/mintea/components/PlaidLinkFailure.tsx', import.meta.url), 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const failure = {};
  new Function('exports', 'require', failureSource)(failure, (name) => ({
    './ui': modules['../ui'],
    '../lib/bankConnectionNavigation': { simplefinAccessLabel, simplefinImportHref },
    '../lib/publicResources': { publicProviderNotice, getPublicSupportContact: () => getPublicSupportContact(support) },
    '../lib/simplefin': { allowsSimplefinActivity },
  })[name] ?? modules[name] ?? {});
  modules['../PlaidLinkFailure'] = failure;
  modules['./PlaidLink'] = modules['../PlaidLink'];
  modules['./ui'] = modules['../ui'];
  modules['../lib/usePlaidConnect'] = modules['../../lib/usePlaidConnect'];
  const loaded = {};
  new Function('exports', 'require', outputText)(loaded, (name) => modules[name] ?? {});
  function find(tree, type, label) {
    if (tree?.type === failure.SimplefinBankOption || tree?.type === failure.BankCoverageRequest) {
      return find(tree.type(tree.props), type, label);
    }
    const sameType = tree?.type === type || (type === 'Bank' && tree?.type?.name === 'Bank');
    if (sameType && (!label || tree.props.label === label || tree.props.accessibilityLabel === label ||
      tree.props.children === label || (label instanceof RegExp && label.test([tree.props.children].flat().join(''))))) return tree.props;
    if (tree?.type === 'BankAvailability' && tree.props.renderSetup) {
      const canStartSetup = () => !!tree.props.check && tree.props.showCheck && verifiedAvailability;
      return find(tree.props.renderSetup(canStartSetup(), null, canStartSetup), type, label);
    }
    for (const child of [tree?.props?.children ?? []].flat(Infinity)) {
      const found = find(child, type, label);
      if (found) return found;
    }
  }
  return { queryClient, reads, queries, requests, routes, signals,
    setAccountReply: (next) => { accountReply = next; }, operation: () => operation, setReply: (next) => { reply = next; },
    exchangeReview: () => exchangeReview,
    unavailableReview: () => exchangeStore.readUnavailableReview(),
    setExchangeReview(value) { exchangeReview = value; },
    pauseEnrollment() { enrollmentPaused = true; },
    setStatusReply(value) { statusReply = value; },
    setCheckAvailability(value) { checkAvailability = value; },
    setVerifiedAvailability(value) { verifiedAvailability = value; },
    setRetryConfirmation(value) { retryConfirmation = value; },
    setAccountAccess(value) { accountAccess = value; },
    setFocused(value) { focused = value; },
    changeSession() { sessionScope = {}; exchangeReview = null; enrollmentPaused = false; exchangeStore = makeExchangeStore(); },
    find: (props, ...args) => { cursor = 0; return find(loaded[component](props), ...args); } };
}

test('a pending bank phone save allows local exit and can only clear its submitted draft', async () => {
  const bank = bankAction('BankSettings', 'Bank');
  const submitted = { item, value: '4155550110' };
  const next = { item, value: '4155550120' };
  const drafts = { current: submitted };
  const props = { item, phoneDraft: submitted, onPhoneDraft: (value, expected) => {
    assert.equal(expected, submitted);
    if (drafts.current === expected) drafts.current = value;
  } };
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  bank.setReply(() => { started.resolve(); return reply.promise; });
  bank.find(props, 'Button', 'Resume phone draft').onPress();
  bank.find(props, 'Button', 'Save phone').onPress();
  await started.promise;
  assert.deepEqual(bank.requests, [[item.id, submitted.value]]);
  assert.equal(bank.queryClient.isMutating({ mutationKey: ['settings'] }), 1);
  assert.equal(bank.queryClient.isMutating(mutations.sessionExitBlockingMutations), 0);
  drafts.current = next;
  reply.resolve(true);
  assert.equal(await bank.operation() instanceof Error, false);
  assert.equal(drafts.current, next);
  bank.queryClient.clear();
});

const item = { id: 'bank-item', owner_user_id: 'reader', household_id: 'household', status: 'good' };

test('the balance request targets only the expanded, freshly verified Production login owned by the reader', async (t) => {
  const production = { ...item, plaid_environment: 'production', institution_name: 'Example Bank', error_code: null };
  const variants = [
    ['owner', production],
    ['other reader', { ...production, owner_user_id: 'other' }],
    ['Sandbox', { ...production, plaid_environment: 'sandbox' }],
    ['legacy environment', { ...production, plaid_environment: undefined }],
    ['unsupported balance', { ...production, status: 'error', error_code: 'BALANCE_REFRESH_UNSUPPORTED' }],
    ['expired consent', { ...production, consent_expires_at: '2000-01-01T00:00:00Z' }],
    ['ambiguous bank', { ...production, institution_name: null }],
  ];
  for (const platform of ['web', 'ios', 'android']) {
    for (const [kind, connection] of variants) {
      const bank = bankAction('BankSettings', 'BankSettings', platform);
      t.after(() => bank.queryClient.clear());
      const snapshot = { status: 'ready', revision: 1, cache: bank.queryClient };
      bank.setAccountAccess({ ...snapshot, managed: true,
        monitor: { getSnapshot: () => snapshot, lastVerifiedHousehold: () => 'household' } });
      const fresh = { isSuccess: true, isFetchedAfterMount: true, isPaused: false, isFetching: false };
      bank.reads.set('profile', { ...fresh, data: bank.queryClient.setQueryData(['profile'], { id: 'reader', household_id: 'household' }) });
      const itemKey = ['plaid-items', 'settings', 'reader'];
      bank.reads.set('plaid-items', { ...fresh, data: bank.queryClient.setQueryData(itemKey, [connection]) });
      bank.reads.set('plaid-disconnect-progress', { ...fresh, data: bank.queryClient.setQueryData(['plaid-disconnect-progress', 'reader'], []) });
      const props = { topic: null, onTopic() {}, phoneDrafts: {} };
      const collapsed = bank.find(props, 'Bank');
      assert.equal(collapsed.canCheckCurrentBalance(), false);
      collapsed.onToggle();
      const expanded = bank.find(props, 'Bank');
      assert.equal(expanded.canCheckCurrentBalance(), kind === 'owner', `${platform}: ${kind}`);
      if (kind === 'owner') {
        bank.setFocused(false);
        assert.equal(expanded.canCheckCurrentBalance(), false);
        bank.setFocused(true);
        assert.equal(expanded.canCheckCurrentBalance(), true);
        snapshot.status = 'checking';
        assert.equal(expanded.canCheckCurrentBalance(), false);
        snapshot.status = 'ready';
        assert.equal(expanded.canCheckCurrentBalance(), true);
        await bank.queryClient.invalidateQueries({ queryKey: itemKey, refetchType: 'none' });
        assert.equal(expanded.canCheckCurrentBalance(), false);
      }
    }
  }
});

test('the selected-bank balance control passes one owned Item and drops its old authorization on sign-in change', (t) => {
  const bank = bankAction('BankSettings', 'Bank');
  t.after(() => bank.queryClient.clear());
  const props = { item: { ...item, institution_name: 'Example Bank' }, label: 'Example Bank',
    expanded: true, verifiedStatus: true, canCheckCurrentBalance: () => true };
  const control = bank.find(props, 'ConnectBankBalance');
  assert.deepEqual(control.target, { itemId: item.id, ownerId: item.owner_user_id, householdId: item.household_id });
  assert.equal(control.mayAct(), true);
  bank.changeSession();
  bank.find(props, 'ConnectBankBalance');
  assert.equal(control.mayAct(), false);
  assert.equal(bank.find({ ...props, expanded: false }, 'ConnectBankBalance'), undefined);
  assert.equal(bank.find({ ...props, pendingMode: 'keep' }, 'ConnectBankBalance'), undefined);
  assert.equal(bank.find({ ...props, item: { ...props.item, owner_user_id: 'other-reader' } }, 'ConnectBankBalance'), undefined);
});

test('bank settings reads the saved environments in a separate viewer cache under the connections prefix', async (t) => {
  const bank = bankAction('BankSettings', 'BankSettings');
  t.after(() => bank.queryClient.clear());
  bank.reads.set('plaid-items', { refetch() {} });
  bank.find({ topic: 'connections', phoneDrafts: {} }, 'SettingsHeading');
  const read = bank.queries.get('plaid-items');
  assert.deepEqual(read.queryKey, ['plaid-items', 'settings', 'reader']);
  await read.queryFn({ signal: new AbortController().signal });
  assert.deepEqual(bank.requests, [{ includeEnvironment: true }]);
  assert.equal(bank.signals[0].aborted, false);
});

test('only an owner with a verified list sees the saved Plaid source before disconnecting', (t) => {
  for (const [environment, source] of [['sandbox', 'Plaid Sandbox'], ['production', 'Real bank via Plaid']]) {
    const bank = bankAction('BankSettings', 'Bank');
    t.after(() => bank.queryClient.clear());
    const props = { item: { ...item, plaid_environment: environment }, label: 'Bank connection 1',
      showOwnerDetails: true, expanded: true, verifiedStatus: true };
    const detail = (view) => bank.find(view, 'SettingsDisclosure').detail;
    assert.ok(detail(props).startsWith(source + ' · '));
    for (const unverified of [{ ...props, showOwnerDetails: false },
      { ...props, item: { ...props.item, owner_user_id: 'someone else' } },
      { ...props, item }, { ...props, item: { ...item, plaid_environment: 'unknown' } }]) {
      assert.doesNotMatch(detail(unverified), /Real bank via Plaid|Plaid Sandbox/);
    }
    bank.find(props, 'Button', 'Disconnect').onPress();
    assert.equal(bank.find(props, 'DisconnectBank').connectionLabel, 'Bank connection 1 (' + source + ')');
  }
});

test('saved connection details distinguish balance sources and date historical real-time updates', (t) => {
  const bank = bankAction('BankSettings', 'Bank');
  t.after(() => bank.queryClient.clear());
  const props = { item: { ...item, last_balance_refreshed_at: '2026-12-25T01:00:00Z' }, timeZone: 'America/Los_Angeles',
    showOwnerDetails: true, expanded: true };
  const production = { ...props, item: { ...props.item, plaid_environment: 'production' } };
  const sandbox = { ...props, item: { ...props.item, plaid_environment: 'sandbox' } };
  const cached = 'Balances come from Plaid’s last available data. Check your bank for current amounts.';
  const testData = 'Sandbox uses test transactions and balances.';
  const unknown = 'Balances may lag behind your bank. Check your bank for current amounts.';
  const recorded = 'Last recorded real-time update for at least one balance: 2026-12-24.';
  assert.ok(bank.find(production, 'Text', cached));
  assert.ok(bank.find(production, 'Text', recorded));
  assert.ok(bank.find({ ...production, item: { ...production.item, last_balance_refreshed_at: null } }, 'Text', cached));
  assert.equal(bank.find({ ...production, timeZone: undefined }, 'Text', recorded), undefined);
  assert.ok(bank.find(sandbox, 'Text', testData));
  assert.ok(bank.find(sandbox, 'Text', recorded));
  assert.equal(bank.find(sandbox, 'Text', cached), undefined);
  assert.ok(bank.find(props, 'Text', unknown));
  assert.ok(bank.find({ ...production, showOwnerDetails: false }, 'Text', unknown));
  assert.equal(bank.find({ ...production, showOwnerDetails: false }, 'Text', cached), undefined);
});
const review = { id: 'bank-review', state: 'pending', kind: 'transfer_removal' };
const disconnected = { removed: true, mode: 'keep', accountsKept: 1, accountsRemoved: 0 };

for (const platform of ['web', 'ios', 'android']) test(`${platform} checks eligibility before starting a new Link or asking for a profile`, (t) => {
  const setup = bankAction('../PlaidConnectOptions', 'PlaidConnectOptions', platform);
  t.after(() => setup.queryClient.clear());
  const props = { primaryLabel: 'Connect a bank' };
  const check = async () => ({ availability: 'available', periodEndsAt: null });
  setup.setVerifiedAvailability(true);
  assert.equal(setup.find(props, 'LinkAccountButton', props.primaryLabel).disabled, true, 'missing check is closed');
  assert.equal(setup.find(props, 'Pressable'), undefined);
  setup.setVerifiedAvailability(false);
  setup.setCheckAvailability(check);
  assert.equal(setup.find(props, 'LinkAccountButton', props.primaryLabel).disabled, true);
  assert.equal(setup.find(props, 'Pressable'), undefined);
  setup.setVerifiedAvailability(true);
  const limit = /may count toward a household connection limit, even if setup is interrupted/;
  const enabled = setup.find(props, 'LinkAccountButton', props.primaryLabel);
  const initial = enabled.description;
  assert.equal(enabled.disabled, false);
  assert.match(initial, /One bank login can cover several accounts/);
  assert.match(initial, limit);
  assert.equal(setup.find(props, 'BankAvailability').check, check);
  assert.equal(setup.find(props, 'BankAvailability').automatic, undefined);
  setup.find(props, 'Pressable').onPress();
  setup.find(props, 'Field', 'Plaid phone number').onChangeText('+12025550100');
  assert.match(setup.find(props, 'LinkAccountButton', 'Continue with this number').description, limit);
  assert.equal(setup.find(props, 'LinkAccountButton', 'Continue with this number').disabled, false);
  assert.equal(setup.find(props, 'LinkAccountButton', props.primaryLabel).description, initial);
  setup.setVerifiedAvailability(false);
  assert.equal(setup.find(props, 'LinkAccountButton', 'Continue with this number').disabled, true);
  assert.equal(setup.find(props, 'Field', 'Plaid phone number').value, '+12025550100');
  setup.setExchangeReview({ phase: 'unconfirmed' });
  assert.equal(setup.find(props, 'Field', 'Plaid phone number'), undefined);
  assert.equal(setup.find(props, 'BankAvailability').showCheck, false);
});

test('Keep accounts explains the balance editing limit before disconnection', (t) => {
  const review = bankAction('DisconnectBank', 'DisconnectBank');
  t.after(() => review.queryClient.clear());
  const choices = [];
  const props = { onConfirm: (mode) => choices.push(mode) };
  const check = async () => ({ availability: 'unavailable', periodEndsAt: '2099-10-03T14:05:06.000Z' });
  review.setCheckAvailability(check);
  for (const lastAccount of [true, false]) {
    assert.ok(review.find({ ...props, lastAccount }, 'Text', /This login may still count toward a household connection limit/));
    assert.equal(review.find({ ...props, lastAccount }, 'BankAvailability').check, check);
    assert.equal(review.find({ ...props, lastAccount }, 'BankAvailability').automatic, true);
  }
  const keep = review.find(props, 'Pressable', 'Keep accounts');
  assert.match(keep.accessibilityHint, /Manual balance edits require a supported currency\. Other balances keep their last saved value\./);
  assert.equal(review.find(props, 'View', 'What to do with these accounts').onKeyDown, moveInlineRadio);
  const archive = review.find(props, 'Pressable', 'Remove accounts from reports');
  for (const option of [keep, archive]) {
    const disclosure = review.find(props, 'Text', option.accessibilityHint);
    assert.equal(disclosure.nativeID, option['aria-describedby']);
    assert.ok(disclosure.nativeID);
  }
  assert.match(archive.accessibilityHint, /Archive accounts and their activity for everyone/);
  assert.deepEqual([keep.tabIndex, archive.tabIndex], [0, -1]);
  review.find(props, 'Button', 'Disconnect and keep').onPress();
  archive.onPress();
  assert.equal(review.find(props, 'Pressable', 'Remove accounts from reports').tabIndex, 0);
  assert.equal(review.find({ ...props, busy: true }, 'Pressable', 'Remove accounts from reports').tabIndex, -1);
  review.find(props, 'Button', 'Disconnect and archive').onPress();
  assert.deepEqual(choices, ['keep', 'remove']);
});

test('resuming and confirming Keep reports what was kept without promising balance edits', async (t) => {
  const bank = bankAction('BankSettings', 'Bank');
  t.after(() => bank.queryClient.clear());
  const notices = [];
  const props = { item, verifiedStatus: true, pendingMode: 'keep', onDisconnected: (message) => notices.push(message) };
  assert.ok(bank.find(props, 'Text', 'Your accounts and saved balances will be kept. Manual balance edits require a supported currency.'));
  bank.setReply(async () => disconnected);
  bank.find(props, 'Button', 'Finish disconnection').onPress();
  await bank.operation();
  assert.deepEqual(bank.requests, [[item.id, 'keep']]);
  assert.deepEqual(notices, ['Bank disconnected. 1 account kept.']);
});

test('a failed Plaid list leaves plain Import available without an outstanding exchange', () => {
  const bank = bankAction('BankSettings', 'BankSettings');
  const props = { topic: 'connections', phoneDrafts: {} };
  const refetches = [];
  const refetch = (options) => refetches.push(options);
  bank.reads.set('profile', { isSuccess: true, data: { id: 'reader', household_id: 'household' } });
  bank.reads.set('plaid-items', { isSuccess: true, isFetching: true, isFetchedAfterMount: false, data: [], refetch });
  assert.ok(bank.find(props, 'Text', 'Manual tracking and statement imports are free.'));
  assert.equal(bank.find(props, 'Button', 'Import statements').disabled, true);
  assert.deepEqual(refetches, [{ cancelRefetch: false }]);

  for (const failure of [{ isError: true }, { isPaused: true }]) {
    bank.reads.set('plaid-items', { ...failure, isFetchedAfterMount: true, refetch });
    const fallback = bank.find(props, 'Button', 'Import statements');
    assert.equal(fallback.disabled, false);
    assert.ok(bank.find(props, 'Text', 'Manual tracking and statement imports are free.'));
    bank.setFocused(false);
    fallback.onPress();
    bank.setFocused(true);
    assert.equal(bank.routes.length, 0);
    bank.setExchangeReview({ phase: 'unconfirmed' });
    fallback.onPress();
    assert.equal(bank.find(props, 'Button', 'Import statements').disabled, true);
    bank.setExchangeReview(null);
    assert.equal(bank.routes.length, 0);
    fallback.onPress();
    assert.deepEqual(bank.routes.map(([route]) => route), ['/import']);
    bank.routes.length = 0;
  }
  bank.reads.set('plaid-items', { isSuccess: true, isFetchedAfterMount: true, data: [], refetch });
  const importButton = bank.find(props, 'Button', 'Import statements');
  assert.equal(importButton.disabled, false);
  importButton.onPress();
  assert.equal(bank.routes[0][0], '/import');
  bank.queryClient.clear();
});

test('the refresh action explains balance freshness when a bank can sync', (t) => {
  const bank = bankAction('BankSettings', 'BankSettings');
  t.after(() => bank.queryClient.clear());
  const props = { topic: 'connections', phoneDrafts: {} };
  const note = 'Syncs transactions and checks the latest balances available from Plaid. Check your bank for current amounts.';
  const items = { isSuccess: true, isFetchedAfterMount: true, data: [item], refetch: async () => ({ isSuccess: true, data: [item] }) };
  bank.reads.set('profile', { isSuccess: true, data: { id: 'reader', household_id: 'household' } });
  bank.reads.set('plaid-disconnect-progress', { isSuccess: true, isFetchedAfterMount: true, data: [] });
  bank.reads.set('plaid-items', items);
  const noteId = bank.find(props, 'Text', note).nativeID;
  assert.ok(noteId);
  assert.equal(bank.find(props, 'Button', 'Refresh banks').describedBy, noteId);
  bank.reads.set('plaid-items', { ...items, data: [] });
  assert.equal(bank.find(props, 'Button', 'Refresh banks'), undefined);
  assert.equal(bank.find(props, 'Text', note), undefined);

  for (const platform of ['ios', 'android']) {
    const native = bankAction('BankSettings', 'BankSettings', platform);
    t.after(() => native.queryClient.clear());
    native.reads.set('profile', { isSuccess: true, data: { id: 'reader', household_id: 'household' } });
    native.reads.set('plaid-disconnect-progress', { isSuccess: true, isFetchedAfterMount: true, data: [] });
    native.reads.set('plaid-items', items);
    assert.equal(native.find(props, 'Button', 'Refresh banks').accessibilityHint, note);
  }
});

test('a saving exchange also blocks statement import from Settings and stale presses', () => {
  const bank = bankAction('BankSettings', 'BankSettings');
  bank.reads.set('profile', { isSuccess: true, data: { id: 'reader', household_id: 'household' } });
  const read = { isSuccess: true, isFetchedAfterMount: true, data: [], refetch() {} };
  bank.reads.set('plaid-items', read);
  const action = (topic) => bank.find({ topic, phoneDrafts: {} }, 'Button', 'Import statements');
  const previous = action('connections');
  assert.equal(previous.disabled, false);
  for (const phase of ['exchanging', 'recovering']) {
    bank.setExchangeReview({ phase });
    previous.onPress();
    for (const topic of ['connections', 'connect', null]) {
      const blocked = action(topic);
      assert.equal(blocked.disabled, true);
      blocked.onPress();
    }
  }
  assert.deepEqual(bank.routes, []);
  bank.setExchangeReview({ phase: 'unconfirmed' });
  bank.reads.set('plaid-items', { ...read, isFetching: true });
  assert.equal(action('connect').disabled, true);
  bank.reads.set('plaid-items', read);
  const reviewed = action('connections');
  assert.equal(reviewed.disabled, false);
  bank.changeSession();
  reviewed.onPress();
  assert.deepEqual(bank.routes, []);
  bank.queryClient.clear();
});

test('Bank Settings keeps saved SimpleFIN management available while new setup is paused', () => {
  for (const platform of ['ios', 'android', 'web']) {
    const bank = bankAction('BankSettings', 'BankSettings', platform);
    bank.reads.set('profile', { isSuccess: true, data: { id: 'reader', household_id: 'household' } });
    bank.reads.set('plaid-items', { isSuccess: true, isFetchedAfterMount: true, data: [], refetch() {} });
    const props = { topic: 'connect', phoneDrafts: {} };
    const label = simplefinAccessLabel;
    const guidance = /New SimpleFIN setup is paused.*review or forget saved access/;
    assert.equal(bank.find(props, 'Button', 'Import statements').disabled, false);
    const button = bank.find(props, 'Button', label);
    assert.match(button.accessibilityHint, guidance);
    assert.equal(button.disabled, false);
    button.onPress();
    assert.deepEqual(bank.routes.map(([href]) => href), [simplefinImportHref]);
    bank.setExchangeReview({ phase: 'unconfirmed' });
    assert.equal(bank.find(props, 'Button', label), undefined);
    const management = bank.find(props, 'SimplefinConnection');
    assert.equal(management.managementOnly, true);
    assert.equal(management.disabled, false);
    assert.equal(management.isAccessCurrent(), true);
    assert.equal(management.onChoose(), false);
    assert.deepEqual(management.destinations, { state: 'ready', currencies: [] });
    bank.setFocused(false);
    assert.equal(management.isAccessCurrent(), false);
    bank.setFocused(true);
    button.onPress();
    assert.deepEqual(bank.routes.map(([href]) => href), [simplefinImportHref]);
    for (const phase of ['exchanging', 'recovering']) {
      bank.setExchangeReview({ phase });
      const blocked = bank.find(props, 'SimplefinConnection');
      assert.equal(blocked.disabled, true);
      assert.equal(blocked.isAccessCurrent(), false);
    }
    bank.changeSession();
    assert.equal(management.isAccessCurrent(), false);
    bank.queryClient.clear();
  }
});

test('Bank Settings puts free imports beside the optional coverage draft when support is configured', () => {
  for (const platform of ['ios', 'android', 'web']) {
    const email = 'support@example.test';
    const bank = bankAction('BankSettings', 'BankSettings', platform, { publisherName: 'Fixture Publisher', email });
    bank.reads.set('profile', { isSuccess: true, data: { id: 'reader', household_id: 'household' } });
    bank.reads.set('plaid-items', { isSuccess: true, isFetchedAfterMount: true, data: [], refetch() {} });
    const props = { topic: 'connect', phoneDrafts: {} };
    assert.equal(bank.find(props, 'Button', 'Import statements').variant, 'secondary');
    assert.ok(bank.find(props, 'Text', publicProviderNotice));
    assert.equal(bank.find(props, 'Button', 'Prepare bank coverage email').variant, 'ghost');
    assert.equal(bank.find(props, 'Text', email).selectable, true);
    assert.deepEqual(bank.routes, []);
    bank.queryClient.clear();
  }
});

test('an unconfirmed exchange needs a fresh in-scope read and explicit acknowledgment', async () => {
  const bank = bankAction('BankSettings', 'BankSettings');
  const props = { topic: 'connect', phoneDrafts: {} };
  const action = (label) => bank.find(props, 'Button', label);
  const review = { phase: 'unconfirmed' };
  const ownItem = { ...item, household_id: 'household' };
  let refreshedItems = [{ ...item, household_id: 'someone-else' }];
  const refetch = async () => ({ isSuccess: true, data: refreshedItems });
  bank.setExchangeReview(review);
  bank.reads.set('profile', { isSuccess: true, data: { id: 'reader', household_id: 'household' } });
  bank.reads.set('plaid-items', { isSuccess: true, isFetchedAfterMount: true, data: [ownItem], refetch });
  assert.equal(action('Import statements').disabled, false);
  assert.equal(action('I’ve reviewed the connections'), undefined);
  bank.setStatusReply(async () => { throw new Error('synthetic status failure'); });
  action('Check bank connections').onPress();
  await flush();
  assert.equal(action('I’ve reviewed the connections'), undefined);
  assert.equal(bank.exchangeReview(), review);
  bank.setStatusReply(async () => 'legacy');
  action('Check bank connections').onPress();
  await flush();
  assert.equal(action('I’ve reviewed the connections'), undefined);
  assert.equal(bank.exchangeReview(), review);
  bank.setStatusReply(async () => 'none');
  action('Check bank connections').onPress();
  await flush();
  assert.equal(action('I’ve reviewed the connections'), undefined);

  refreshedItems = [ownItem];
  action('Check bank connections').onPress();
  await flush();
  const oldAcknowledge = action('I’ve reviewed the connections').onPress;
  bank.changeSession();
  const nextReview = { phase: 'saved' };
  bank.setExchangeReview(nextReview);
  oldAcknowledge();
  assert.equal(bank.exchangeReview(), nextReview);
  assert.equal(action('I’ve reviewed the connections'), undefined);
  action('Check bank connections').onPress();
  await flush();
  action('I’ve reviewed the connections').onPress();
  assert.equal(bank.exchangeReview(), null);
  assert.equal(action('Import statements').disabled, false);
  bank.queryClient.clear();
});

test('Bank connections offers the exact pending confirmation and retires its action when the reader leaves', async () => {
  const bank = bankAction('BankSettings', 'BankSettings');
  const props = { topic: 'connections', phoneDrafts: {} };
  const action = label => bank.find(props, 'Button', label);
  const review = { phase: 'awaiting-confirmation' };
  bank.reads.set('profile', { isSuccess: true, data: { id: 'reader', household_id: 'household' } });
  bank.reads.set('plaid-items', { isSuccess: true, isFetchedAfterMount: true, data: [], refetch: async () => ({ isSuccess: true, data: [] }) });
  bank.setExchangeReview(review);
  bank.setRetryConfirmation(async (current, maySend) => {
    assert.equal(current, review);
    assert.equal(maySend(), true);
    bank.requests.push('retry pending confirmation');
    bank.setFocused(false);
    bank.find(props, 'Button', 'Retry this bank connection');
    assert.equal(maySend(), false);
    return null;
  });
  assert.ok(bank.find(props, 'Text', /retry here to check or finish the same setup/));
  assert.equal(action('Retry this bank connection').disabled, false);
  assert.equal(action('Continue to connect a different bank'), undefined);
  const press = action('Retry this bank connection').onPress;
  press();
  await flush();
  press();
  await flush();
  assert.deepEqual(bank.requests, ['retry pending confirmation']);
  bank.setExchangeReview({ phase: 'pending' });
  assert.equal(action('Retry this bank connection'), undefined);
  assert.ok(bank.find(props, 'Text', /An unfinished setup may count toward a household connection limit/));
  bank.setExchangeReview(review);
  bank.pauseEnrollment();
  assert.ok(bank.find(props, 'Text', /New live bank connections are paused.*contact support/));
  assert.equal(action('Retry this bank connection'), undefined);
  bank.queryClient.clear();
});

test('a lost Link issuance still needs explicit review when the authorization read finds none', async () => {
  const bank = bankAction('BankSettings', 'BankSettings');
  const props = { topic: 'connections', phoneDrafts: {} };
  const action = (label) => bank.find(props, 'Button', label);
  bank.reads.set('profile', { isSuccess: true, data: { id: 'reader', household_id: 'household' } });
  bank.reads.set('plaid-items', { isSuccess: true, isFetchedAfterMount: true, data: [],
    refetch: async () => ({ isSuccess: true, data: [] }) });
  const review = { phase: 'link-issuance-review' };
  bank.setExchangeReview(review);
  const check = async () => ({ availability: 'available', periodEndsAt: null });
  bank.setCheckAvailability(check);
  const availability = bank.find(props, 'BankAvailability');
  assert.equal(availability.check, check);
  assert.equal(availability.scope, review);
  assert.equal(availability.automatic, undefined);
  assert.ok(bank.find(props, 'Text', /earlier Link attempt may have used a household connection slot/));
  assert.equal(action('I’ve reviewed the connections'), undefined);
  assert.equal(action('Retry this bank connection'), undefined);
  action('Check bank connections').onPress();
  await flush();
  assert.equal(bank.exchangeReview(), review);
  assert.ok(bank.find(props, 'Text', /no unfinished authorization.*earlier attempt may still count/));
  action('I’ve reviewed the connections').onPress();
  assert.equal(bank.exchangeReview(), null);
  assert.equal(bank.find(props, 'BankAvailability'), undefined);
  bank.queryClient.clear();
});

test('Bank Settings discovers pending evidence and offers a different-bank setup when available', async () => {
  const bank = bankAction('BankSettings', 'BankSettings');
  const topics = [];
  const props = { topic: 'connections', phoneDrafts: {}, onTopic: (topic) => topics.push(topic) };
  const action = (label) => bank.find(props, 'Button', label);
  let checks = 0;
  bank.setStatusReply(async () => { checks++; return 'pending'; });
  bank.setCheckAvailability(async () => ({ availability: 'available', periodEndsAt: null }));
  bank.reads.set('profile', { isSuccess: true, data: { id: 'reader', household_id: 'household' } });
  bank.reads.set('plaid-items', { isSuccess: true, isFetchedAfterMount: true, data: [],
    refetch: async () => ({ isSuccess: true, data: [] }) });
  assert.equal(action('Import statements').disabled, false);
  assert.equal(checks, 0);
  action('Check bank connections').onPress();
  await flush();
  assert.equal(checks, 1);
  assert.equal(bank.exchangeReview().phase, 'pending');
  assert.deepEqual(bank.find(props, 'SavedBankAuthorization').check.snapshot, '[]');
  assert.equal(bank.find(props, 'SavedBankAuthorization').ready, true);
  action('Continue to connect a different bank').onPress();
  assert.equal(bank.exchangeReview().differentBank, 'pending');
  assert.deepEqual(topics, ['connect']);
  bank.queryClient.clear();
});

test('pending bank status stays visible when new setup is unavailable or unverified', async () => {
  for (const availability of ['unavailable', 'unknown', 'failed']) {
    const bank = bankAction('BankSettings', 'BankSettings');
    const props = { topic: 'connections', phoneDrafts: {} };
    const action = (label) => bank.find(props, 'Button', label);
    bank.setStatusReply(async () => 'pending');
    bank.setCheckAvailability(async () => {
      if (availability === 'failed') throw new Error('Availability check failed.');
      return { availability, periodEndsAt: null };
    });
    bank.reads.set('profile', { isSuccess: true, data: { id: 'reader', household_id: 'household' } });
    bank.reads.set('plaid-items', { isSuccess: true, isFetchedAfterMount: true, data: [],
      refetch: async () => ({ isSuccess: true, data: [] }) });

    action('Check bank connections').onPress();
    await flush();
    assert.equal(bank.exchangeReview().phase, 'pending');
    assert.equal(bank.find(props, 'SavedBankAuthorization').check, null);
    assert.equal(action('Continue to connect a different bank'), undefined);
    assert.equal(action('Check bank connections').disabled, false);
    assert.equal(action('Import statements').disabled, false);
    assert.equal(bank.unavailableReview()?.review, availability === 'unavailable' ? bank.exchangeReview() : undefined);
    if (availability === 'unavailable') {
      assert.ok(bank.find(props, 'Text', /New live bank connections are paused.*before adding or importing the same account/));
    }
    bank.queryClient.clear();
  }
});

test('a late unavailable reply cannot authorize the replacement bank review or login', async () => {
  for (const replace of [(bank) => bank.setExchangeReview({ phase: 'pending' }), (bank) => bank.changeSession()]) {
    const bank = bankAction('BankSettings', 'BankSettings');
    const props = { topic: 'connections', phoneDrafts: {} };
    const action = (label) => bank.find(props, 'Button', label);
    bank.reads.set('profile', { isSuccess: true, data: { id: 'reader', household_id: 'household' } });
    bank.reads.set('plaid-items', { isSuccess: true, isFetchedAfterMount: true, data: [],
      refetch: async () => ({ isSuccess: true, data: [] }) });
    bank.setStatusReply(async () => 'pending');
    bank.setCheckAvailability(async () => ({ availability: 'unavailable', periodEndsAt: null }));
    action('Check bank connections').onPress();
    await flush();
    assert.equal(bank.unavailableReview()?.review, bank.exchangeReview());

    const waiting = Promise.withResolvers();
    bank.setCheckAvailability(() => waiting.promise);
    action('Check bank connections').onPress();
    assert.equal(bank.unavailableReview(), null);
    await flush();
    replace(bank);
    waiting.resolve({ availability: 'unavailable', periodEndsAt: null });
    await flush();
    assert.equal(bank.unavailableReview(), null);
    bank.queryClient.clear();
  }
});

test('Bank Settings keeps independent imports available while a paused Link remains reviewable', async () => {
  const bank = bankAction('BankSettings', 'BankSettings');
  const props = { topic: 'connections', phoneDrafts: {} };
  const action = (label) => bank.find(props, 'Button', label);
  bank.reads.set('profile', { isSuccess: true, data: { id: 'reader', household_id: 'household' } });
  bank.reads.set('plaid-items', { isSuccess: true, isFetchedAfterMount: true, data: [],
    refetch: async () => ({ isSuccess: true, data: [] }) });
  const staleImport = action('Import statements');
  const review = { phase: 'unconfirmed' };
  bank.setExchangeReview(review);
  bank.setCheckAvailability(async () => ({ availability: 'available', periodEndsAt: null }));
  bank.pauseEnrollment();
  staleImport.onPress();
  assert.deepEqual(bank.routes, []);
  assert.equal(action('Import statements').disabled, false);
  assert.ok(bank.find(props, 'Text', 'Manual tracking and statement imports are free.'));
  assert.ok(bank.find(props, 'Text', /Review the unfinished connection before importing a statement for the same account/));
  action('Import statements').onPress();
  assert.deepEqual(bank.routes.pop().slice(0, 1), ['/import']);
  assert.equal(bank.exchangeReview(), review);
  assert.ok(bank.find(props, 'Text', /New live bank connections are paused.*may still count toward a household connection limit/));
  const availability = bank.find(props, 'BankAvailability');
  assert.equal(availability.scope, review);
  assert.equal(availability.reviewRequired, true);
  assert.equal(availability.enrollment.isEnrollmentPaused(), true);
  bank.setStatusReply(async () => 'pending');
  action('Check bank connections').onPress();
  await flush();
  assert.equal(bank.find(props, 'SavedBankAuthorization').check, null);
  assert.equal(action('Continue to connect a different bank'), undefined);
  assert.equal(action('Import statements').disabled, false);
  bank.setStatusReply(async () => 'none');
  action('Check bank connections').onPress();
  await flush();
  assert.equal(action('Import statements').disabled, false);
  action('I’ve reviewed the connections').onPress();
  const importer = action('Import statements');
  assert.equal(importer.disabled, false);
  importer.onPress();
  assert.deepEqual(bank.routes.map(([route]) => route), ['/import']);
  bank.queryClient.clear();
});

test('the owner of an unsupported bank can open import without sending a destination to it', () => {
  const bank = bankAction('BankSettings', 'Bank');
  const unsupported = { ...item, status: 'error', error_code: 'ITEM_NOT_SUPPORTED' };
  const fallback = () => 'connections heading';
  const props = { item: unsupported, verifiedStatus: true, onImport: (opener) => bank.routes.push(['/import', opener, fallback]) };
  const opener = {};
  const button = bank.find(props, 'Button', 'Import statements');
  assert.equal(button.disabled, false);
  button.onPress({ currentTarget: opener });
  assert.deepEqual(bank.routes, [['/import', opener, fallback]]);
  const blocked = bank.find({ ...props, onImport: undefined }, 'Button', 'Import statements');
  assert.equal(blocked.disabled, true);
  blocked.onPress({ currentTarget: opener });
  assert.equal(bank.routes.length, 1);
  assert.equal(bank.find(props, 'LinkAccountButton', 'Reconnect'), undefined);
  assert.ok(bank.find(props, 'Button', 'Disconnect'));

  assert.equal(bank.find({ ...props, verifiedStatus: false }, 'Button', 'Import statements').disabled, true);
  assert.equal(bank.find({ ...props, refreshing: true }, 'Button', 'Import statements').disabled, true);
  assert.equal(bank.find({ ...props, pendingMode: 'keep' }, 'Button', 'Import statements'), undefined);
  assert.ok(bank.find({ ...props, pendingMode: 'keep' }, 'Button', 'Finish disconnection'));
  assert.equal(bank.find({ ...props, item: { ...unsupported, owner_user_id: 'another-member' } },
    'Button', 'Import statements'), undefined);

  const signIn = { item: { ...item, plaid_environment: 'sandbox', status: 'login_required', error_code: 'ITEM_LOGIN_REQUIRED' }, verifiedStatus: true };
  assert.ok(bank.find(signIn, 'LinkAccountButton', 'Reconnect'));
  assert.equal(bank.find(signIn, 'LinkAccountButton', 'Reconnect').onImportStatement, undefined);
  assert.equal(bank.find(signIn, 'Button', 'Import statements'), undefined);
  const unsupportedInstitution = { ...props, item: { ...unsupported, error_code: 'INSTITUTION_NO_LONGER_SUPPORTED' } };
  assert.equal(bank.find(unsupportedInstitution, 'Button', 'Import statements').disabled, false);
  assert.equal(bank.find(unsupportedInstitution, 'LinkAccountButton', 'Reconnect'), undefined);

  const balanceOnly = { ...props, item: { ...unsupported, error_code: 'BALANCE_REFRESH_UNSUPPORTED' } };
  const detail = bank.find(balanceOnly, 'ConnectionDetail').health;
  assert.equal(detail.label, 'Balance refresh unavailable');
  assert.match(detail.detail, /Transactions may still update\. Check your bank for current balances/);
  assert.equal(bank.find(balanceOnly, 'Button', 'Import statements'), undefined);
  assert.equal(bank.find(balanceOnly, 'LinkAccountButton', 'Reconnect'), undefined);

  const setup = { ...props, item: { ...unsupported, plaid_environment: 'sandbox', error_code: 'INITIAL_SETUP_PENDING' } };
  assert.equal(bank.find(setup, 'ConnectionDetail').health.label, 'Account setup pending');
  assert.match(bank.find(setup, 'ConnectionDetail').health.detail, /Refresh banks/);
  assert.equal(bank.find(setup, 'LinkAccountButton', 'Reconnect'), undefined);
  assert.equal(bank.find({ ...setup, item: { ...setup.item, owner_user_id: 'another-member', error_code: null } },
    'ConnectionDetail').health.label, 'Needs attention');
  bank.queryClient.clear();
});

test('a verified reconnect in Bank Settings passes the opener to the unselected import action', () => {
  const bank = bankAction('BankSettings', 'Bank');
  const signIn = { item: { ...item, plaid_environment: 'sandbox', status: 'login_required', error_code: 'ITEM_LOGIN_REQUIRED' }, verifiedStatus: true,
    onImport: (opener) => bank.routes.push(['/import', opener]) };
  const reconnect = (props) => bank.find(props, 'LinkAccountButton', 'Reconnect');
  const opener = {};
  const choose = reconnect(signIn).onImportStatement;
  choose(opener);
  assert.deepEqual(bank.routes, [['/import', opener]]);
  for (const blocked of [{ verifiedStatus: false }, { refreshing: true }, { busy: true }, { onImport: undefined }]) {
    assert.equal(reconnect({ ...signIn, ...blocked })?.onImportStatement, undefined);
  }
  assert.equal(reconnect({ ...signIn, item: { ...signIn.item, owner_user_id: 'another-member' } }), undefined);
  bank.changeSession();
  reconnect(signIn);
  choose(opener);
  assert.equal(bank.routes.length, 1);
  bank.queryClient.clear();
});

test('Bank settings holds live or unverified repair while keeping owner withdrawal and file import available', () => {
  const bank = bankAction('BankSettings', 'Bank');
  for (const plaid_environment of ['production', undefined]) {
    const props = {
      item: { ...item, plaid_environment, status: 'login_required', error_code: 'ITEM_LOGIN_REQUIRED' },
      verifiedStatus: true, onImport: (opener) => bank.routes.push(['/import', opener]),
    };
    assert.match(bank.find(props, 'ConnectionDetail').health.detail, /Reconnecting live banks is paused/);
    assert.equal(bank.find(props, 'LinkAccountButton', 'Reconnect'), undefined);
    assert.ok(bank.find(props, 'Button', 'Disconnect'));
    const opener = {};
    bank.find(props, 'Button', 'Import statements').onPress({ currentTarget: opener });
    assert.deepEqual(bank.routes.at(-1), ['/import', opener]);
  }
  bank.queryClient.clear();
});

test('refreshing a reviewed bank leaves local exit available while preventing a competing review action', async () => {
  const bank = bankAction('PlaidActivityReviews', 'ReviewCard');
  const props = { review: { ...review, state: 'approved', item_id: item.id }, changed: () => {} };
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  bank.setReply(() => { started.resolve(); return reply.promise; });
  bank.find(props, 'Button', 'Refresh this bank').onPress();
  await started.promise;
  assert.deepEqual(bank.requests, [[item.id, { transactionsOnly: true }]]);
  assert.equal(bank.queryClient.isMutating({ mutationKey: ['settings'] }), 1);
  assert.equal(bank.queryClient.isMutating(mutations.sessionExitBlockingMutations), 0);
  assert.equal(bank.find({ ...props, refreshing: true }, 'Button', 'Withdraw approval').disabled, true);
  reply.resolve({ activityReviewsRequired: false });
  assert.equal(await bank.operation() instanceof Error, false);
  bank.queryClient.clear();
});

test('refreshing a review without a bank connection leaves its approval in place', async () => {
  const bank = bankAction('PlaidActivityReviews', 'ReviewCard');
  const props = { review: { ...review, state: 'approved', item_id: null }, changed: () => {} };
  bank.find(props, 'Button', 'Refresh this bank').onPress();
  assert.match((await bank.operation()).message, /bank connection is unavailable/i);
  assert.deepEqual(bank.requests, []);
  bank.queryClient.clear();
});

for (const [title, start] of [
  ['disconnecting a bank', () => {
    const bank = bankAction('BankSettings', 'Bank');
    const props = { item, verifiedStatus: true, onPhoneDraft: () => {}, onDisconnected: () => {} };
    bank.find(props, 'Button', 'Disconnect').onPress();
    return { ...bank, confirm: () => bank.find(props, 'DisconnectBank').onConfirm('keep'), expected: [[item.id, 'keep']] };
  }],
  ['approving a bank correction', () => {
    const bank = bankAction('PlaidActivityReviews', 'ReviewCard');
    return { ...bank, confirm: () => bank.find({ review, changed: () => {} }, 'Button', 'Approve bank removal').onPress(),
      expected: [[review.id, true]] };
  }],
]) {
  test(`going offline before ${title} leaves sign-out available and needs a new confirmation`, async () => {
    const { queryClient, requests, confirm, operation, setReply, expected } = start();
    const wasOnline = onlineManager.isOnline();
    try {
      onlineManager.setOnline(false);
      confirm();
      const result = await Promise.race([operation(), new Promise((resolve) => setImmediate(resolve))]);
      assert.equal(queryClient.isMutating(mutations.sessionExitBlockingMutations), 0, 'offline bank work must not block sign-out');
      assert.match(result?.message ?? '', /connect to the internet/i, 'the offline action must settle with connection guidance');

      onlineManager.setOnline(true);
      await queryClient.resumePausedMutations();
      assert.deepEqual(requests, [], 'reconnecting must not replay the offline confirmation');
      const started = Promise.withResolvers();
      const reply = Promise.withResolvers();
      setReply(() => { started.resolve(); return reply.promise; });
      confirm();
      await started.promise;
      assert.equal(queryClient.isMutating(mutations.sessionExitBlockingMutations), 1);
      const readback = Promise.withResolvers();
      let invalidated = false;
      queryClient.invalidateQueries = () => { invalidated = true; return readback.promise; };
      reply.resolve(disconnected);
      const settled = await Promise.race([operation().then(() => true), new Promise((resolve) => setImmediate(() => resolve(false)))]);
      readback.resolve();
      assert.equal(settled, true, 'bank cache readback must not hold the session open');
      assert.equal(invalidated, true);
      assert.equal(await operation() instanceof Error, false);
      assert.equal(queryClient.isMutating(mutations.sessionExitBlockingMutations), 0);
      assert.deepEqual(requests, expected);
    } finally {
      onlineManager.setOnline(wasOnline);
      queryClient.clear();
    }
  });
}

test('a bank disconnect timeout releases local exit and requires a verified read before another send', async (t) => {
  const bank = bankAction('BankSettings', 'Bank');
  const notices = [];
  const started = Promise.withResolvers();
  const late = Promise.withResolvers();
  const status = Promise.withResolvers();
  const props = { item, verifiedStatus: true, onPhoneDraft: () => {}, onDisconnected: (message) => notices.push(message),
    refreshStatus: () => status.promise };
  bank.setReply(() => { started.resolve(); return late.promise; });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  bank.find(props, 'Button', 'Disconnect').onPress();
  const confirmation = bank.find(props, 'DisconnectBank');
  confirmation.onConfirm('keep');
  await started.promise;
  assert.equal(bank.queryClient.isMutating(mutations.sessionExitBlockingMutations), 1);
  t.mock.timers.tick(35_000);
  assert.match((await bank.operation()).message, /could not confirm/i);
  assert.equal(bank.signals[0].aborted, true);
  assert.equal(bank.queryClient.isMutating(mutations.sessionExitBlockingMutations), 0);
  assert.equal(bank.find(props, 'DisconnectBank'), undefined);
  late.resolve(disconnected);
  await new Promise((resolve) => setImmediate(resolve));
  confirmation.onConfirm('remove');
  assert.deepEqual(notices, []);
  assert.deepEqual(bank.requests, [[item.id, 'keep']]);

  bank.find(props, 'Button', 'Check disconnection').onPress();
  assert.equal(bank.find(props, 'Button', 'Check disconnection').loading, true);
  status.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(bank.find(props, 'Button', 'Check disconnection'), undefined);
  assert.deepEqual(bank.requests, [[item.id, 'keep']]);
  assert.ok(bank.find({ ...props, pendingMode: 'keep' }, 'Button', 'Finish disconnection'));
  bank.queryClient.clear();
});

test('a disconnect transport abort shows uncertainty and never announces success', async () => {
  const bank = bankAction('BankSettings', 'Bank');
  const props = { item, verifiedStatus: true, onPhoneDraft: () => {}, onDisconnected: () => assert.fail('Unconfirmed disconnection') };
  bank.setReply(() => Promise.reject(new DOMException('Transport canceled', 'AbortError')));
  bank.find(props, 'Button', 'Disconnect').onPress();
  bank.find(props, 'DisconnectBank').onConfirm('keep');
  assert.equal((await bank.operation()).name, 'AbortError');
  assert.ok(bank.find(props, 'Button', 'Check disconnection'));
  assert.equal(bank.queryClient.isMutating(mutations.sessionExitBlockingMutations), 0);
  bank.queryClient.clear();
});

test('a confirmed disconnect that returns after the account changes cannot update the replacement UI', async () => {
  const bank = bankAction('BankSettings', 'Bank');
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const props = { item, verifiedStatus: true, onPhoneDraft: () => assert.fail('Stale draft clear'),
    onDisconnected: () => assert.fail('Stale success notice') };
  bank.setReply(() => { started.resolve(); return reply.promise; });
  bank.find(props, 'Button', 'Disconnect').onPress();
  bank.find(props, 'DisconnectBank').onConfirm('keep');
  await started.promise;
  bank.changeSession();
  bank.find(props, 'DisconnectBank');
  reply.resolve(disconnected);
  assert.deepEqual(await bank.operation(), disconnected);
  assert.equal(bank.queryClient.isMutating(mutations.sessionExitBlockingMutations), 0);
  bank.queryClient.clear();
});

test('a pending approval readback cannot keep sign-out blocked after the review write deadline', async (t) => {
  const bank = bankAction('PlaidActivityReviews', 'ReviewCard');
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  const props = { review, changed: () => assert.fail('Stale bank approval') };
  bank.setReply(() => { started.resolve(); return reply.promise; });
  t.mock.timers.enable({ apis: ['setTimeout'] });
  bank.find(props, 'Button', 'Approve bank removal').onPress();
  await started.promise;
  assert.equal(bank.queryClient.isMutating(mutations.sessionExitBlockingMutations), 1);
  t.mock.timers.tick(15_000);
  assert.match((await bank.operation()).message, /could not confirm the bank review change/i);
  assert.equal(bank.signals[0].aborted, true);
  assert.equal(bank.queryClient.isMutating(mutations.sessionExitBlockingMutations), 0);
  reply.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  bank.queryClient.clear();
});

test('unnamed bank details identify only the accounts verified for that specific connection', async () => {
  const bank = bankAction('BankSettings', 'LinkedBankAccounts');
  const firstItem = { ...item, institution_name: null };
  const secondItem = { ...firstItem, id: 'item-two' };
  const first = { id: 'checking', plaid_item_id: firstItem.id, owner_user_id: item.owner_user_id,
    household_id: item.household_id, name: 'Checking', type: 'depository', mask: 'masked-1111' };
  const second = { ...first, id: 'card', plaid_item_id: secondItem.id, name: 'Rewards', type: 'credit', mask: '2222' };
  bank.setAccountReply(async () => [
    first, second,
    { ...first, id: 'family', owner_user_id: 'other', name: 'Other reader' },
    { ...first, id: 'other-home', household_id: 'other', name: 'Other household' },
    { ...first, id: 'closed', deleted_at: '2026-12-24', name: 'Deleted' },
    { ...first, id: 'merged', merged_into_account_id: second.id, name: 'Merged' },
    { ...first, id: 'manual', is_manual: true, name: 'Manual' },
  ]);
  for (const [connection, account, label] of [
    [firstItem, first, 'Open Checking, Cash account ending in 1111'],
    [secondItem, second, 'Open Rewards, Credit card ending in 2222'],
  ]) {
    const props = { item: connection };
    bank.reads.delete('accounts');
    assert.equal(bank.find(props, 'Pressable'), undefined);
    const options = bank.queries.get('accounts');
    const snapshot = await bank.queryClient.fetchQuery(options);
    assert.deepEqual(snapshot.rows.map(({ id }) => id), [account.id]);

    bank.reads.set('accounts', { isSuccess: true, data: snapshot });
    assert.equal(bank.find(props, 'Pressable'), undefined);
    bank.reads.set('accounts', { isSuccess: true, isFetchedAfterMount: true, data: snapshot });
    const button = bank.find(props, 'Pressable', label);
    assert.equal(button.accessibilityRole, 'button');
    button.onPress({ currentTarget: 'linked-account' });
    assert.deepEqual(bank.routes.pop().slice(0, 2), [{ pathname: '/account/[id]', params: { id: account.id } }, 'linked-account']);
  }
  bank.queryClient.clear();
});

test('stale account reads and lost access clear the names and prevent navigation', async () => {
  const bank = bankAction('BankSettings', 'LinkedBankAccounts');
  const props = { item: { ...item, institution_name: null } };
  const saved = { id: 'account', plaid_item_id: item.id, owner_user_id: item.owner_user_id,
    household_id: item.household_id, name: 'Checking', type: 'depository' };
  bank.setAccountReply(async () => [saved]);
  bank.find(props, 'Pressable');
  const options = bank.queries.get('accounts');
  const data = await bank.queryClient.fetchQuery(options);
  const verified = { isSuccess: true, isFetchedAfterMount: true, data };
  bank.reads.set('accounts', verified);
  const link = bank.find(props, 'Pressable', 'Open Checking, Cash account');

  for (const property of ['isFetching', 'isPaused', 'isPlaceholderData']) {
    bank.reads.set('accounts', { ...verified, [property]: true });
    assert.equal(bank.find(props, 'Pressable'), undefined);
  }
  await bank.queryClient.invalidateQueries({ queryKey: options.queryKey, refetchType: 'none' });
  link.onPress({ currentTarget: {} });
  assert.deepEqual(bank.routes, []);

  const pending = Promise.withResolvers();
  bank.setAccountReply(() => pending.promise);
  const oldRead = bank.queryClient.fetchQuery(options);
  bank.changeSession();
  pending.resolve([saved]);
  await assert.rejects(oldRead, /sign-in changed/);
  bank.reads.set('accounts', verified);
  assert.equal(bank.find(props, 'Pressable'), undefined);
  link.onPress({ currentTarget: {} });
  assert.deepEqual(bank.routes, []);

  bank.setAccountReply(async () => [{ ...saved, plaid_item_id: null }]);
  const current = await bank.queryClient.fetchQuery(bank.queries.get('accounts'));
  bank.reads.set('accounts', { ...verified, data: current });
  assert.equal(bank.find(props, 'Pressable'), undefined);
  assert.ok(bank.find(props, 'Text', 'No linked accounts to show.'));
  bank.queryClient.clear();
});
