import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { AuthSessionMissingError, isAuthSessionMissingError } from '@supabase/supabase-js';
import { MutationObserver, onlineManager, QueryClient } from '@tanstack/react-query';
import ts from 'typescript';
import * as reviewHelpers from '../apps/mintea/lib/deletionReview.ts';
import * as mutations from '../apps/mintea/components/settings/settingsMutations.ts';

function compile(path) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const evaluate = new Function('exports', 'require', outputText);
  return (modules) => {
    const exports = {};
    evaluate(exports, (name) => {
      assert.ok(Object.hasOwn(modules, name), name);
      return modules[name];
    });
    return exports;
  };
}

const loadScreen = compile('../apps/mintea/app/security/delete-account.tsx');
const loadSession = compile('../packages/core/src/db/session.ts');
const preview = {
  outcome: 'left-household', blockedReason: null, ownedAccounts: 3, connections: 2, inProgress: false,
  reviewRevision: 'a'.repeat(64),
};
const changed = { ...preview, reviewRevision: 'b'.repeat(64) };

function deletionScreen({ resume, initial = preview } = {}) {
  const cache = new QueryClient();
  const requests = [];
  const finishes = [];
  const destinations = [];
  const replies = [];
  let sessionScope = {};
  let session = { user: { id: 'reader', email: 'test@example.test' }, access_token: 'first-login' };
  let stored = session;
  let storedError = null;
  let currentPreview = initial;
  let deleteReply = () => ({ deleted: true });
  let refresh;
  let read;
  let mutation;
  const outer = [];
  let inner = [];
  let key;
  let id = 0;
  let slots;
  let cursor;
  const useState = (initial) => {
    const state = slots;
    const index = cursor++;
    if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
    return [state[index], (value) => { state[index] = value; }];
  };
  const react = {
    useState,
    useRef: (current) => useState(() => ({ current }))[0],
    useId: () => useState(() => `review-${++id}`)[0],
    useLayoutEffect: (effect) => { effect(); },
  };
  const node = (type, props, key) => ({ type, props, key });
  const core = loadSession({ './client': {
    invokeFunction: async (_client, name, body, { Authorization }) => {
      assert.equal(name, 'delete-account');
      requests.push({ body, Authorization });
      return body.preview ? (replies.length ? replies.shift()() : currentPreview) : deleteReply();
    },
  } });
  const client = { auth: { getSession: async () => ({ data: { session: stored }, error: storedError }) } };
  const { default: Route } = loadScreen({
    react,
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { ScrollView: 'ScrollView', Text: 'Text', View: 'View' },
    'expo-router': {
      useIsFocused: () => true, useLocalSearchParams: () => ({ resume }),
      useRouter: () => ({ replace: (location) => finishes.push(['replace', location]), push: (location) => destinations.push(location) }),
    },
    '@tanstack/react-query': {
      onlineManager,
      useQueryClient: () => cache,
      useQuery(options) {
        const refetch = () => { read = cache.fetchQuery(options).catch(() => {}); return read; };
        refresh = refetch;
        if (options.enabled && !cache.getQueryState(options.queryKey)) refetch();
        const state = cache.getQueryState(options.queryKey);
        return {
          data: state?.data, error: state?.error, refetch, isFetching: state?.fetchStatus === 'fetching',
          isSuccess: state?.status === 'success', isError: state?.status === 'error',
        };
      },
      useMutation(options) {
        const [observer] = useState(() => new MutationObserver(cache, options));
        observer.setOptions(options);
        return { ...observer.getCurrentResult(), mutate: (variables) => {
          mutation = observer.mutate(variables).catch(() => {});
        } };
      },
    },
    '@mintea/core': { ...core, queryKeys: { profile: ['profile'] } },
    '@supabase/supabase-js': { isAuthSessionMissingError },
    '../../components/RequireAuth': { RequireAuth: 'RequireAuth' },
    '../../components/settings/settingsMutations': mutations,
    '../../components/ui': Object.fromEntries(['Button', 'Card', 'ErrorNotice', 'Field', 'ModalHeader', 'Screen'].map((type) => [type, type])),
    '../../lib/auth': { useAuth: () => ({ client, session, sessionScope, signOut: async () => { finishes.push('sign-out'); } }) },
    '../../lib/deletionReview': reviewHelpers,
    '../../lib/useDismiss': { useDismiss: () => () => {} },
    '../../lib/usePlanningWorkspace': { removeDevicePlans: async (user) => { finishes.push(['plans', user]); } },
  });
  function render() {
    slots = outer;
    cursor = 0;
    const root = Route();
    if (!root) return render();
    const child = root.props.children;
    if (key !== child.key) {
      key = child.key;
      inner = [];
    }
    slots = inner;
    cursor = 0;
    const tree = child.type(child.props);
    const result = [];
    function visit(item) {
      if (Array.isArray(item)) return item.forEach(visit);
      if (!item?.props) return;
      result.push(item);
      visit(item.props.children);
    }
    visit(tree);
    return (type, match) => result.find((item) => item.type === type &&
      (typeof match === 'function' ? match(item.props) : !match || item.props.label === match))?.props;
  }
  return {
    cache, requests, finishes, replies, destinations, render, setPreview(next) { currentPreview = next; },
    setDeleteReply(next) { deleteReply = next; },
    read: () => read,
    refresh: () => refresh(),
    mutation: () => mutation,
    confirm: () => render()('Field', 'Type DELETE to confirm').onChangeText('DELETE'),
    expireDeletedSession() { stored = null; storedError = new AuthSessionMissingError(); },
    publishSignOut() { stored = null; session = null; sessionScope = {}; render(); },
    replaceStorage() { stored = { ...session, access_token: 'replacement-login' }; },
    publishReplacement() { session = stored; sessionScope = {}; render(); },
    get writes() { return requests.filter(({ body }) => body.confirm); },
  };
}

