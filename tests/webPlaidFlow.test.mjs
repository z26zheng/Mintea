import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { setImmediate as flush } from 'node:timers/promises';
import test from 'node:test';
import { MutationObserver, QueryClient, QueryObserver } from '@tanstack/react-query';
import ts from 'typescript';

import { localSessionId } from '../apps/mintea/lib/authSession.ts';
import { bankConnectionsHref, simplefinAccessLabel, simplefinImportHref } from '../apps/mintea/lib/bankConnectionNavigation.ts';
import * as callback from '../apps/mintea/lib/plaidWebCallback.ts';
import { getPublicSupportContact } from '../apps/mintea/lib/publicResources.ts';
import * as deadlines from '../apps/mintea/lib/requestDeadline.ts';
import { allowsSimplefinActivity } from '../apps/mintea/lib/simplefin.ts';
import { createWebPlaidLauncher } from '../apps/mintea/lib/webPlaidLink.ts';
import { plaidConnectionRefreshFeedback } from '../packages/core/src/domain/plaidSync.ts';
import { EdgeFunctionResponseError, EdgeFunctionTransportError } from '../packages/core/src/db/client.ts';

const require = createRequire(import.meta.url);
const loading = registerHooks({
  resolve(name, context, next) {
    if (context.parentURL?.endsWith('/plaidWebReturn.ts') && ['./webAuthStorage', './plaidWebCallback'].includes(name)) {
      name += '.ts';
    }
    return next(name, context);
  },
});
const { createPlaidWebReturn } = await import('../apps/mintea/lib/plaidWebReturn.ts').finally(() => loading.deregister());

const origin = 'https://bank.example.com';
const accepted = origin + '/link/oauth';
const receivedRedirectUri = accepted + '?oauth_state_id=synthetic-state';

function compile(file) {
  const input = readFileSync(new URL('../apps/mintea/' + file, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(input, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.ReactJSX },
  });
  const load = new Function('require', 'exports', 'process', 'window', outputText);
  return (modules, browser, env) => {
    const exports = {};
    load((name) => modules[name] ?? require(name), exports, { env }, browser);
    return exports;
  };
}
const connectModule = compile('lib/usePlaidConnect.ts');
const flowModule = compile('lib/useWebPlaidFlow.ts');
const returnModule = compile('components/PlaidBankReturn.web.tsx');
const failureModule = compile('components/PlaidLinkFailure.tsx');

function returnFixture({ support = {}, openMail = async () => {}, platform = 'web' } = {}) {
  const routes = [];
  const received = [];
  const checks = [];
  const hooks = [];
  const effects = [];
  let hookIndex = 0;
  let clearIntent = 0;
  const flow = {
    householdId: 'private-household', loadingHousehold: true, phase: 'idle', activeHere: false, attemptRevision: 0,
    getStartRevision: () => flow.attemptRevision,
    start: (options) => { received.push(options.receivedRedirectUri); beginAttempt(); },
    cancel: () => { flow.phase = 'idle'; flow.activeHere = false; },
  };
  function beginAttempt() {
    flow.attemptRevision++;
    flow.phase = 'preparing';
    flow.activeHere = true;
  }
  function createScope() {
    let revision = 0;
    let review = null;
    const current = {
      isCurrentSession: () => scope === current,
      checkStatus: () => {
        const pending = Promise.withResolvers();
        checks.push(pending);
        return pending.promise;
      },
      store: {
        read: () => review,
        subscribe: () => () => {},
        getRevision: () => revision,
        observe(expected, status) {
          assert.equal(expected, review);
          review = { phase: status === 'pending' ? 'pending' : 'unconfirmed' };
          revision++;
          flow.reviewConnections = true;
          flow.error = 'Could not confirm whether this bank connection was saved.';
        },
      },
    };
    return current;
  }
  let scope = createScope();
  const node = (type, props) => ({ type, props });
  const modules = {
    react: {
      useEffect(callback, deps) {
        const index = hookIndex++;
        const previous = hooks[index];
        if (previous && deps.every((dependency, i) => Object.is(dependency, previous.deps[i]))) return;
        effects.push(() => {
          previous?.cleanup?.();
          hooks[index] = { deps, cleanup: callback() };
        });
      },
      useRef: (current) => {
        const index = hookIndex++;
        return hooks[index] ??= { current };
      },
      useState: (initial) => {
        const index = hookIndex++;
        if (!(index in hooks)) hooks[index] = initial;
        return [hooks[index], (next) => { hooks[index] = next; }];
      },
      useSyncExternalStore: (_subscribe, read) => { hookIndex++; return read(); },
    },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Linking: { openURL: openMail }, Platform: { OS: platform }, Text: 'Text', View: 'View' },
    'expo-constants': { default: {} },
    'expo-router': { useIsFocused: () => true, useRouter: () => ({ replace: (route) => routes.push(route) }) },
    '../lib/bankConnectionNavigation': { bankConnectionsHref, simplefinAccessLabel, simplefinImportHref,
      bankConnectionIntent: { clear: () => { clearIntent++; } } },
    '../lib/publicResources': { getPublicSupportContact: () => getPublicSupportContact(support) },
    '../lib/routeModal': { useRouteModal: () => (...args) => routes.push(args) },
    '../lib/simplefin': { allowsSimplefinActivity },
    '../lib/plaidWebReturn': { clearPlaidWebAttempt: () => assert.fail('Return cleanup belongs to the resumed flow') },
    '../lib/plaidWebStartup': { takeInitialPlaidWebReturn: () => receivedRedirectUri },
    '../lib/usePlaidConnect': { usePlaidExchangeReview: () => scope },
    '../lib/useWebPlaidFlow': { useWebPlaidFlow: () => flow },
    './ui': { Button: 'Button', Card: 'Card', Screen: 'Screen' },
  };
  const { BankCoverageRequest, PlaidLinkFailure, PlaidStatementHelp, SimplefinBankOption } = failureModule(modules, {}, {});
  const { PlaidBankReturn } = returnModule({ ...modules, './PlaidLinkFailure': { BankCoverageRequest, SimplefinBankOption } }, {}, {});
  function render(component = PlaidBankReturn) {
    hookIndex = 0;
    const actions = new Map();
    const copy = [];
    const selectable = [];
    function visit(entry) {
      if (Array.isArray(entry)) return entry.forEach(visit);
      if (typeof entry === 'string') copy.push(entry);
      if (entry?.type === SimplefinBankOption || entry?.type === BankCoverageRequest) return visit(entry.type(entry.props));
      if (entry?.type === 'Button') actions.set(entry.props.label, entry.props);
      if (entry?.type === 'Text' && entry.props.selectable) selectable.push(entry.props.children);
      if (entry?.props) visit(entry.props.children);
    }
    visit(component());
    effects.splice(0).forEach((effect) => effect());
    return { actions, copy: copy.join(' '), selectable };
  }
  function expire() {
    flow.loadingHousehold = false;
    render();
    flow.cancel();
    flow.error = 'This bank connection expired or was already used.';
    return render();
  }
  return { render, statementHelp: () => render(PlaidStatementHelp),
    linkFailure: (props) => render(() => PlaidLinkFailure({ message: 'Fictional institution unavailable.', preferImport: true, ...props })),
    flow, routes, checks, received, expire, beginAttempt, clearIntent: () => clearIntent,
    changeScope(householdId = flow.householdId) { scope = createScope(); flow.householdId = householdId; } };
}

const importLabel = 'Import statements';
const recordLabel = 'Record activity';
const reviewLabel = 'Review bank connections';
const coverageLabel = 'Prepare bank coverage email';

test('missing-bank help offers free import before an opt-in email draft with only a static template', () => {
  const email = 'support+coverage@example.test';
  const drafted = [];
  const { statementHelp } = returnFixture({ support: { publisherName: 'Fixture Publisher', email },
    openMail: async (url) => { drafted.push(url); } });
  assert.equal(statementHelp().actions.has(coverageLabel), false);
  statementHelp().actions.get('Can’t find your bank?').onPress();
  const { actions, copy, selectable } = statementHelp();
  assert.deepEqual([...actions.keys()], ['Can’t find your bank?', 'Import a statement', simplefinAccessLabel, coverageLabel]);
  assert.match(copy, /import it for free.*public name, country or market, and account type.*Leave out account numbers, statements, passwords and verification codes/);
  assert.deepEqual(selectable, [email]);
  assert.equal(actions.get(coverageLabel).variant, 'ghost');
  assert.deepEqual(drafted, []);

  actions.get(coverageLabel).onPress();
  assert.equal(drafted.length, 1);
  const draft = new URL(drafted[0]);
  assert.equal(draft.protocol, 'mailto:');
  assert.equal(decodeURIComponent(draft.pathname), email);
  assert.equal(draft.hash, '');
  assert.deepEqual([...draft.searchParams], [
    ['subject', 'Mintea bank coverage request'],
    ['body', 'Public institution name: \r\nCountry or market: \r\nAccount type: '],
  ]);
});

test('missing-bank help keeps free import and hides email when the support contact is missing or invalid', () => {
  for (const support of [{}, { publisherName: 'Fixture Publisher', email: 'support@example.test?bcc=other@example.test' },
    { publisherName: 'Fixture Publisher\n', email: 'support@example.test' }]) {
    const { statementHelp } = returnFixture({ support, openMail: async () => assert.fail('Unexpected email draft') });
    statementHelp().actions.get('Can’t find your bank?').onPress();
    const { actions, selectable } = statementHelp();
    assert.ok(actions.has('Import a statement'));
    assert.equal(actions.has(coverageLabel), false);
    assert.deepEqual(selectable, []);
  }
});

test('default native Plaid fallbacks offer SimpleFIN management after free statement import', () => {
  for (const platform of ['ios', 'android']) {
    const { statementHelp, linkFailure, routes } = returnFixture({ platform });
    const label = 'Manage SimpleFIN connection';
    const opener = {};
    statementHelp().actions.get('Can’t find your bank?').onPress();
    const help = statementHelp();
    assert.deepEqual([...help.actions.keys()], ['Can’t find your bank?', 'Import a statement', label]);
    assert.match(help.copy, /import it for free.*New SimpleFIN setup is paused.*review or forget saved access/);
    help.actions.get(label).onPress({ currentTarget: opener });

    const failure = linkFailure();
    assert.deepEqual([...failure.actions.keys()], ['Import statements', 'Record activity', label]);
    assert.match(failure.copy, /File imports are free.*New SimpleFIN setup is paused.*review or forget saved access/);
    failure.actions.get(label).onPress({ currentTarget: opener });
    assert.deepEqual(routes.map(([href, target]) => [href, target]), [[simplefinImportHref, opener], [simplefinImportHref, opener]]);
    assert.deepEqual([...linkFailure({ reviewConnections: true }).actions.keys()], ['Review bank connections']);
  }
});

test('missing-bank help retains the selectable support address when its email opener fails', async () => {
  const email = 'support@example.test';
  const { statementHelp } = returnFixture({ support: { publisherName: 'Fixture Publisher', email },
    openMail: async () => { throw new Error('No mail handler'); } });
  statementHelp().actions.get('Can’t find your bank?').onPress();
  statementHelp().actions.get(coverageLabel).onPress();
  await flush();
  const { copy, selectable } = statementHelp();
  assert.match(copy, /Couldn’t open your email app\. Copy the address/);
  assert.deepEqual(selectable, [email]);
});

test('an expired browser return offers statement and manual entry only after its scoped check is clear', async () => {
  const { flow, render, received, checks, routes, clearIntent, beginAttempt } = returnFixture();
  assert.equal(render().actions.has(importLabel), false);
  assert.deepEqual(received, []);
  flow.loadingHousehold = false;
  assert.equal(render().actions.has(importLabel), false);
  assert.deepEqual(received, [receivedRedirectUri]);
  assert.equal(render().actions.has(importLabel), false);
  flow.phase = 'open';
  assert.equal(render().actions.has(importLabel), false);
  render().actions.get('Cancel bank connection attempt').onPress();
  const checking = render();
  assert.equal(checking.actions.has(importLabel), false);
  assert.equal(checking.actions.has(recordLabel), false);
  assert.equal(checking.actions.get(reviewLabel).disabled, true);
  assert.equal(checks.length, 1);
  flow.error = 'This bank connection expired or was already used.';
  checks[0].resolve('none');
  await flush();
  const { actions, copy } = render();
  assert.match(copy, /connection expired.*Check for a saved connection first.*matching existing account/);
  assert.deepEqual([...actions.keys()], [reviewLabel, importLabel, recordLabel]);
  actions.get(importLabel).onPress();
  actions.get(recordLabel).onPress();
  actions.get(reviewLabel).onPress();
  assert.deepEqual(routes, ['/import', '/transaction/new', bankConnectionsHref]);
  assert.equal(clearIntent(), 1);

  beginAttempt();
  actions.get(recordLabel).onPress();
  assert.deepEqual(routes, ['/import', '/transaction/new', bankConnectionsHref]);

  flow.phase = 'finishing';
  assert.equal(render().actions.has(importLabel), false);
  assert.equal(render().actions.has(recordLabel), false);
  flow.phase = 'idle';
  flow.connectionSaved = true;
  const saved = render();
  assert.match(saved.copy, /Bank connection saved\. Review its accounts and sync status/);
  assert.deepEqual([...saved.actions.keys()], [reviewLabel]);
  assert.deepEqual(received, [receivedRedirectUri]);
  assert.equal(checks.length, 1);
});

test('a known unsupported bank return offers statement import and saved SimpleFIN management only after checking for a saved connection', async () => {
  for (const outcome of ['none', 'uncertain']) {
    const { expire, flow, checks, render, routes, beginAttempt } = returnFixture({
      support: { publisherName: 'Fixture Publisher', email: 'support@example.test' },
    });
    expire();
    flow.error = 'Plaid can’t sync this bank. You can import a statement from your bank.';
    flow.recommendStatementImport = true;
    assert.deepEqual([...render().actions.keys()], [reviewLabel]);
    checks[0].resolve(outcome);
    await flush();
    const { actions, copy } = render();
    if (outcome === 'none') {
      assert.deepEqual([...actions.keys()], [importLabel, 'Record activity', simplefinAccessLabel, reviewLabel, coverageLabel]);
      assert.equal(actions.get(importLabel).variant, 'primary');
      assert.match(copy, /File imports are free.*New SimpleFIN setup is paused.*review or forget saved access/);
      actions.get(importLabel).onPress();
      const recordAction = actions.get('Record activity');
      recordAction.onPress();
      const bridgeAction = actions.get(simplefinAccessLabel);
      bridgeAction.onPress();
      assert.deepEqual(routes, ['/import', '/transaction/new', simplefinImportHref]);
      beginAttempt();
      recordAction.onPress();
      bridgeAction.onPress();
      assert.deepEqual(routes, ['/import', '/transaction/new', simplefinImportHref]);
    } else {
      assert.deepEqual([...actions.keys()], [reviewLabel]);
      assert.equal(actions.get(reviewLabel).variant, 'primary');
    }
  }
});

test('a fresh expired return requires review for scoped pending, uncertain, legacy, or unavailable status', async () => {
  for (const outcome of ['pending', 'uncertain', 'legacy', new Error('private fixture details')]) {
    const { expire, checks, render, routes } = returnFixture();
    const checking = expire();
    assert.deepEqual([...checking.actions.keys()], [reviewLabel]);
    assert.equal(checking.actions.get(reviewLabel).disabled, true);
    if (outcome instanceof Error) checks[0].reject(outcome);
    else checks[0].resolve(outcome);
    await flush();
    const { actions, copy } = render();
    assert.match(copy, /Check for a saved connection before adding or importing the same account/);
    assert.doesNotMatch(copy, /private fixture details/);
    assert.deepEqual([...actions.keys()], [reviewLabel]);
    assert.equal(actions.get(reviewLabel).disabled, false);
    actions.get(reviewLabel).onPress();
    assert.deepEqual(routes, [bankConnectionsHref]);
    assert.equal(checks.length, 1);
  }
});

test('the bank return offers review alone when enrollment paused after Link', async () => {
  const view = returnFixture();
  view.expire();
  view.checks[0].resolve('uncertain');
  await flush();
  view.flow.error = 'New live bank connections are paused.';
  const { actions, copy } = view.render();
  assert.match(copy, /New live bank connections are paused.*Check for a saved connection before adding or importing the same account/);
  assert.deepEqual([...actions.keys()], [reviewLabel]);
  actions.get(reviewLabel).onPress();
  assert.deepEqual(view.routes, [bankConnectionsHref]);
});

test('a clear result from an older login, household, or Link attempt cannot unlock return import', async () => {
  for (const change of ['login', 'household', 'attempt']) {
    const view = returnFixture();
    view.expire();
    if (change === 'attempt') {
      view.beginAttempt();
      view.flow.cancel();
    } else view.changeScope(change === 'household' ? 'another-household' : undefined);
    view.checks[0].resolve('none');
    await flush();
    assert.equal(view.render().actions.has(importLabel), false, change);
    assert.equal(view.render().actions.has(recordLabel), false, change);
    assert.equal(view.checks.length, 2, change);
    view.checks[1].resolve('pending');
    await flush();
    const { actions } = view.render();
    assert.deepEqual([...actions.keys()], [reviewLabel], change);
    assert.equal(actions.get(reviewLabel).disabled, false, change);
  }
});