test('an unfinished bank review provides owner-only navigation without starting deletion', async () => {
  for (const blockedReason of ['bank-review', 'household-review']) {
    const screen = deletionScreen({ initial: { ...preview, blockedReason } });
    screen.render();
    await screen.read();
    const find = screen.render();
    assert.equal(find('Field', 'Type DELETE to confirm'), undefined);
    const bank = find('Button', 'Open Bank connections');
    assert.equal(Boolean(bank), blockedReason === 'bank-review');
    bank?.onPress();
    find('Button', 'Open Mintea support').onPress();
    find('Button', 'Check again').onPress();
    await screen.read();
    assert.deepEqual(screen.destinations, bank
      ? [{ pathname: '/(tabs)/settings', params: { section: 'banks', task: 'connections' } }, '/help']
      : ['/help']);
    assert.deepEqual(screen.writes, []);
  }
});

test('typing DELETE sends only the exact reviewed revision under the original credential', async () => {
  const screen = deletionScreen();
  screen.render();
  await screen.read();
  assert.equal(screen.render()('Button', 'Delete permanently').disabled, true);
  screen.confirm();
  const confirm = screen.render()('Button', 'Delete permanently');
  assert.equal(confirm.disabled, false);
  confirm.onPress();
  confirm.onPress();
  await screen.mutation();
  assert.deepEqual(screen.requests.map(({ body }) => body), [{ preview: true }, { preview: true },
    { confirm: true, reviewRevision: preview.reviewRevision }]);
  assert.ok(screen.requests.every(({ Authorization }) => Authorization === 'Bearer first-login'));
  assert.deepEqual(screen.finishes, [['plans', 'reader'], 'sign-out',
    ['replace', { pathname: '/(auth)/sign-in', params: { status: 'signed-out' } }]]);
});

test('a revision change with identical counts clears consent and loads the changed review', async () => {
  const screen = deletionScreen();
  screen.render();
  await screen.read();
  screen.confirm();
  screen.setPreview(changed);
  screen.render()('Button', 'Delete permanently').onPress();
  await screen.mutation();
  await screen.read();
  assert.deepEqual(screen.writes, []);
  assert.match(screen.render()('ErrorNotice').message, /details changed/);
  assert.equal(screen.render()('Field').value, '');
  assert.equal(screen.render()('Button', 'Delete permanently').disabled, true);
  screen.confirm();
  screen.render()('Button', 'Delete permanently').onPress();
  await screen.mutation();
  assert.equal(screen.writes[0].body.reviewRevision, changed.reviewRevision);
});

test('a server rejection after preflight requires fresh typed consent, even when the revision is unchanged', async () => {
  const screen = deletionScreen({ resume: '1', initial: { ...preview, inProgress: true } });
  screen.render();
  await screen.read();
  screen.confirm();
  screen.setDeleteReply(() => { throw new Error('Mintea couldn’t confirm your deletion details. Review them again before confirming.'); });
  screen.render()('Button', 'Resume deletion').onPress();
  await screen.mutation();
  await screen.read();
  assert.equal(screen.writes.length, 1);
  assert.equal(screen.render()('Field').value, '');
  assert.equal(screen.render()('Button', 'Resume deletion').disabled, true);
  assert.match(screen.render()('ErrorNotice').message, /Review them again/);
});