function storage() {
  const entries = new Map();
  return {
    entries,
    getItem: (key) => entries.get(key) ?? null,
    setItem: (key, value) => entries.set(key, value),
    removeItem: (key) => entries.delete(key),
  };
}

function session(login = 'original', reader = 'reader') {
  const body = Buffer.from(JSON.stringify({ sub: reader, session_id: login })).toString('base64url');
  return { user: { id: reader }, access_token: 'fixture.' + body + '.sample' };
}

function page({
  tab = storage(), shared = storage(), login = session(), home = 'family', enabled = true, site = origin,
  lock = async (operation) => operation(), echo = true, echoMode = true, exchangeError, exchangeReply, profileReply, syncReply, statusReply,
  linkReply, availabilityReply, linkLifetimeMs = 60_000, afterSync, afterInvalidate, plaidEnvironment = 'sandbox', environmentReply,
} = {}) {
  const calls = [];
  const updates = [];
  const pageEvents = new Map();
  const navigationEvents = new Map();
  const queries = new QueryClient();
  const browser = {
    location: { origin }, sessionStorage: tab, localStorage: shared,
    addEventListener: (name, handler) => pageEvents.set(name, handler),
    removeEventListener: (name, handler) => { if (pageEvents.get(name) === handler) pageEvents.delete(name); },
  };
  let listener;
  let sdk;
  let current = login;
  let sessionScope = {};
  let household = home;
  let profileHousehold = home;
  let retryRequest;
  let focused = true;
  let valid = true;
  let accessRevision = 7;
  const accessListeners = new Set();
  const accountMonitor = {
    getSnapshot: () => ({ revision: accessRevision, status: 'ready' }),
    subscribe(listener) {
      accessListeners.add(listener);
      return () => accessListeners.delete(listener);
    },
  };
  const reviseAccess = () => {
    accessRevision++;
    accessListeners.forEach(listener => listener());
  };
  const auth = {
    onAuthStateChange: (fn) => {
      listener = fn;
      return { data: { subscription: { unsubscribe: () => { listener = null; } } } };
    },
    getSession: async () => ({ data: { session: current } }),
  };
  const client = {
    auth,
    from: (table) => ({ select: (column) => ({ eq: (_, id) => ({
      setHeader: (_, bearer) => {
        const single = async (signal) => {
          if (table === 'households') {
            calls.push(['plaid environment', column, id, bearer === 'Bearer ' + current.access_token]);
            return await environmentReply?.(signal) ?? { data: { plaid_environment: plaidEnvironment } };
          }
          calls.push(['profile', bearer === 'Bearer ' + current.access_token]);
          return await profileReply?.(signal, launcher.getSnapshot()) ?? { data: { household_id: household } };
        };
        return { single, abortSignal: (signal) => ({
          single: () => single(signal), maybeSingle: () => ({ overrideTypes: () => single(signal) }),
        }) };
      },
    }) }) }),
  };
  const react = {
    useRef: (value) => ({ current: value }),
    useState: (value) => [value, (next) => updates.push(next)],
    useCallback: (fn) => fn,
    useSyncExternalStore: (_, read) => read(),
  };
  const env = { EXPO_PUBLIC_MINTEA_PLAID_WEB_OAUTH: enabled ? 'true' : 'false', EXPO_PUBLIC_MINTEA_SITE_URL: site };
  queries.invalidateQueries = async () => {
    if (afterSync) accessRevision++;
    if (afterSync === 'different family') household = 'someone-else';
    if (afterSync === 'reader left') focused = false;
    return afterInvalidate?.();
  };
  const modules = {
    react, 'react-native': { Platform: { OS: 'web' } }, 'expo-constants': {},
    'expo-router': { useNavigation: () => ({
      isFocused: () => focused,
      addListener: (name, handler) => {
        navigationEvents.set(name, handler);
        return () => { if (navigationEvents.get(name) === handler) navigationEvents.delete(name); };
      },
    }) },
    './accountAccessBoundary': { useAccountAccess: () => ({
      revision: accessRevision, monitor: accountMonitor,
    }) },
    './auth': { useAuth: () => {
      const scope = sessionScope;
      return { client, session: current, sessionScope, mfaStatus: 'ready', isCurrentSession: () => valid && scope === sessionScope };
    } },
    './authSession': { localSessionId },
    './requestDeadline': deadlines,
    './siteUrl.js': require('../apps/mintea/lib/siteUrl.js'),
    './plaidWebCallback': callback,
    './plaidWebReturn': createPlaidWebReturn(() => browser, lock),
    '@tanstack/react-query': {
      useQuery: (options) => options.queryKey?.[0] === 'plaid-connection-feedback'
        ? new QueryObserver(queries, options).getCurrentResult()
        : { data: { id: current?.user.id, household_id: profileHousehold } },
      useQueryClient: () => queries,
      useIsMutating: (filters) => queries.isMutating(filters),
      useMutation: (options) => ({ mutate: (variables) => {
        retryRequest = new MutationObserver(queries, options).mutate(variables);
      } }),
    },
    '@mintea/core': {
      EdgeFunctionResponseError, EdgeFunctionTransportError,
      profileQuery: () => ({}),
      queryKeys: { plaidItems: ['plaid-items'] },
      createLinkToken: async (_, options, _token, signal) => {
        calls.push(['create', options]);
        const reply = {
          linkToken: 'link-sandbox-only-once', expiration: new Date(Date.now() + linkLifetimeMs).toISOString(),
          redirectUri: echo ? options.redirectUri : undefined,
          webRedirectMode: echoMode ? options.webRedirectMode : undefined,
        };
        return linkReply ? linkReply(signal, reply) : reply;
      },
      exchangePublicToken: async (_, data, _token, signal) => {
        calls.push(['exchange', data]);
        if (exchangeError) throw exchangeError;
        return exchangeReply ? exchangeReply(signal) : { itemId: 'created-item' };
      },
      fetchPlaidLinkAvailability: async (_, bearer, signal) => {
        calls.push(['availability', bearer === current?.access_token]);
        return availabilityReply ? availabilityReply(signal) : { availability: 'available', periodEndsAt: null };
      },
      fetchPlaidExchangeStatus: async (_, bearer, signal) => {
        calls.push(['exchange status', bearer === current?.access_token]);
        return statusReply ? statusReply(signal) : 'none';
      },
      syncPlaidItem: async (_, itemId, opts, _token, signal) => { calls.push(['sync', itemId, opts]); return await syncReply?.(signal) ?? {}; },
      plaidConnectionRefreshFeedback,
    },
  };
  const launcher = createWebPlaidLauncher(async () => ({
    create: (options) => {
      sdk = options;
      calls.push(['sdk', options.token, options.receivedRedirectUri]);
      return {
        open: () => calls.push(['open']), exit() {}, destroy: () => calls.push(['destroy']),
      };
    },
  }));
  modules['./webPlaidLink'] = { createWebPlaidLauncher: () => launcher };
  modules['./usePlaidConnect'] = connectModule(modules, browser, env);
  const { useWebPlaidFlow } = flowModule(modules, browser, env);
  const hook = useWebPlaidFlow();
  const start = (options = {}) => hook.start({ ...options, onLinked: () => calls.push(['linked']) });
  return {
    tab, shared, calls, start, updates, pageEvents,
    exchangeReview: () => modules['./usePlaidConnect'].usePlaidExchangeReview(),
    connect: () => modules['./usePlaidConnect'].usePlaidConnect(modules['./accountAccessBoundary'].useAccountAccess()),
    refreshFeedback: () => modules['./usePlaidConnect'].usePlaidConnectionFeedback(),
    retryRequest: () => retryRequest,
    showHousehold: (next) => { profileHousehold = next; },
    replaceReader: (next) => { current = next; sessionScope = {}; reviseAccess(); },
    phase: launcher.getSnapshot, cancel: hook.cancel, sdk: () => sdk,
    received: () => start({ receivedRedirectUri }),
    precise: (event) => calls.filter(([name]) => name === event),
    blur: () => { focused = false; },
    navigateAway: () => { focused = false; navigationEvents.get('blur')?.(); },
    reviseAccess,
    revoke: () => { valid = false; reviseAccess(); },
    move: (value) => { household = value; reviseAccess(); },
    change: (next, event = 'SIGNED_IN') => {
      if ((current && localSessionId(current)) !== (next && localSessionId(next))) reviseAccess();
      current = next;
      listener?.(event, next);
    },
    disposed: () => !listener && !pageEvents.size && !navigationEvents.size,
  };
}

async function redirect(options = {}, pageOptions) {
  const initial = page(pageOptions);
  assert.equal(initial.start(options), true);
  await flush();
  const sdk = initial.sdk();
  assert.equal(sdk.receivedRedirectUri, undefined);
  assert.equal(initial.precise('create')[0][1].redirectUri, accepted);
  assert.equal(initial.precise('create')[0][1].webRedirectMode, 'sandbox-resume');
  sdk.onLoad();
  await flush();
  assert.equal(initial.phase(), 'open');
  assert.equal(initial.tab.entries.size, 1);
  return initial;
}

const reload = (initial, options = {}) => page({ tab: initial.tab, shared: initial.shared, ...options });

test('the returning page reuses exactly one original Link token and never requests a second connection', async () => {
  const before = await redirect();
  const next = reload(before);
  assert.equal(next.received(), true);
  await flush();
  assert.deepEqual(next.precise('create'), []);
  assert.deepEqual(next.precise('sdk'), [['sdk', before.sdk().token, receivedRedirectUri]]);
  assert.equal(next.tab.entries.size + next.shared.entries.size, 0);
  next.sdk().onLoad();
  await flush();
  next.sdk().onSuccess('public-sandbox-example');
  next.sdk().onSuccess('duplicate');
  await flush();
  assert.deepEqual(next.precise('exchange'), [['exchange', { initialSync: 'background', publicToken: 'public-sandbox-example' }]]);
  assert.deepEqual(next.precise('sync'), [['sync', 'created-item', { transactionsOnly: true }]]);
  assert.equal(next.precise('linked').length, 1);
  assert.ok(next.precise('profile').length >= 3);
  assert.ok(next.precise('profile').every(([, scoped]) => scoped));
  assert.ok(next.disposed());
  const retry = reload(next);
  retry.received();
  await flush();
  assert.equal(retry.sdk(), undefined);
  assert.equal(retry.precise('create').length, 0);
  assert.ok(retry.disposed());
  before.pageEvents.get('pageshow')({ persisted: true });
  await flush();
  assert.ok(before.disposed());
});

test('a reconnected Item refreshes the original bank without exchanging a second public token', async () => {
  const before = await redirect({ itemId: 'existing-item' });
  const next = reload(before);
  next.received();
  await flush();
  next.sdk().onLoad();
  await flush();
  next.sdk().onSuccess(null);
  await flush();
  assert.deepEqual(next.precise('exchange'), []);
  assert.deepEqual(next.precise('sync'), [['sync', 'existing-item', { transactionsOnly: true, afterReconnect: true }]]);
  assert.equal(next.precise('linked').length, 1);
  before.cancel();
  await flush();
});

test('reconnect feedback retains unresolved balances across retries for only the current login, household and Item', async () => {
  const attempted = { connectionsAttempted: 1 };
  const transactionWarning = { ...attempted, transactionsFailed: 1, reconnectVerified: true };
  const partial = { ...transactionWarning, balanceRefreshesPartial: 1 };
  const skipped = { ...attempted, balanceRefreshesSkipped: 1, balanceRefreshCooldownSeconds: 3600 };
  const replies = [partial, new Error('Fixture interruption'), skipped, skipped,
    { ...attempted, balanceRefreshes: 1 }, partial, transactionWarning, partial];
  const fixture = page({ syncReply: () => {
    const result = replies.shift();
    if (result instanceof Error) throw result;
    return result;
  } });
  const feedback = () => fixture.refreshFeedback().feedback;
  const complete = (itemId) => fixture.connect().complete(null, { itemId });
  const retry = async () => {
    fixture.refreshFeedback().retry();
    await fixture.retryRequest();
  };
  await complete('original-item');
  assert.equal(feedback().notice.kind, 'transactions');
  assert.equal(feedback().afterReconnect, false);
  assert.equal(feedback().balancesUnresolved, true);
  await retry();
  assert.match(feedback().notice.message, /could not refresh/);
  assert.equal(feedback().balancesUnresolved, true);
  await retry();
  assert.equal(feedback().notice.severity, 'warning');
  assert.match(feedback().notice.message, /once per hour/);
  assert.equal(feedback().itemId, 'original-item');
  assert.deepEqual(fixture.precise('sync')[2], ['sync', 'original-item', { transactionsOnly: false }]);
  await retry();
  assert.equal(feedback().notice.kind, 'balances');
  await retry();
  assert.equal(feedback(), null);

  await complete('original-item');
  fixture.showHousehold('another-household');
  assert.equal(feedback(), null);
  fixture.showHousehold('family');
  await complete('another-item');
  assert.equal(feedback().itemId, 'another-item');
  assert.equal(feedback().balancesUnresolved, false);
  await complete('another-item');
  const stale = fixture.refreshFeedback();
  fixture.replaceReader(session('replacement'));
  assert.equal(feedback(), null);
  stale.retry();
  assert.equal(replies.length, 0);
  assert.equal(fixture.precise('sync').length, 8);
});

test('only the original login and household can present a return, even for the same reader', async () => {
  for (const changes of [{ login: session('replacement') }, { login: session('other', 'other-reader') },
    { home: 'different' }, { site: 'https://other.example.com' }, { enabled: false }]) {
    const before = await redirect();
    const next = reload(before, changes);
    next.received();
    await flush();
    assert.equal(next.sdk(), undefined);
    assert.deepEqual(next.precise('create'), []);
    assert.equal(next.phase(), 'idle');
    assert.equal(next.tab.entries.size + next.shared.entries.size, 0);
    before.cancel();
    await flush();
  }
});

test('a change at the bank, before presentation or exchange cannot write to another household', async () => {
  for (const phase of ['before-open', 'before-save', 'login-replaced', 'lost-access', 'navigated-away']) {
    const before = await redirect();
    const next = reload(before);
    next.received();
    await flush();
    const sdk = next.sdk();
    if (phase === 'before-open') next.move('new-home');
    if (phase === 'navigated-away') next.blur();
    sdk.onLoad();
    await flush();
    if (phase === 'before-save') next.move('new-home');
    if (phase === 'login-replaced') next.change(session('different-login'));
    if (phase === 'lost-access') next.revoke();
    sdk.onSuccess('stale-public-token');
    await flush();
    assert.deepEqual(next.precise('exchange'), []);
    assert.deepEqual(next.precise('linked'), []);
    assert.ok(next.disposed());
    before.cancel();
    await flush();
  }
});

test('in-app blur closes a resumed Link and ignores late success', async () => {
  const before = await redirect();
  const returned = reload(before);
  returned.received();
  await flush();
  const sdk = returned.sdk();
  sdk.onLoad();
  await flush();
  assert.equal(returned.phase(), 'open');
  returned.navigateAway();
  await flush();
  assert.equal(returned.phase(), 'idle');
  assert.equal(returned.precise('destroy').length, 1);
  assert.ok(returned.disposed());
  sdk.onSuccess('late-public-token');
  await flush();
  assert.deepEqual(returned.precise('exchange'), []);
  assert.deepEqual(returned.precise('linked'), []);
  before.cancel();
  await flush();
});

test('a resumed Link rechecks focus, access revision and expiry before exchanging an on-screen result', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  for (const invalidation of ['focus', 'access revision', 'expiry']) {
    const before = await redirect();
    try {
      const returned = reload(before);
      returned.received();
      await flush();
      const sdk = returned.sdk();
      sdk.onLoad();
      await flush();
      assert.equal(returned.phase(), 'open', invalidation);
      if (invalidation === 'focus') returned.blur();
      if (invalidation === 'access revision') returned.reviseAccess();
      if (invalidation === 'expiry') t.mock.timers.tick(60_000);
      sdk.onSuccess('stale-public-token');
      await flush();
      assert.deepEqual(returned.precise('exchange'), [], invalidation);
      assert.deepEqual(returned.precise('sync'), [], invalidation);
      assert.deepEqual(returned.precise('linked'), [], invalidation);
      assert.ok(returned.disposed(), invalidation);
    } finally {
      before.cancel();
      await flush();
    }
  }
});

test('a successful import can rotate account access without stranding the confirmed return', async () => {
  for (const afterSync of ['linked accounts', 'different family', 'reader left']) {
    const before = await redirect();
    try {
      const returned = reload(before, { afterSync });
      returned.received();
      await flush();
      returned.sdk().onLoad();
      await flush();
      returned.sdk().onSuccess('public-sandbox-example');
      await flush();
      assert.equal(returned.precise('exchange').length, 1);
      assert.equal(returned.precise('sync').length, 1);
      assert.equal(returned.precise('linked').length, afterSync === 'linked accounts' ? 1 : 0, afterSync);
      assert.ok(returned.disposed());
    } finally {
      before.cancel();
      await flush();
    }
  }
});