test('refreshing the same review clears typed consent before any delete request', async () => {
  const screen = deletionScreen();
  screen.render();
  await screen.read();
  screen.confirm();
  const staleButton = screen.render()('Button', 'Delete permanently');
  await screen.refresh();
  assert.equal(screen.render()('Field').value, '');
  assert.equal(screen.render()('Button', 'Delete permanently').disabled, true);
  staleButton.onPress();
  await screen.mutation();
  assert.deepEqual(screen.writes, []);
});

test('a legacy preview without a revision offers a retry and never presents the confirmation', async () => {
  const screen = deletionScreen({ initial: { ...preview, reviewRevision: undefined } });
  screen.render();
  await screen.read();
  assert.match(screen.render()('ErrorNotice').message, /Update Mintea/);
  assert.equal(screen.render()('Field'), undefined);
  assert.equal(screen.render()('Button', 'Delete permanently'), undefined);
  screen.setPreview(preview);
  screen.render()('ErrorNotice').onRetry();
  await screen.read();
  assert.equal(screen.render()('Field').value, '');
});

test('replacing the same account login during preflight retires the old confirmation before dispatch', async () => {
  const screen = deletionScreen();
  screen.render();
  await screen.read();
  screen.confirm();
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  screen.replies.push(() => { started.resolve(); return reply.promise; });
  screen.render()('Button', 'Delete permanently').onPress();
  await started.promise;
  assert.equal(screen.cache.isMutating(mutations.sessionExitBlockingMutations), 1);
  screen.replaceStorage();
  reply.resolve(preview);
  await screen.mutation();
  assert.equal(screen.cache.isMutating(mutations.sessionExitBlockingMutations), 0);
  assert.deepEqual(screen.writes, []);
  screen.publishReplacement();
  await screen.read();
  assert.equal(screen.render()('Field').value, '');
  assert.equal(screen.render()('Button', 'Delete permanently').disabled, true);
});

test('a late deletion response cannot clean up or sign out a replacement login', async () => {
  const screen = deletionScreen();
  screen.render();
  await screen.read();
  screen.confirm();
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  screen.setDeleteReply(() => { started.resolve(); return reply.promise; });
  screen.render()('Button', 'Delete permanently').onPress();
  await started.promise;
  screen.replaceStorage();
  screen.publishReplacement();
  reply.resolve({ deleted: true });
  await screen.mutation();
  await screen.read();
  assert.deepEqual(screen.finishes, []);
  assert.equal(screen.render()('Field').value, '');
});

test('a removed auth session does not prevent cleanup after confirmed deletion', async () => {
  const screen = deletionScreen();
  screen.render();
  await screen.read();
  screen.confirm();
  screen.setDeleteReply(() => {
    screen.expireDeletedSession();
    return { deleted: true };
  });
  screen.render()('Button', 'Delete permanently').onPress();
  await screen.mutation();
  assert.deepEqual(screen.finishes, [['plans', 'reader'],
    ['replace', { pathname: '/(auth)/sign-in', params: { status: 'signed-out' } }]]);
  assert.equal(screen.render()('Button', 'Finish signing out'), undefined);
});

test('sign-out before the deletion response still clears the deleted reader’s plans', async () => {
  const screen = deletionScreen();
  screen.render();
  await screen.read();
  screen.confirm();
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  screen.setDeleteReply(() => { started.resolve(); return reply.promise; });
  screen.render()('Button', 'Delete permanently').onPress();
  await started.promise;
  screen.publishSignOut();
  reply.resolve({ deleted: true });
  await screen.mutation();
  assert.deepEqual(screen.finishes, [['plans', 'reader']]);
});

test('offline confirmation settles without queuing a request and requires retyping after reconnect', async () => {
  const screen = deletionScreen();
  screen.render();
  await screen.read();
  screen.confirm();
  const wasOnline = onlineManager.isOnline();
  try {
    onlineManager.setOnline(false);
    screen.render()('Button', 'Delete permanently').onPress();
    assert.equal(await Promise.race([
      screen.mutation().then(() => 'settled'), new Promise((resolve) => setImmediate(resolve, 'queued')),
    ]), 'settled');
    assert.deepEqual(screen.requests.map(({ body }) => body), [{ preview: true }]);
    onlineManager.setOnline(true);
    screen.render()('ErrorNotice', (notice) => Boolean(notice.onRetry)).onRetry();
    await screen.read();
    assert.deepEqual(screen.writes, []);
    assert.equal(screen.render()('Button', 'Delete permanently').disabled, true);
  } finally {
    onlineManager.setOnline(wasOnline);
  }
});