test('the initial sandbox Link cannot exchange after the local cap even if its token is still live', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
  const view = await redirect({}, { linkLifetimeMs: 30 * 60_000 });
  t.mock.timers.tick(15 * 60_000);
  view.sdk().onSuccess('expired-public-token');
  await flush();
  assert.deepEqual(view.precise('exchange'), []);
  assert.deepEqual(view.precise('sync'), []);
  assert.deepEqual(view.precise('linked'), []);
  assert.equal(view.tab.entries.size + view.shared.entries.size, 0);
  assert.ok(view.disposed());
});

test('an unconfirmed exchange offers saved connections without reopening the bank or exchanging again', async () => {
  const before = await redirect();
  const returned = reload(before, { exchangeError: new Error('private provider details') });
  returned.received();
  await flush();
  const sdk = returned.sdk();
  sdk.onLoad();
  await flush();
  sdk.onSuccess('public-sandbox-example');
  sdk.onSuccess('late-public-token');
  await flush();
  assert.equal(returned.phase(), 'idle');
  assert.deepEqual(returned.precise('exchange'), [['exchange', { initialSync: 'background', publicToken: 'public-sandbox-example' }]]);
  assert.deepEqual(returned.precise('create'), []);
  assert.deepEqual(returned.precise('sync'), []);
  assert.deepEqual(returned.precise('linked'), []);
  assert.equal(returned.exchangeReview().review.phase, 'unconfirmed');
  assert.equal(returned.connect().error, 'Could not confirm whether this bank connection was saved.');
  assert.equal(returned.connect().canLinkNewBank(), false);
  assert.equal(await returned.connect().begin({ phoneNumber: '+15550100000' }), null);
  assert.deepEqual(returned.precise('create'), []);
  assert.doesNotMatch(JSON.stringify(returned.updates), /private provider details/);
  assert.equal(returned.tab.entries.size + returned.shared.entries.size, 0);
  assert.ok(returned.disposed());
  returned.replaceReader(session('replacement', 'another-reader'));
  assert.equal(returned.exchangeReview().review, null);
  const retriedCallback = reload(returned);
  retriedCallback.received();
  await flush();
  assert.equal(retriedCallback.sdk(), undefined);
  assert.deepEqual(retriedCallback.calls, []);
  before.cancel();
  await flush();
});

const pausedEnrollment = () => new EdgeFunctionResponseError('private provider details', 503, 'PLAID_PRODUCTION_ENROLLMENT_PAUSED');
const awaitingConfirmation = () => new EdgeFunctionResponseError('private fixture details', 409, 'PLAID_LINK_CONFIRMATION_PENDING');

async function waitingForLiveConfirmation(exchangeReply, options) {
  const view = page({ enabled: false, linkReply: (_signal, reply) => ({ ...reply, linkToken: 'link-production-fixture' }),
    exchangeReply, ...options });
  assert.equal(view.start({ phoneNumber: '+15555550123' }), true);
  await flush();
  view.sdk().onLoad();
  await flush();
  view.sdk().onSuccess('fictional-public-token');
  await flush();
  return view;
}

test('explicit unleased confirmation permits a single exact retry after navigating to Bank connections', async () => {
  let sent = 0;
  const view = await waitingForLiveConfirmation(async () => {
    if (++sent === 1) throw awaitingConfirmation();
    return { itemId: 'sample-item' };
  });
  const { review, store } = view.exchangeReview();
  assert.equal(review.phase, 'awaiting-confirmation');
  assert.match(view.connect().error, /retry the same connection/);
  assert.equal(view.connect().canLinkNewBank(), false);
  assert.equal(view.precise('create').length, 1);
  assert.equal(sent, 1);
  view.navigateAway();
  assert.equal(store.observe(review, 'none'), review);
  assert.equal(store.observe(review, 'pending'), review);
  assert.equal(store.observe(review, 'uncertain'), review);
  store.acknowledge(review, 'pending');
  assert.equal(store.read(), review);
  assert.deepEqual(view.precise('sync'), []);
  assert.equal(await view.connect().retryConfirmation(review, () => false), null);
  assert.equal(sent, 1);

  const retry = view.connect().retryConfirmation(review, () => true);
  assert.equal(await view.connect().retryConfirmation(review, () => true), null);
  assert.equal((await retry).itemId, 'sample-item');
  assert.equal(store.read(), null);
  assert.equal(view.precise('create').length, 1);
  const exact = { publicToken: 'fictional-public-token', phoneNumber: '+15555550123' };
  assert.deepEqual(view.precise('exchange'), [
    ['exchange', { initialSync: 'background', ...exact }],
    ['exchange', { action: 'continue-link', ...exact }],
  ]);
  assert.deepEqual(view.precise('sync'), [], 'attachment after explicit recovery leaves bank refresh manual');
  assert.equal(view.tab.entries.size + view.shared.entries.size, 0);
  assert.doesNotMatch(JSON.stringify(view.updates), /fictional-public-token|private fixture details/);
});

test('a terminal or exhausted exchange never offers another confirmation retry', async () => {
  for (const failure of [new Error('Unclassified exchange failure'), new EdgeFunctionResponseError('private fixture', 503, 'PLAID_LINK_CONFIRMATION_PENDING')]) {
    let sent = 0;
    const view = await waitingForLiveConfirmation(async () => {
      if (++sent === 1) throw awaitingConfirmation();
      throw failure;
    });
    const { review, store } = view.exchangeReview();
    assert.equal(review.phase, 'awaiting-confirmation');
    assert.equal(await view.connect().retryConfirmation(review, () => true), null);
    assert.equal(store.read().phase, 'unconfirmed');
    assert.equal(await view.connect().retryConfirmation(review, () => true), null);
    assert.equal(sent, 2);
  }
  const view = await waitingForLiveConfirmation(async () => { throw awaitingConfirmation(); });
  const { review, store } = view.exchangeReview();
  assert.equal(review.phase, 'awaiting-confirmation');
  await view.connect().retryConfirmation(review, () => true);
  const second = store.read();
  assert.equal(second.phase, 'awaiting-confirmation');
  await view.connect().retryConfirmation(second, () => true);
  assert.equal(store.read().phase, 'unconfirmed');
  await view.connect().retryConfirmation(second, () => true);
  assert.equal(view.precise('exchange').length, 3);
  assert.equal(view.precise('create').length, 1);
});

test('ambiguous transport, response deadline, busy receipt and enrollment pause can recover only by explicit same-token retry', async () => {
  for (const failure of [
    new EdgeFunctionTransportError('private network detail'),
    new deadlines.RequestDeadlineError('private deadline detail'),
    new EdgeFunctionResponseError('private busy detail', 409, 'PLAID_LINK_EXCHANGE_BUSY'),
    pausedEnrollment(),
  ]) {
    let sent = 0;
    const view = await waitingForLiveConfirmation(async () => {
      if (++sent === 1) throw failure;
      return { itemId: 'sample-item' };
    });
    const { review } = view.exchangeReview();
    assert.equal(review.phase, 'awaiting-confirmation');
    assert.equal(view.connect().canLinkNewBank(), false);
    assert.equal(sent, 1, 'uncertain reply never retries by itself');
    assert.equal((await view.connect().retryConfirmation(review, () => true)).itemId, 'sample-item');
    assert.deepEqual(view.precise('exchange').map(([, request]) => request), [
      { initialSync: 'background', publicToken: 'fictional-public-token', phoneNumber: '+15555550123' },
      { action: 'continue-link', publicToken: 'fictional-public-token', phoneNumber: '+15555550123' },
    ]);
    assert.deepEqual(view.precise('sync'), []);
    assert.doesNotMatch(JSON.stringify(view.updates), /fictional-public-token|private .* detail/);
  }
});

test('a pause during explicit recovery suppresses new Linking and leaves one in-scope manual retry', async () => {
  let sent = 0;
  const view = await waitingForLiveConfirmation(async () => {
    if (++sent === 1) throw awaitingConfirmation();
    if (sent === 2) throw pausedEnrollment();
    return { itemId: 'sample-item' };
  });
  const { review, store } = view.exchangeReview();
  assert.equal(await view.connect().retryConfirmation(review, () => true), null);
  assert.equal(store.isEnrollmentPaused(), true);
  assert.equal(store.read().phase, 'awaiting-confirmation');
  assert.equal(view.connect().canLinkNewBank(), false);
  assert.equal(sent, 2);
  assert.equal((await view.connect().retryConfirmation(store.read(), () => true)).itemId, 'sample-item');
  assert.equal(sent, 3);
  assert.deepEqual(view.precise('sync'), []);
});

test('leaving Bank connections during retry verification prevents sending the token', async () => {
  const verifying = Promise.withResolvers();
  const profileRead = Promise.withResolvers();
  let allowRetry = false;
  let block = false;
  const view = await waitingForLiveConfirmation(async () => { throw awaitingConfirmation(); }, {
    profileReply: async () => {
      if (block) {
        verifying.resolve();
        return profileRead.promise;
      }
      return undefined;
    },
  });
  const { review, store } = view.exchangeReview();
  assert.equal(review.phase, 'awaiting-confirmation');
  block = true;
  allowRetry = true;
  const retry = view.connect().retryConfirmation(review, () => allowRetry);
  await verifying.promise;
  allowRetry = false;
  profileRead.resolve({ data: { household_id: 'family' } });
  assert.equal(await retry, null);
  assert.equal(view.precise('exchange').length, 1);
  assert.equal(store.read().phase, 'unconfirmed');
});

test('the retry window starts at SDK success even if Link expires before the confirmation reply', async (t) => {
  const initial = Date.now();
  let now = initial;
  t.mock.method(Date, 'now', () => now);
  let sent = 0;
  const view = await waitingForLiveConfirmation(async () => {
    if (++sent === 1) now += 7_000;
    throw awaitingConfirmation();
  }, { linkLifetimeMs: 2_000 });
  const { review, store } = view.exchangeReview();
  assert.equal(review.phase, 'awaiting-confirmation');
  now = initial + 119_999;
  await view.connect().retryConfirmation(review, () => true);
  assert.equal(sent, 2);
  const last = store.read();
  assert.equal(last.phase, 'awaiting-confirmation');
  now = initial + 120_000;
  assert.equal(await view.connect().retryConfirmation(last, () => true), null);
  assert.equal(sent, 2, 'a later pending response cannot extend the original deadline');
  assert.equal(store.read().phase, 'unconfirmed');
});

test('a different login, household, account access revision or expired retry cannot retry confirmation', async (t) => {
  const initial = Date.now();
  let now = initial;
  t.mock.method(Date, 'now', () => now);
  for (const [retire, linkLifetimeMs] of [
    [(view) => view.replaceReader(session('other', 'another-reader')), 10_000],
    [(view) => view.change(session('different-login')), 10_000],
    [(view) => view.move('another-family'), 10_000],
    [(view) => view.reviseAccess(), 10_000],
    [() => { now = initial + 120_001; }, 10_000],
    [() => { now = initial + 120_001; }, 300_000],
  ]) {
    now = initial;
    const view = await waitingForLiveConfirmation(async () => { throw awaitingConfirmation(); }, { linkLifetimeMs });
    const { review, store } = view.exchangeReview();
    assert.equal(review.phase, 'awaiting-confirmation');
    retire(view);
    assert.equal(await view.connect().retryConfirmation(review, () => true), null);
    assert.equal(view.precise('exchange').length, 1);
    assert.equal(store.read().phase, 'unconfirmed');
  }
});

test('a paused exchange after browser Link still requires review and never repeats the exchange', async () => {
  const before = await redirect();
  const returned = reload(before, { exchangeError: pausedEnrollment() });
  assert.equal(returned.received(), true);
  await flush();
  returned.sdk().onLoad();
  await flush();
  returned.sdk().onSuccess('first-public-token');
  returned.sdk().onSuccess('unwanted-public-token');
  await flush();
  const { review, store, enrollmentPaused } = returned.exchangeReview();
  assert.equal(enrollmentPaused, true);
  assert.equal(review.phase, 'unconfirmed');
  assert.equal(returned.connect().error, 'New live bank connections are paused.');
  assert.equal(returned.connect().reviewConnections, true);
  assert.deepEqual(returned.precise('exchange'), [['exchange', { initialSync: 'background', publicToken: 'first-public-token' }]]);
  assert.deepEqual(returned.precise('sync'), []);
  assert.deepEqual(returned.precise('linked'), []);
  store.acknowledge(review, 'none');
  assert.equal(returned.connect().canLinkNewBank(), false);
  assert.equal(await returned.connect().complete('first-public-token'), null);
  assert.equal(returned.precise('exchange').length, 1);
  assert.doesNotMatch(JSON.stringify(returned.updates), /private provider details/);
  before.cancel();
  await flush();
});

test('a token-level pause never clears an existing exchange review', async () => {
  const view = page({ enabled: false, statusReply: () => 'pending', linkReply: () => { throw pausedEnrollment(); } });
  assert.equal(view.start(), true);
  await flush();
  const { review, store } = view.exchangeReview();
  assert.equal(review.phase, 'pending');
  store.acknowledge(review, 'pending');
  assert.equal(view.start(), true);
  await flush();
  assert.equal(view.exchangeReview().enrollmentPaused, true);
  assert.equal(view.exchangeReview().review.phase, 'pending');
  assert.equal(view.connect().reviewConnections, true);
  assert.equal(view.connect().differentBank, false);
  assert.equal(view.sdk(), undefined);
  assert.equal(view.start(), false);
  assert.deepEqual(view.precise('exchange'), []);
});

test('an enrollment pause cannot reach a different login or a household that changed during the request', async () => {
  for (const retire of [
    (view) => view.replaceReader(session('replacement', 'reader')),
    (view) => view.move('another-family'),
  ]) {
    const reply = Promise.withResolvers();
    const view = page({ enabled: false, linkReply: () => reply.promise });
    view.start();
    await flush();
    const original = view.exchangeReview();
    assert.equal(view.precise('create').length, 1);
    retire(view);
    reply.reject(pausedEnrollment());
    await flush();
    assert.equal(view.exchangeReview().enrollmentPaused, false);
    assert.equal(original.store.isEnrollmentPaused(), false);
    assert.equal(view.sdk(), undefined);
  }
});

test('an exchange survives a same-login remount, and its late reply stays with the original reader', async () => {
  const exchange = Promise.withResolvers();
  const view = page({ enabled: false, exchangeReply: () => exchange.promise });
  assert.equal(view.start(), true);
  await flush();
  view.sdk().onLoad();
  await flush();
  view.sdk().onSuccess('public-sandbox-example');
  await flush();

  const original = view.exchangeReview();
  assert.equal(original.review.phase, 'exchanging');
  assert.equal(await view.connect().begin({ phoneNumber: '+15550100000' }), null);
  assert.equal(view.precise('create').length, 1);

  view.replaceReader(session('replacement', 'another-reader'));
  assert.equal(view.exchangeReview().review, null);
  exchange.resolve({ itemId: 'original-item' });
  await flush();
  assert.equal(view.phase(), 'idle');
  assert.equal(original.store.read().phase, 'saved');
  assert.equal(view.exchangeReview().review, null);
  assert.equal(view.connect().canLinkNewBank(), true);
  assert.deepEqual(view.precise('sync'), []);
  assert.deepEqual(view.precise('linked'), []);
});

test('a cold Plaid attempt checks recent exchange evidence and accepts a known legacy worker', async () => {
  for (const outcome of ['pending', 'uncertain', 'none', 'legacy']) {
    const view = page({ enabled: false, statusReply: () => outcome });
    assert.deepEqual(view.precise('exchange status'), []);
    assert.equal(view.start(), true);
    await flush();
    assert.deepEqual(view.precise('exchange status'), [['exchange status', true]]);
    const blocked = outcome === 'pending' || outcome === 'uncertain';
    assert.equal(view.precise('create').length, blocked ? 0 : 1);
    assert.equal(view.exchangeReview().review?.phase, outcome === 'pending' ? 'pending' : outcome === 'uncertain' ? 'unconfirmed' : undefined);
    assert.equal(Boolean(view.sdk()), !blocked);
    view.cancel();
    await flush();
  }
});

test('permission to connect a different bank requires another valid read and works once', async () => {
  let outcome = 'pending';
  const view = page({ enabled: false, statusReply: () => {
    if (outcome instanceof Error) throw outcome;
    return outcome;
  } });
  assert.equal(view.start(), true);
  await flush();
  let review = view.exchangeReview();
  assert.equal(review.review.phase, 'pending');
  assert.equal(view.start(), false);
  review.store.acknowledge(review.review, 'pending');
  for (const unavailable of ['legacy', new Error('synthetic bad status')]) {
    outcome = unavailable;
    assert.equal(view.start(), true);
    await flush();
    assert.equal(view.exchangeReview().review.phase, 'pending');
    assert.deepEqual(view.precise('create'), []);
  }
  outcome = 'pending';
  assert.equal(view.start(), true);
  await flush();
  assert.equal(view.precise('create').length, 1);
  assert.equal(view.exchangeReview().review.differentBank, undefined);
  view.sdk().onLoad();
  await flush();
  view.sdk().onSuccess('public-sandbox-example');
  await flush();
  assert.equal(view.precise('exchange').length, 1);
  review = view.exchangeReview();
  assert.equal(review.review.phase, 'pending');
  assert.equal(view.start(), false);
});

test('a cold status reply cannot allow or block Link after the sign-in or household changes', async () => {
  for (const change of [
    (view) => view.replaceReader(session('replacement', 'reader')),
    (view) => view.replaceReader(session('other-login', 'other-reader')),
    (view) => view.move('replacement-household'),
  ]) {
    const status = Promise.withResolvers();
    const view = page({ enabled: false, statusReply: () => status.promise });
    assert.equal(view.start(), true);
    await flush();
    assert.equal(view.precise('exchange status').length, 1);
    const original = view.exchangeReview();
    change(view);
    status.resolve('pending');
    await flush();
    assert.equal(view.phase(), 'idle');
    assert.equal(original.store.read(), null);
    assert.equal(view.exchangeReview().review, null);
    assert.deepEqual(view.precise('create'), []);
  }
});

for (const step of ['token creation', 'post-token authorization']) {
  test(`Plaid releases preparation after ${step} stalls and ignores a late success`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const reply = Promise.withResolvers();
    let signal;
    let lateResult;
    let tokenCreated = false;
    function hold(requestSignal, result) {
      signal = requestSignal;
      lateResult = result;
      return reply.promise;
    }
    const view = page({
      linkReply: (requestSignal, link) => {
        tokenCreated = true;
        return step === 'token creation' ? hold(requestSignal, link) : link;
      },
      profileReply: (requestSignal) => {
        if (tokenCreated && step === 'post-token authorization') {
          return hold(requestSignal, { data: { household_id: 'family' } });
        }
      },
    });
    assert.equal(view.start(), true);
    await flush();
    assert.equal(signal.aborted, false);
    assert.equal(view.phase(), 'preparing');
    t.mock.timers.tick(15_000);
    await flush();
    assert.equal(signal.aborted, true);
    assert.equal(view.phase(), 'idle');
    assert.ok(view.disposed());

    const updates = [...view.updates];
    reply.resolve(lateResult);
    await flush();
    assert.deepEqual(view.updates, updates);
    assert.deepEqual(view.precise('sdk'), []);
    assert.equal(view.tab.entries.size + view.shared.entries.size, 0);
  });
}

test('a lost live Link issuance reply requires explicit review even when the authorization check finds none', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const link = Promise.withResolvers();
  const view = page({ enabled: false, plaidEnvironment: 'production', linkReply: () => link.promise });
  assert.equal(view.start(), true);
  await flush();
  assert.equal(view.precise('create').length, 1);
  assert.deepEqual(view.precise('plaid environment'), []);
  t.mock.timers.tick(15_000);
  await flush();

  const { review, store } = view.exchangeReview();
  assert.equal(review.phase, 'link-issuance-review');
  assert.match(view.connect().error, /may have used a household connection slot/);
  assert.equal(view.start(), false);
  assert.deepEqual(view.precise('plaid environment'), [['plaid environment', 'plaid_environment', 'family', true]]);
  assert.equal(store.observe(review, 'none'), review);
  assert.equal(view.start(), false, 'a read alone does not clear the review');
  assert.equal(await view.connect().retryConfirmation(review, () => true), null);
  assert.deepEqual(view.precise('exchange'), []);

  link.resolve({ linkToken: 'link-production-late-fixture' });
  await flush();
  assert.equal(view.sdk(), undefined);
  store.acknowledge(review, 'none');
  assert.equal(store.read(), null);
  assert.equal(view.connect().canLinkNewBank(), true);
});

test('an ambiguous issuance safely handles an unreadable environment and a changed reader', async () => {
  const failure = new EdgeFunctionTransportError('private network details');
  const offline = page({ enabled: false, linkReply: () => { throw failure; },
    environmentReply: () => { throw failure; } });
  assert.equal(offline.start(), true);
  await flush();
  assert.equal(offline.exchangeReview().review.phase, 'link-issuance-review');
  assert.doesNotMatch(offline.connect().error, /private network details/);

  for (const change of [(view) => view.replaceReader(session('replacement', 'different-reader')),
    (view) => view.move('different-household'), (view) => view.reviseAccess()]) {
    const environment = Promise.withResolvers();
    const view = page({ enabled: false, linkReply: () => { throw failure; }, environmentReply: () => environment.promise });
    assert.equal(view.start(), true);
    await flush();
    assert.equal(view.precise('plaid environment').length, 1);
    const original = view.exchangeReview().store;
    change(view);
    environment.resolve({ data: { plaid_environment: 'production' } });
    await flush();
    assert.equal(original.read(), null);
    assert.equal(view.exchangeReview().review, null);
  }
});

test('pre-issuance failure, Sandbox, repair and a typed pause keep their original review behavior', async () => {
  const failure = new EdgeFunctionTransportError('private fixture');
  for (const [options, request, creates, checks, paused] of [
    [{ statusReply: () => { throw failure; } }, {}, 0, 0, false],
    [{ linkReply: () => { throw failure; } }, {}, 1, 1, false],
    [{ linkReply: () => { throw failure; } }, { itemId: 'fixture-repair' }, 1, 0, false],
    [{ linkReply: () => { throw pausedEnrollment(); } }, {}, 1, 0, true],
  ]) {
    const view = page({ enabled: false, ...options });
    assert.equal(view.start(request), true);
    await flush();
    assert.equal(view.precise('create').length, creates);
    assert.equal(view.precise('plaid environment').length, checks);
    assert.equal(view.exchangeReview().review, null);
    assert.equal(view.exchangeReview().enrollmentPaused, paused);
  }
});

test('an intervening exchange invalidates a pending Link token even after the review settles', async () => {
  for (const enabled of [true, false]) {
    const pending = Promise.withResolvers();
    const view = page({ enabled, linkReply: async (_signal, link) => { await pending.promise; return link; } });
    assert.equal(view.start(), true);
    await flush();
    assert.equal(view.precise('create').length, 1);

    const otherLauncher = view.connect();
    await otherLauncher.complete('competing-public-token');
    assert.equal(view.exchangeReview().review, null);
    assert.equal(view.precise('exchange').length, 1);
    pending.resolve();
    await flush();

    assert.deepEqual(view.precise('sdk'), []);
    assert.equal(view.tab.entries.size + view.shared.entries.size, 0);
    assert.equal(view.phase(), 'idle');
    assert.ok(view.disposed());
  }
});

test('post-token authorization checks the new household before opening regular Link', async () => {
  const pending = Promise.withResolvers();
  const view = page({ enabled: false, linkReply: async (_signal, link) => { await pending.promise; return link; } });
  assert.equal(view.start(), true);
  await flush();
  assert.equal(view.precise('create').length, 1);
  view.move('another-household');
  pending.resolve();
  await flush();

  assert.deepEqual(view.precise('sdk'), []);
  assert.equal(view.phase(), 'idle');
  assert.ok(view.disposed());
});

for (const [step, milliseconds] of [
  ['authorization before exchange', 15_000], ['exchange', 45_000],
  ['authorization after exchange', 15_000], ['initial sync', 45_000], ['cache refresh', 15_000],
  ['authorization before navigating', 15_000],
]) {
  test(`Plaid releases the launcher when ${step} stalls after Link closes`, async (t) => {
    t.mock.timers.enable({ apis: ['setTimeout'] });
    const reply = Promise.withResolvers();
    let signal;
    let checked = 0;
    function hold(requestSignal) {
      signal = requestSignal;
      return reply.promise;
    }
    const view = page({ enabled: false,
      profileReply: (requestSignal, phase) => {
        if (!requestSignal || phase !== 'finishing') return;
        checked++;
        if ((checked === 1 && step === 'authorization before exchange') ||
            (checked === 2 && step === 'authorization after exchange') ||
            (checked === 3 && step === 'authorization before navigating')) return hold(requestSignal);
      },
      exchangeReply: step === 'exchange' ? hold : undefined,
      syncReply: step === 'initial sync' ? hold : undefined,
      afterInvalidate: step === 'cache refresh' ? () => reply.promise : undefined,
      afterSync: step === 'authorization before navigating',
    });
    assert.equal(view.start(), true);
    await flush();
    view.sdk().onLoad();
    await flush();
    view.sdk().onSuccess('public-sandbox-example');
    await flush();
    assert.equal(view.phase(), 'finishing');
    if (step !== 'cache refresh') assert.equal(signal.aborted, false);
    t.mock.timers.tick(milliseconds);
    await flush();
    assert.equal(view.phase(), 'idle');
    assert.ok(view.disposed());
    if (step !== 'cache refresh') assert.equal(signal.aborted, true);

    assert.equal(view.precise('exchange').length, step === 'authorization before exchange' ? 0 : 1);
    const savedAndSynced = step === 'initial sync' || step === 'cache refresh';
    assert.equal(view.precise('sync').length, savedAndSynced || step === 'authorization before navigating' ? 1 : 0);
    assert.equal(view.precise('linked').length, savedAndSynced ? 1 : 0);
    const review = view.exchangeReview().review;
    assert.equal(review?.phase, step === 'exchange' ? 'unconfirmed' : step === 'authorization after exchange' ? 'saved' : undefined);
    assert.equal(view.connect().canLinkNewBank(), !review);
    if (step === 'initial sync') assert.ok(view.updates.some((value) => value?.action === 'refresh'));

    const calls = [...view.calls];
    const updates = [...view.updates];
    reply.resolve(step === 'exchange' ? { itemId: 'late-bank' } : { data: { household_id: 'family' } });
    await flush();
    assert.deepEqual(view.calls, calls);
    assert.deepEqual(view.updates, updates);
    assert.equal(view.exchangeReview().review, review);
  });
}

test('missing, malformed or untrusted state never triggers a replacement Link token', async () => {
  for (const uri of ['', receivedRedirectUri + '&extra=1', receivedRedirectUri.replace(origin, 'https://elsewhere.example.com')]) {
    const view = page();
    assert.equal(view.start({ receivedRedirectUri: uri }), false);
    assert.equal(view.sdk(), undefined);
    assert.deepEqual(view.calls, []);
  }
});

test('a legacy function or blocked storage cannot open an unresumable redirect', async () => {
  for (const options of [{ echo: false }, { lock: async () => { throw new Error('blocked'); } }]) {
    const view = page(options);
    view.start();
    await flush();
    assert.equal(view.sdk(), undefined);
    assert.equal(view.tab.entries.size + view.shared.entries.size, 0);
    assert.ok(view.disposed());
  }
});

test('sign-out, password recovery, replacement and cancel retire the stored setup', async () => {
  for (const action of ['SIGNED_OUT', 'PASSWORD_RECOVERY', 'SIGNED_IN', 'cancel']) {
    const view = await redirect();
    if (action === 'cancel') view.cancel();
    else view.change(action === 'SIGNED_OUT' ? null : session(action === 'SIGNED_IN' ? 'replacement' : 'original'), action);
    await flush();
    assert.deepEqual(view.precise('exchange'), []);
    assert.equal(view.tab.entries.size + view.shared.entries.size, 0);
    assert.ok(view.disposed());
  }
});

test('cancel and route blur retire the original return before and during a queued claim', async () => {
  for (const action of ['cancel', 'navigateAway']) {
    for (const waitForLock of [false, true]) {
      const before = await redirect();
      const barrier = Promise.withResolvers();
      const returned = reload(before, { lock: (run) => barrier.promise.then(run) });
      try {
        assert.equal(returned.received(), true);
        if (waitForLock) await flush();
        returned[action]();
        await flush();
        assert.equal(returned.tab.entries.size, 0);
        assert.ok(returned.disposed());
        barrier.resolve();
        await flush();
        assert.equal(returned.shared.entries.size, 0);
        assert.deepEqual(returned.calls, []);
        const replay = reload(returned);
        replay.received();
        await flush();
        assert.deepEqual(replay.calls, []);
        assert.ok(replay.disposed());
      } finally {
        barrier.resolve();
        before.cancel();
        await flush();
      }
    }
  }
});

test('a delayed return cannot use or clear a replacement setup in this tab', async () => {
  for (const cancel of [false, true]) {
    const before = await redirect();
    const barrier = Promise.withResolvers();
    const returned = reload(before, { lock: (run) => barrier.promise.then(run) });
    const latest = reload(before);
    try {
      returned.received();
      await flush();
      if (cancel) returned.cancel();
      await flush();
      latest.start({ itemId: 'new-item' });
      await flush();
      const marker = [...latest.shared.entries.values()];
      assert.equal(marker.length, 1);
      barrier.resolve();
      await flush();
      assert.deepEqual(returned.calls, []);
      assert.ok(returned.disposed());
      assert.deepEqual([...latest.shared.entries.values()], marker);
      const retry = reload(latest);
      retry.received();
      await flush();
      retry.sdk().onLoad();
      await flush();
      retry.sdk().onSuccess(null);
      await flush();
      assert.equal(retry.precise('sync')[0][1], 'new-item');
    } finally {
      barrier.resolve();
      latest.cancel();
      before.cancel();
      await flush();
    }
  }
});

test('an old save waiting on the storage lock cannot replace a newer attempt after cancellation', async () => {
  const pending = Promise.withResolvers();
  const old = page({ lock: (operation) => pending.promise.then(operation) });
  old.start();
  await flush();
  old.cancel();
  await flush();
  const latest = reload(old);
  latest.start();
  await flush();
  const marker = [...latest.shared.entries.values()];
  assert.equal(marker.length, 1);
  pending.resolve();
  await flush();
  assert.deepEqual([...latest.shared.entries.values()], marker);
  assert.equal(old.sdk(), undefined);
  latest.cancel();
  await flush();
});

test('ordinary and phone-based Link requests do not write a return record', async () => {
  for (const phoneNumber of [undefined, '+12025550123']) {
    const view = page({ enabled: Boolean(phoneNumber) });
    view.start({ phoneNumber });
    await flush();
    assert.equal(view.precise('create')[0][1].redirectUri, undefined);
    assert.equal(view.precise('create')[0][1].webRedirectMode, 'in-page');
    assert.equal(view.tab.entries.size + view.shared.entries.size, 0);
    view.sdk().onLoad();
    await flush();
    view.sdk().onSuccess('public-sandbox-example');
    await flush();
    assert.deepEqual(view.precise('exchange'), [
      ['exchange', { initialSync: 'background', publicToken: 'public-sandbox-example', ...(phoneNumber ? { phoneNumber } : {}) }],
    ]);
    assert.ok(view.disposed());
  }
});

test('an old worker can open ordinary Link and an unexpected return cannot start another attempt', async () => {
  const original = page({ enabled: false, echoMode: false });
  assert.equal(original.start(), true);
  await flush();
  assert.equal(original.precise('create')[0][1].webRedirectMode, 'in-page');
  original.sdk().onLoad();
  await flush();
  assert.equal(original.phase(), 'open');

  const returned = reload(original, { enabled: false, echoMode: false });
  assert.equal(returned.received(), false);
  await flush();
  assert.equal(returned.sdk(), undefined);
  assert.deepEqual(returned.precise('create'), []);
  assert.deepEqual(returned.precise('exchange'), []);
  assert.equal(returned.tab.entries.size + returned.shared.entries.size, 0);
  assert.ok(returned.updates.some((value) => value?.message?.includes('Bank connections')));
  original.cancel();
  await flush();
});

test('a bank availability check cannot survive an intervening user, session or household change', async () => {
  const ok = page();
  assert.deepEqual(await ok.exchangeReview().checkAvailability(), { availability: 'available', periodEndsAt: null });
  assert.deepEqual(ok.precise('availability'), [['availability', true]]);
  assert.equal(ok.precise('profile').length, 2);
  assert.equal(ok.precise('create').length, 0);
  assert.equal(ok.precise('exchange').length, 0);
  for (const switchReader of [
    view => view.move('another family'),
    view => view.replaceReader(session('other')),
    view => view.change(session('other')),
    view => view.revoke(),
  ]) {
    const view = page({ availabilityReply: async signal => {
      assert.equal(signal.aborted, false);
      switchReader(view);
      return { availability: 'available', periodEndsAt: null };
    } });
    await assert.rejects(view.exchangeReview().checkAvailability(), /sign-in changed|verify your household/);
    assert.equal(view.precise('availability').length, 1);
    assert.equal(view.precise('create').length, 0);
  }
});

test('a checked pause can be cleared without settling the existing bank review', async () => {
  const view = page();
  const { checkAvailability, store } = view.exchangeReview();
  const review = store.observe(null, 'pending');
  store.pauseEnrollment();
  const firstPause = store.getEnrollmentPauseRevision();
  assert.equal((await checkAvailability()).availability, 'available');
  assert.equal(view.exchangeReview().enrollmentPaused, true);

  store.pauseEnrollment();
  store.clearEnrollmentPause(firstPause);
  assert.equal(view.exchangeReview().enrollmentPaused, true);

  const latestPause = store.getEnrollmentPauseRevision();
  assert.equal((await checkAvailability()).availability, 'available');
  store.clearEnrollmentPause(latestPause);
  assert.equal(view.exchangeReview().enrollmentPaused, false);
  assert.equal(store.getEnrollmentPauseRevision(), latestPause);
  assert.equal(view.exchangeReview().review, review);
  assert.equal(view.connect().canLinkNewBank(), false);
  store.acknowledge(review, 'none');
  assert.equal(view.connect().canLinkNewBank(), true);
  assert.equal(view.precise('create').length, 0);
  assert.equal(view.precise('exchange').length, 0);
});
