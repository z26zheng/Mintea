import assert from 'node:assert/strict';
import * as categoryImpact from '../apps/mintea/lib/categoryImpact.ts';
import * as nativeTabIntent from '../apps/mintea/lib/nativeTabIntent.ts';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import * as exit from '../apps/mintea/lib/transactionEditorExit.ts';
import * as deadlines from '../apps/mintea/lib/requestDeadline.ts';
import * as webRecovery from '../apps/mintea/lib/webSignInRecovery.ts';
import * as accountDisambiguation from '../apps/mintea/lib/accountDisambiguation.ts';
import { createTransactionMoveRecovery, verifiedTransactionMoveRecovery } from '../apps/mintea/lib/accountAccess.ts';
import * as formKeyboard from '../apps/mintea/lib/formKeyboard.ts';
import { createModalRouteFocus, focusReturnedControl } from '../apps/mintea/lib/modalRouteFocus.ts';
import { isValidIsoDate } from '../packages/core/src/domain/dates.ts';
import * as accounts from '../packages/core/src/domain/manualAccounts.ts';
import { manualAccountRuleSource } from '../packages/core/src/domain/manualAccountRule.ts';
import * as editor from '../packages/core/src/domain/transactionEditor.ts';
import { formatMoney } from '../packages/core/src/domain/money.ts';

function transactionScreen({ record = {}, focus, accountOwner = 'reader', unavailable = false, receiptScan = false,
  canUndoRemoval = false, loseRemovalResponse = false, loseUndoResponse = false, visibility = 'private', preview = {}, previewStatus = {},
  legacyRemovalError, legacyRemovalCommitted = true,
  moveTarget = false, moveError, moveRetryError, moveCommitted = false, moveRead = {}, moveWorkspace, bank = {},
  categoryGroups = [], categoryStatus = {}, treeStatus = {}, platform = 'ios', activityEdit,
  insets = { top: 0, right: 0, bottom: 0, left: 0 }, pair = {}, context = {}, qualifiers = new Map(), manualDescription = {},
  saveCheck = {}, width = 390, fontScale = 1 } = {}) {
  const slots = [];
  const effects = new Map();
  const timers = new Set();
  const layoutSlots = new Set();
  const dispatched = [];
  const opened = [];
  const replaced = [];
  const removals = [];
  const transferRemovals = [];
  const undos = [];
  const moves = [];
  const preparations = [];
  const moveChecks = [];
  const restores = [];
  const descriptionWrites = [];
  const cacheWrites = [];
  const invalidations = [];
  const reader = moveWorkspace?.reader ?? {};
  const editAccess = { status: 'ready', revision: 3 };
  const transactionMoveRecovery = verifiedTransactionMoveRecovery(moveWorkspace?.store ?? createTransactionMoveRecovery(),
    () => editAccess.status === 'ready');
  const editDeliveries = [];
  const editRemovals = [];
  const saves = [];
  const dismissed = [];
  const keyboardDismissed = [];
  const focusedControls = [];
  const webControls = new Map();
  const webEvents = new Map();
  const webDocument = { body: {}, documentElement: {}, visibilityState: 'visible', getElementById: (key) => webControls.get(key),
    querySelectorAll: () => [], addEventListener(type, listener) {
      if (!webEvents.has(type)) webEvents.set(type, new Set());
      webEvents.get(type).add(listener);
    }, removeEventListener(type, listener) { webEvents.get(type)?.delete(listener); } };
  function webEvent(type, target) {
    for (const listener of webEvents.get(type) ?? []) listener({ target });
  }
  function moveWebFocus(control) {
    webDocument.activeElement = control;
    webEvent('focusin', control);
  }
  class WebControl {
    ownerDocument = webDocument;
    isConnected = true;
    closest(selector) { return this.disabled && selector.includes(':disabled') ? this : null; }
    getClientRects() { return [{}]; }
    focus() { focusedControls.push(this); moveWebFocus(this); }
    scrollIntoView() { this.scrolled = true; }
  }
  webDocument.defaultView = { HTMLElement: WebControl, getComputedStyle: () => ({ visibility: 'visible' }) };
  webDocument.activeElement = webDocument.body;
  const frames = new Map();
  let frameId = 0;
  let elapsed = 0;
  const blurListeners = new Set();
  const mutations = [];
  let pendingAction;
  const params = { focus };
  let hook = 0;
  let commit = [];
  let removeGuard;
  let motionAllowed = false;
  let focused = true;
  let currentSession = true;
  let saveRequest;
  let mutationIndex;
  const initial = {
    transaction: { id: 'transaction', account_id: 'checking', description: 'Original', date: '2026-12-21',
      currency: 'USD', amount_cents: -1200, notes: null, category_id: null, merchant_id: null, is_hidden: false,
      parent_id: null, is_pending: false, updated_at: 'reviewed-revision', ...record },
    context: { audience_stamp: 'a'.repeat(64), tag_ids: [], rule_enabled: false, ...context },
  };
  const useState = (initialValue) => {
    const index = hook++;
    if (!(index in slots)) slots[index] = typeof initialValue === 'function' ? initialValue() : initialValue;
    return [slots[index], (value) => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
  };
  const useEffect = (effect, deps) => {
    const index = hook++;
    const prior = effects.get(index);
    if (prior?.deps.length === deps.length && deps.every((value, i) => Object.is(value, prior.deps[i]))) return;
    commit.push(() => {
      prior?.cleanup?.();
      effects.set(index, { deps, cleanup: effect() });
    });
  };
  const useLayoutEffect = (effect, deps) => {
    layoutSlots.add(hook);
    useEffect(effect, deps);
  };
  const node = (type, props, key) => ({ type, props, key });
  const query = () => ({ queryKey: [] });
  const accountRows = [{ id: 'checking', name: 'Checking', owner_user_id: accountOwner, visibility,
    type: 'depository', is_manual: moveTarget, currency: initial.transaction.currency, updated_at: 'source-revision', ...bank.account }];
  if (pair.account) accountRows.push(pair.account);
  if (moveTarget) accountRows.push({ id: 'wallet', name: 'Wallet', owner_user_id: accountOwner, visibility: 'private',
    type: 'depository', is_manual: true, currency: initial.transaction.currency, updated_at: 'destination-revision' });
  const targets = moveTarget ? [{ source_id: 'checking', source_revision: 'source-revision',
    destination_id: 'wallet', destination_revision: 'destination-revision', review_generation: 0 }] : [];
  let latest = initial;
  let committedMove;
  let delayedMove;
  let editorQuery;
  let lastEditorRead;
  let activeEditorRead;
  const editorResult = () => ({
    isSuccess: !unavailable, isError: unavailable, isFetchedAfterMount: true, ...moveRead.editor,
    data: unavailable ? undefined : latest, refetch: ({ cancelRefetch = true } = {}) => {
      if (activeEditorRead) {
        if (!cancelRefetch || unavailable) return activeEditorRead.promise;
        activeEditorRead.controller.abort();
      }
      const read = { controller: new AbortController() };
      activeEditorRead = read;
      read.promise = (async () => {
        saveCheck.reads = (saveCheck.reads ?? 0) + 1;
        if (saveCheck.readError) return { isError: true };
        if (saveCheck.wait) await saveCheck.wait();
        if (read.controller.signal.aborted) return { isError: true };
        if (unavailable) return editorResult();
        try {
          const snapshot = await editorQuery({ signal: read.controller.signal });
          if (read.controller.signal.aborted) return { isError: true };
          latest = snapshot;
          if (latest === committedMove) committedMove = undefined;
          return editorResult();
        } catch {
          return { isError: true };
        }
      })().finally(() => {
        if (activeEditorRead === read) activeEditorRead = undefined;
      });
      lastEditorRead = read.promise;
      return lastEditorRead;
    },
  });
  const bankRead = (options) => {
    bank.query = options;
    const [, , , field] = options.queryKey;
    const data = !options.enabled || bank.unavailable ? null : {
      field, transactionId: latest.transaction.id, transactionRevision: latest.transaction.updated_at,
      observationRevision: 'bank-revision', baseline: latest,
      ...(field === 'date' ? { savedDate: latest.transaction.date, bankDate: '2026-11-30' } :
        { savedAmountCents: latest.transaction.amount_cents, bankAmountCents: -1123, currency: 'USD' }),
    };
    return { data, isSuccess: true, refetch: () => { bank.retried = true; }, ...bank.read };
  };
  const navigation = {
    isFocused: () => focused,
    dispatch: (action) => dispatched.push(action),
    setParams: (change) => Object.assign(params, change),
    addListener: (event, listener) => {
      assert.equal(event, 'blur');
      blurListeners.add(listener);
      return () => blurListeners.delete(listener);
    },
  };
  const replace = (href) => {
    replaced.push(href);
    pair.routeFocus?.navigate(href);
  };
  const modules = {
    react: { useState, useEffect, useLayoutEffect, useRef: (current) => useState(() => ({ current }))[0], useCallback: (fn) => fn,
      useId: () => 'editor-focus',
      useSyncExternalStore: (_, read) => read() },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: platform }, Keyboard: { dismiss() { keyboardDismissed.push(true); } }, Pressable: 'Pressable',
      Text: 'Text', View: 'View', ScrollView: 'ScrollView',
      AccessibilityInfo: { sendAccessibilityEvent: (control) => focusedControls.push(control) },
      BackHandler: { addEventListener: () => ({ remove() {} }) } },
    'react-native-safe-area-context': { useSafeAreaInsets: () => insets },
    'expo-router': { useRouter: () => ({ replace }), useNavigation: () => navigation, usePathname: () => '/transaction/transaction',
      useLocalSearchParams: () => ({ id: initial.transaction.id, focus: params.focus, activityEdit }),
      useIsFocused: () => focused, useRoute: () => ({ key: 'transaction' }), useFocusEffect: (effect) => useEffect(effect, [effect]) },
    'expo-crypto': { randomUUID: () => 'fixed-removal-id' },
    'expo-router/react-navigation': { usePreventRemove: (guarded, callback) => useEffect(() => {
      removeGuard = guarded ? callback : undefined;
      return () => { removeGuard = undefined; };
    }, [guarded, callback]) },
    '@tanstack/react-query': {
      onlineManager: { isOnline: () => !bank.offline },
      useQuery: (options) => { const { queryKey } = options;
        if (queryKey[1] === 'category-suggestion') {
          saveCheck.suggestionEnabled = options.enabled;
          return { data: saveCheck.suggestion, isSuccess: true, ...saveCheck.suggestionRead };
        }
        if (queryKey[1] === 'editor') {
          editorQuery = options.queryFn;
          return editorResult();
        }
        return queryKey[0] === 'bank-restore-preview' ? bankRead(options)
        : queryKey[0] === 'manual-description-review' ? {
          isSuccess: true, data: manualDescription.preview, ...manualDescription.read,
          refetch: async () => { manualDescription.retried = true; },
        }
        : queryKey[1] === 'detail' ? { isSuccess: true, data: pair.transaction, ...pair.status }
        : queryKey[0] === 'transfer-removal-preview' ? { isSuccess: true, data: pair.removalPreview, ...pair.removalRead }
        : ({ isSuccess: true, ...(queryKey[0] === 'categories' ? categoryStatus : {}),
          ...(queryKey[0] === 'category-tree' ? treeStatus : {}),
          ...(queryKey[0] === 'transaction-removal-preview' ? previewStatus : {}),
          ...(['accounts', 'transaction-move-preview'].includes(queryKey[0]) ? {
            isFetchedAfterMount: true, ...moveRead[queryKey[0]],
            refetch: async () => { moveRead.refresh?.(queryKey[0], accountRows, targets); },
          } : {}),
          data: queryKey[0] === 'accounts' ? accountRows
          : queryKey[0] === 'profile' && pair.profile ? pair.profile
          : queryKey[0] === 'categories' ? categoryGroups.flatMap(({ categories }) => categories)
          : queryKey[0] === 'category-tree' ? categoryGroups
          : queryKey[0] === 'transaction-move-preview' ? targets
          : queryKey[0] === 'transaction-removal-preview' ? {
            rows: [{ id: initial.transaction.id, updated_at: initial.transaction.updated_at }],
            undoAccountRevision: canUndoRemoval ? 'account-revision' : null, ...preview,
          } : [] });
      },
      useQueryClient: () => ({
        getQueryState: (key) => {
          const editor = key[1] === 'editor';
          const suggestion = key[1] === 'category-suggestion';
          const category = key[0] === 'categories';
          const state = suggestion ? saveCheck.suggestionRead : category ? categoryStatus : moveRead[editor ? 'editor' : key[0]];
          const data = suggestion ? saveCheck.suggestion : category ? categoryGroups.flatMap(({ categories }) => categories)
            : key[0] === 'accounts' ? accountRows : key[0] === 'transaction-move-preview' ? targets : latest;
          return { status: state?.isError || (editor && unavailable) ? 'error' : 'success',
            fetchStatus: state?.isPaused ? 'paused' : state?.isFetching ? 'fetching' : 'idle', data, isInvalidated: state?.isInvalidated };
        },
        getQueryData: (key) => key[0] === 'accounts' ? accountRows : latest, cancelQueries: async ({ queryKey }) => {
          saveCheck.canceled = (saveCheck.canceled ?? 0) + 1;
          if (queryKey[1] === 'editor' && activeEditorRead) {
            activeEditorRead.controller.abort();
            activeEditorRead = undefined;
          }
          await saveCheck.cancelWait;
        },
        setQueryData(key, value) { cacheWrites.push({ key, value }); }, invalidateQueries: async (filters) => {
          invalidations.push(filters);
          bank.invalidations = (bank.invalidations ?? 0) + 1;
        },
      }),
      useMutation: (options) => {
        const index = mutationIndex++;
        if (options.meta?.refreshOnError) bank.refreshOnError = true;
        if (index === 0) return {
          ...mutations[index],
          reset() { mutations[index] = {}; },
          mutate(request) {
            saves.push(request);
            if (saveCheck.deferFocus) mutations[index] = { isPending: true };
            saveRequest = async ({ error, committed = !error, savedFields } = {}) => {
              if (committed) latest = { ...latest, transaction: { ...latest.transaction, ...request.patch,
                ...savedFields, updated_at: `edited-${saves.length}` } };
              if (error) {
                mutations[index] = { error };
                await options.onError?.(error, request);
              } else {
                await options.onSuccess(latest, request);
                if (saveCheck.deferFocus) mutations[index] = { isPending: false };
              }
              options.onSettled();
            };
          },
        };
        return {
          ...mutations[index],
          reset() { mutations[index] = {}; },
          mutate(variables) {
            mutations[index] = { isPending: true, variables };
            pendingAction = (async () => {
              let failure = null;
              try {
                const result = await options.mutationFn(variables);
                await options.onSuccess?.(result, variables);
                mutations[index] = { isSuccess: true, data: result, variables };
              } catch (error) {
                failure = error;
                await options.onError?.(error, variables);
                mutations[index] = { isError: true, error, variables };
              } finally {
                options.onSettled?.(mutations[index].data, failure, variables);
              }
            })();
          },
        };
      },
    },
    '@mintea/core': { ...accounts, ...editor, manualAccountRuleSource, BUDGET_CURRENCY: 'USD', isValidIsoDate, formatFullDate: (date) => date, formatMoney, canCalculateReceiptItems: () => receiptScan,
      accountsQuery: () => ({ queryKey: ['accounts'] }), categoriesQuery: () => ({ queryKey: ['categories'] }),
      categoryTreeQuery: () => ({ queryKey: ['category-tree'] }), profileQuery: () => ({ queryKey: ['profile'] }),
      tagsQuery: query, transactionQuery: (_client, id) => ({ queryKey: ['transactions', 'detail', id] }), transferCandidatesQuery: query,
      fetchTransactionEditorSnapshot: async (_client, _id, signal) => {
        const snapshot = saveCheck.readFromServer?.(latest) ?? committedMove ?? latest;
        if (moveRead.editorWait) await moveRead.editorWait(signal);
        if (moveRead.editorFailure) throw new Error('Could not read the editor');
        return snapshot;
      },
      fetchPlaidRestorePreview: async (_client, field, baseline, signal) => ({ field, baseline, signal }),
      restorePlaidField: async (_client, input) => {
        restores.push(input);
        if (bank.restoreWait) await bank.restoreWait;
        if (bank.fail) throw bank.fail;
        latest = { ...latest, transaction: { ...latest.transaction, updated_at: 'restored-' + restores.length,
          ...(input.field === 'amount' ? { amount_cents: input.bankAmountCents, amount_overridden: false }
            : { date: input.bankDate, date_overridden: false }) } };
        if (bank.lostResponse) throw new Error('Raw storage error');
        return latest;
      },
      replaceManualDescription: async (_client, input) => {
        descriptionWrites.push(input);
        if (manualDescription.error) throw manualDescription.error;
        latest = { ...latest, transaction: { ...latest.transaction, updated_at: 'replacement-revision',
          description: input.description, original_description: input.description } };
        if (manualDescription.lostResponse && descriptionWrites.length === 1) throw new Error('Private transport error');
      },
      applyReviewedTransactionAction: async (_client, id) => {
        removals.push({ id });
        if (legacyRemovalError) throw legacyRemovalError;
        if (legacyRemovalCommitted) unavailable = true;
        if (loseRemovalResponse) throw new Error('Connection lost');
      },
      removeReviewedManualTransfer: async (_client, id, request) => {
        transferRemovals.push({ id, ...request });
        unavailable = true;
        if (pair.lostRemoval && transferRemovals.length === 1) throw new Error('Connection lost');
      },
      removeManualTransactionWithUndo: async (_client, request) => {
        removals.push(request);
        unavailable = true;
        if (loseRemovalResponse && removals.length === 1) throw new Error('Connection lost');
        return { status: 'removed', expires_at: new Date(Date.now() + 600_000).toISOString() };
      },
      undoManualTransactionRemoval: async (_client, id, requestId) => {
        undos.push({ id, requestId });
        unavailable = false;
        if (loseUndoResponse) throw new Error('Connection lost');
      },
      prepareManualTransactionMove: async (_client, selection, signal) => {
        preparations.push({ selection, signal });
        const requestId = 'issued-' + preparations.length;
        await moveRead.prepare?.(signal);
        return { ...selection, requestId };
      },
      checkManualTransactionMove: async (_client, request) => {
        moveChecks.push(request);
        return await moveRead.checkOutcome?.() ?? (committedMove ? 'moved' : 'unconfirmed');
      },
      moveManualTransaction: async (_client, request, signal) => {
        moves.push(request);
        moveRead.observeSignal?.(signal);
        if (moveRead.writeWait) await moveRead.writeWait;
        const moved = { ...latest, transaction: { ...latest.transaction, account_id: request.target.destination_id,
          updated_at: 'moved-revision' } };
        if (moves.length === 1 && moveError) {
          if (moveCommitted) committedMove = moved;
          else delayedMove = moved;
          throw moveError;
        }
        if (moveRetryError) throw moveRetryError;
        committedMove = moved;
        return request.id;
      },
    },
    '../../lib/auth': { useAuth: () => ({ client: {}, sessionScope: bank.reader ?? reader, session: { user: { id: 'reader' } },
      isCurrentSession: () => currentSession }) },
    '../../lib/accountAccessBoundary': { useAccountAccess: () => ({
      managed: true, revision: editAccess.revision, monitor: {
        getSnapshot: () => editAccess, lastVerifiedHousehold: () => record.household_id,
      }, transactionMoveRecovery,
    }) },
    '../../lib/editedActivityOutcome': {
      deliverEditedActivity: (_cache, token, scope, entry, result, sourceAccountId, undo) =>
        editDeliveries.push({ token, scope, entry, result, sourceAccountId, undo }),
      updateEditedActivityRemoval: (_cache, scope, id, change) => editRemovals.push({ scope, id, change }),
    },
    '../../lib/accountDisambiguation': accountDisambiguation,
    '../../lib/categoryImpact': categoryImpact,
    '../../lib/useAccountDisambiguation': { useAccountDisambiguation: () => qualifiers },
    '../../lib/receiptFile': { canUseReceiptFiles: true },
    '../../lib/receiptScan': { receiptTextReader: { available: receiptScan } },
    '../../lib/breakpoints': { BREAKPOINTS: { lg: 1024 }, useBreakpoint: () => ({ width, fontScale }) },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/useDismiss': { useDismiss: () => () => { dismissed.push(true); } },
    '../../lib/useMotionAllowed': { useMotionAllowed: () => motionAllowed },
    '../../lib/routeModal': {
      useRouteModal: () => (...args) => opened.push(args),
      useReplaceRouteModal: () => (href) => {
        pair.routeFocus?.remember(href);
        replace(href);
      },
    },
    '../../lib/useReportingDate': { useReportingDate: () => '2026-12-21' },
    '../../lib/transactionEditorExit': { ...exit, editorBrowserEntry: () => exit.editorBrowserEntry(browser) },
    '../../lib/requestDeadline': deadlines,
    '../../lib/webSignInRecovery': webRecovery,
    '../../lib/nativeTabIntent': nativeTabIntent,
    '../../lib/formKeyboard': formKeyboard,
    '../../lib/modalRouteFocus': { focusReturnedControl },
    '../../components/transactionPresentation': { transactionCategoryLabel: (id, name) => id ? name ?? 'Category unavailable' : 'Uncategorized' },
  };
  const components = new Proxy({}, { get: (_, name) => name });
  const readerFocus = new URL('../apps/mintea/lib/useEvidenceFocus.ts', import.meta.url);
  const focusSource = ts.transpileModule(readFileSync(readerFocus, 'utf8'), {
    fileName: readerFocus.pathname, compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText;
  const evidence = {};
  modules['./modalRouteFocus'] = { focusReturnedControl({ opener, fallback }) {
    const element = opener ?? fallback();
    if (!element || webDocument.activeElement !== webDocument.body) return 'skip';
    focusedControls.push(element);
    webDocument.activeElement = element;
    return 'focused';
  } };
  const resolve = (id) => modules[id] ?? components;
  const startTimer = (callback) => { timers.add(callback); return callback; };
  const stopTimer = (callback) => timers.delete(callback);
  const nextFrame = (callback) => {
    if (!saveCheck.deferFocus) { callback(); return 1; }
    frames.set(++frameId, callback);
    return frameId;
  };
  const cancelFrame = (id) => frames.delete(id);
  new Function('require', 'exports', 'setTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'document', 'performance', focusSource)(
    resolve, evidence, startTimer, nextFrame, () => {}, webDocument, { now: () => elapsed },
  );
  modules['../../lib/useEvidenceFocus'] = evidence;
  const file = new URL('../apps/mintea/app/transaction/[id].tsx', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8') + '\nexport { TransactionDetail };', {
    fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  const browser = platform === 'web' ? {
    history: { state: null }, location: { pathname: '/transaction/transaction' }, addEventListener() {}, removeEventListener() {},
    navigation: Object.assign(new EventTarget(), { currentEntry: { index: 4 } }),
  } : undefined;
  new Function('require', 'exports', 'setTimeout', 'clearTimeout', 'requestAnimationFrame', 'cancelAnimationFrame', 'window', 'document', outputText)(
    resolve, exports, startTimer, stopTimer, nextFrame, cancelFrame, browser, webDocument,
  );
  return {
    dispatched,
    opened,
    replaced,
    removals,
    transferRemovals,
    undos,
    moves,
    preparations,
    moveChecks,
    restores,
    descriptionWrites,
    cacheWrites,
    invalidations,
    editDeliveries,
    editRemovals,
    saves,
    dismissed,
    keyboardDismissed,
    focusedControls,
    webDocument, webEvent, moveWebFocus, webControl: () => new WebControl(),
    paint() { for (const [id, callback] of [...frames]) { frames.delete(id); callback(); } },
    webControls,
    advanceClock(milliseconds) { elapsed += milliseconds; },
    accountRows,
    moveTargets: targets,
    finishAction: () => pendingAction,
    finishEditorRead: () => lastEditorRead,
    readEditor: () => editorResult().refetch(),
    commitLostMove() {
      assert.ok(delayedMove);
      committedMove = delayedMove;
      delayedMove = undefined;
    },
    setFocused(value) {
      if (focused && !value) [...blurListeners].forEach((listener) => listener());
      focused = value;
    },
    setEditAccess(next) { Object.assign(editAccess, next); },
    setSessionCurrent(value) { currentSession = value; },
    setMotionAllowed(value) { motionAllowed = value; },
    finishSave(result) { assert.ok(saveRequest); return saveRequest(result); },
    failEditorRead() { unavailable = true; },
    restoreAccess() { unavailable = false; },
    currentRecord() { return latest.transaction; },
    receiveRevision(changes) { latest = { ...latest, transaction: { ...latest.transaction, ...changes } }; },
    receiveContext(changes) { latest = { ...latest, context: { ...latest.context, ...changes } }; },
    back(action) { assert.ok(removeGuard); removeGuard({ data: { action } }); },
    browserBack() {
      const event = Object.assign(new Event('navigate', { cancelable: true }), {
        navigationType: 'traverse', destination: { index: 3, sameDocument: true },
      });
      return browser.navigation.dispatchEvent(event);
    },
    suspend() {
      for (const { cleanup } of effects.values()) cleanup?.();
      effects.clear();
    },
    suspendLayout() {
      for (const slot of layoutSlots) {
        effects.get(slot)?.cleanup?.();
        effects.delete(slot);
      }
    },
    expireTimers() {
      for (const timer of [...timers]) { timers.delete(timer); timer(); }
    },
    renderRoute() {
      hook = 0;
      return exports.default();
    },
    render({ id = initial.transaction.id } = {}) {
      hook = 0;
      mutationIndex = 0;
      commit = [];
      const tree = exports.TransactionDetail({ id, focus: params.focus, activityEdit });
      for (const effect of commit) effect();
      const nodes = [];
      function walk(value) {
        if (Array.isArray(value)) { value.forEach(walk); return; }
        if (!value?.props) return;
        nodes.push(value);
        walk(value.props.children);
      }
      walk(tree);
      return (type, label) => nodes.find((value) => (value.type === type || value.type?.name === type) &&
        (typeof label === 'function' ? label(value.props) : label === undefined || value.props.label === label))?.props;
    },
  };
}

test('transaction details offers rule setup only from an eligible saved private manual entry', () => {
  const inputs = {
    record: { household_id: 'home', original_description: 'IMPORT MARKET' },
    bank: { account: { household_id: 'home', is_manual: true } },
    pair: { profile: { id: 'reader', household_id: 'home', timezone: 'UTC' } },
  };
  const screen = transactionScreen(inputs);
  screen.render();
  const author = screen.render()('ManualAccountRuleAction');
  assert.equal(author.source.description, 'IMPORT MARKET');
  assert.equal(author.disabled, false);
  assert.equal(author.canContinue(), true);
  screen.render()('Field', 'Description').onChangeText('Changed draft');
  assert.equal(screen.render()('ManualAccountRuleAction').disabled, true);
  assert.equal(author.canContinue(), false);
  const family = transactionScreen({ ...inputs, visibility: 'family' });
  family.render();
  assert.equal(family.render()('ManualAccountRuleAction'), undefined);
});

test('transaction details advises only for an unclassified, reportable source-marked transfer', () => {
  const uncategorized = { id: 'uncategorized', name: 'Uncategorized', system_key: 'uncategorized' };
  const transport = { id: 'transport', name: 'Transport', system_key: null };
  const transfer = { id: 'transfer', name: 'Transfer', system_key: 'transfer' };
  const categoryGroups = [{ type: 'expense', categories: [uncategorized, transport] }, { type: 'transfer', categories: [transfer] }];
  for (const [record, show] of [
    [{}, true], [{ category_id: 'uncategorized' }, true],
    [{ source_transfer: false }, false], [{ category_id: 'transport' }, false], [{ category_id: 'transfer' }, false],
    [{ is_hidden: true }, false], [{ is_pending: true }, false], [{ deleted_at: 'deleted' }, false],
    [{ parent_id: 'parent' }, false], [{ has_splits: true }, false], [{ transfer_pair_id: 'pair' }, false],
  ]) {
    const screen = transactionScreen({ record: { source_transfer: true, ...record }, categoryGroups });
    screen.render();
    const guidance = screen.render()('Text', ({ children }) =>
      typeof children === 'string' && children.includes('The import marked this entry as a transfer'));
    assert.equal(!!guidance, show, JSON.stringify(record));
    if (show) assert.match(guidance.children, /income or spending.*choose a transfer category.*Match transfer in Actions/);
    assert.deepEqual(screen.saves, []);
  }
});

test('enlarged editor text keeps both sections and date controls inside the form', () => {
  for (const platform of ['web', 'android']) {
    const screen = transactionScreen({ platform, width: 320, fontScale: platform === 'web' ? 1 : 2 });
    screen.render();
    const ordinary = screen.render();
    if (platform === 'web') {
      assert.equal(ordinary('SegmentedControl').compact, false);
      ordinary('View', ({ className }) => className === 'absolute h-px w-4 opacity-0').onLayout({ nativeEvent: { layout: { width: 32 } } });
    }
    const enlarged = screen.render();
    const sections = enlarged('SegmentedControl');
    assert.equal(sections.className, 'w-full min-w-0');
    assert.equal(sections.columns, 2);
    assert.equal(sections.compact, true);
    assert.deepEqual(sections.options.map(({ label }) => label), ['Details', 'Actions']);
    assert.equal(enlarged('SegmentedControl', ({ value }) => value === 'out').columns, 1);
    assert.equal(enlarged('BillDateInput', 'Transaction date').compact, true);
    sections.onChange('actions');
    assert.equal(screen.render()('SegmentedControl').value, 'actions');
  }
});

test('Android reserves the bottom navigation inset outside the editor viewport and leaves the right inset to Screen', () => {
  const insets = { left: 20, right: 10, top: 24, bottom: 42 };
  const screen = transactionScreen({ platform: 'android', insets });
  screen.render();
  let get = screen.render();
  const scroll = get('ScrollView');
  const editor = get('Screen').children[0];
  assert.equal(editor.props.className, 'flex-1');
  assert.deepEqual(editor.props.style, { paddingLeft: 20, paddingBottom: 42 });
  assert.equal(editor.props.children.props.children[1].props, scroll);
  assert.equal(scroll.contentContainerStyle, undefined);
  assert.match(scroll.contentContainerClassName, /\bpb-16\b/);
  assert.notEqual(scroll.scrollsChildToFocus, false);
  assert.equal(scroll.keyboardShouldPersistTaps, 'handled');
  assert.equal(scroll.keyboardDismissMode, 'on-drag');
  assert.equal(scroll.automaticallyAdjustKeyboardInsets, false);

  insets.bottom = 0;
  get = screen.render();
  assert.equal(get('Screen').children[0].props.style.paddingBottom, 0);
});

test('iOS keeps automatic keyboard insets and web keeps its existing scroll spacing', () => {
  for (const [platform, bottom, outerPadding, contentPadding, keyboardDismissMode] of [
    ['ios', 34, { paddingLeft: 20 }, { paddingBottom: 64 }, 'interactive'],
    ['ios', 56, { paddingLeft: 20 }, { paddingBottom: 80 }, 'interactive'],
    ['web', 56, undefined, undefined, 'none'],
  ]) {
    const screen = transactionScreen({ platform, insets: { left: 20, right: 10, top: 24, bottom } });
    screen.render();
    const get = screen.render();
    assert.deepEqual(get('Screen').children[0].props.style, outerPadding);
    const scroll = get('ScrollView');
    assert.deepEqual(scroll.contentContainerStyle, contentPadding);
    assert.match(scroll.contentContainerClassName, /\bpb-16\b/);
    assert.equal(scroll.keyboardShouldPersistTaps, 'handled');
    assert.equal(scroll.keyboardDismissMode, keyboardDismissMode);
    assert.equal(scroll.automaticallyAdjustKeyboardInsets, platform === 'ios');
  }
});

test('an invalid edit from Actions reveals the Details errors at the top', () => {
  const screen = transactionScreen();
  screen.render();
  let get = screen.render();
  const scrolls = [];
  get('ScrollView').ref.current = { scrollTo: (options) => scrolls.push(options) };
  get('Field', 'Description').onChangeText('');
  get('SegmentedControl').onChange('actions');
  get = screen.render();
  assert.equal(get('Field', 'Description'), undefined);

  get('TransactionFormHeader').onSave();
  assert.deepEqual(screen.keyboardDismissed, []);
  assert.deepEqual(scrolls, []);
  get = screen.render();
  assert.equal(get('Field', 'Description').error, 'Enter a description.');
  const firstVisible = get('ScrollView').children.find(Boolean);
  assert.equal(firstVisible.props.accessibilityRole, 'alert');
  assert.deepEqual(scrolls, [{ y: 0, animated: false }]);
});

test('a delayed edit save uses the motion preference at completion', async () => {
  const screen = transactionScreen();
  screen.setMotionAllowed(true);
  screen.render();
  let get = screen.render();
  const scrolls = [];
  get('ScrollView').ref.current = { scrollTo: (options) => scrolls.push(options) };
  get('Field', 'Description').onChangeText('Edited description');
  get = screen.render();
  get('TransactionFormHeader').onSave();
  const save = screen.finishSave();
  screen.setMotionAllowed(false);
  screen.render();
  await save;
  assert.deepEqual(scrolls, [{ y: 0, animated: false }]);
});

function amountSaveForFocus(platform = 'web') {
  const screen = transactionScreen({ platform, width: 320, saveCheck: { deferFocus: true }, record: { amount_cents: -900 } });
  screen.render();
  screen.render()('Field', 'Amount (USD)').onChangeText('9.50');
  const header = screen.render()('TransactionFormHeader');
  const opener = screen.webControl();
  header.saveRef.current = opener;
  return { screen, header, opener };
}

test('settled Save and Undo focus their confirmation at small widths on web, iOS and Android', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const { screen, header, opener } = amountSaveForFocus(platform);
    screen.moveWebFocus(opener);
    header.onSave();
    assert.deepEqual(screen.saves[0].patch, { amount_cents: -950 });
    assert.equal(screen.render()('TransactionFormHeader').busy, true);
    screen.paint();
    assert.deepEqual(screen.focusedControls, []);
    // The browser can drop focus as soon as Save becomes disabled.
    if (platform === 'web') screen.moveWebFocus(screen.webDocument.body);
    await screen.finishSave();
    let view = screen.render();
    const saved = screen.webControl();
    view('Text', ({ children }) => children === 'Transaction saved.').ref.current = saved;
    screen.paint();
    assert.deepEqual(screen.focusedControls, [saved], platform);

    const undo = view('Button', 'Undo last save');
    const undoOpener = screen.webControl();
    undo.ref.current = undoOpener;
    screen.moveWebFocus(undoOpener);
    undo.onPress();
    assert.equal(screen.saves[1].patch.amount_cents, -900);
    await screen.finishSave();
    // Some browsers keep an inactive control focused until the editor replaces it.
    undoOpener.disabled = true;
    view = screen.render();
    const restored = screen.webControl();
    view('Text', ({ children }) => children === 'Previous transaction values restored.').ref.current = restored;
    screen.paint();
    assert.deepEqual(screen.focusedControls, [saved, restored], platform);
    assert.equal(view('Button', 'Undo last save'), undefined);
    assert.equal(view('Field', 'Amount (USD)').value, '9.00');
    assert.deepEqual(screen.replaced, []);
  }
});

test('shortcut Save preserves its field and a resumed interaction cancels pending focus', async () => {
  for (const interruption of ['shortcut', 'focus changed', 'wheel', 'hidden', 'blur', 'session', 'reader revision', 'transaction', 'stale result', 'new draft']) {
    const { screen, header, opener } = amountSaveForFocus();
    const input = screen.webControl();
    screen.moveWebFocus(interruption === 'shortcut' ? input : opener);
    header.onSave();
    if (interruption === 'focus changed') screen.moveWebFocus(input);
    if (interruption === 'wheel') screen.webEvent('wheel', opener);
    if (interruption === 'hidden') screen.webEvent('visibilitychange', screen.webDocument);
    if (interruption === 'blur') { screen.setFocused(false); screen.setFocused(true); }
    if (interruption === 'session') screen.setSessionCurrent(false);
    if (interruption === 'reader revision') screen.setEditAccess({ revision: 4 });
    if (interruption === 'transaction') screen.render({ id: 'different-transaction' });
    await screen.finishSave();
    if (interruption === 'stale result') screen.receiveRevision({ updated_at: 'different-write' });
    if (interruption === 'new draft') screen.render()('Field', 'Description').onChangeText('Another edit');
    const status = screen.render()('Text', ({ children }) => children === 'Transaction saved.');
    if (status) status.ref.current = screen.webControl();
    if (interruption !== 'shortcut') screen.moveWebFocus(screen.webDocument.body);
    screen.paint();
    assert.deepEqual(screen.focusedControls, [], interruption);
    if (interruption === 'shortcut') assert.equal(screen.webDocument.activeElement, input);
  }
});

test('a failed Save focuses the current recovery control when the editor still owns focus', async () => {
  for (const failure of ['stale', 'ambiguous', 'resumed']) {
    const { screen, header, opener } = amountSaveForFocus();
    screen.moveWebFocus(opener);
    header.onSave();
    if (failure === 'resumed') screen.moveWebFocus(screen.webControl());
    else screen.moveWebFocus(screen.webDocument.body);
    await screen.finishSave({ error: Object.assign(new Error('Could not save'), failure === 'stale' ? { code: '40001' } : {}) });
    const view = screen.render();
    const control = screen.webControl();
    if (failure === 'stale') view('Button', 'Review latest changes').ref.current = control;
    else view('ModalHeader', ({ title }) => title === 'Check this transaction').titleRef.current = control;
    screen.paint();
    assert.deepEqual(screen.focusedControls, failure === 'resumed' ? [] : [control], failure);
    assert.equal(view('Text', ({ children }) => children === 'Transaction saved.'), undefined);
  }
});

test('a manual correction returns the confirmed edit and its inverse to Activity', async () => {
  const screen = transactionScreen({ activityEdit: 'activity-origin',
    record: { household_id: 'home', currency: 'CAD', amount_overridden: false } });
  screen.render();
  screen.render()('Field', 'Amount (CAD)').onChangeText('13.24');
  screen.render()('TransactionFormHeader').onSave();
  assert.deepEqual(screen.saves[0].patch, { amount_cents: -1324 });
  assert.deepEqual(screen.keyboardDismissed, [true]);
  assert.deepEqual(screen.editDeliveries, []);
  await screen.finishSave();
  let receipt = screen.editDeliveries[0];
  assert.equal(receipt.token, 'activity-origin');
  assert.deepEqual({ viewerId: receipt.scope.viewerId, householdId: receipt.scope.householdId, revision: receipt.scope.revision },
    { viewerId: 'reader', householdId: 'home', revision: 3 });
  assert.equal(receipt.entry.currency, 'CAD');
  assert.equal(receipt.entry.amount_cents, -1324);
  assert.equal(receipt.result, 'updated');
  assert.deepEqual(receipt.undo, { updatedAt: 'edited-1', context: { audience_stamp: 'a'.repeat(64), tag_ids: [], rule_enabled: false },
    patch: { amount_cents: -1200, amount_overridden: false } });
  screen.render()('Button', 'Undo last save').onPress();
  await screen.finishSave();
  receipt = screen.editDeliveries[1];
  assert.equal(receipt.entry.amount_cents, -1200);
  assert.equal(receipt.result, 'undone');
  assert.equal(receipt.undo, undefined);

  screen.render()('Field', 'Amount (CAD)').onChangeText('11.10');
  screen.render()('TransactionFormHeader').onSave();
  screen.setEditAccess({ revision: 4 });
  await screen.finishSave();
  assert.equal(screen.editDeliveries.length, 2);
});

test('retrying a failed editor read preserves the draft and still checks the saved revision', async () => {
  for (const changed of [false, true]) {
    const waiting = Promise.withResolvers();
    const saveCheck = { wait: () => waiting.promise };
    const screen = transactionScreen({ saveCheck });
    screen.render();
    screen.render()('Field', 'Description').onChangeText('Receipt correction');
    screen.failEditorRead();
    const unavailable = screen.render();
    assert.equal(unavailable('Field', 'Description'), undefined);
    assert.match(unavailable('ErrorNotice').message, /Your edits are still here/);
    unavailable('ErrorNotice').onRetry();
    assert.equal(saveCheck.reads, 1);
    assert.equal(screen.render()('LedgerActionDialog'), undefined);
    assert.deepEqual(screen.saves, []);

    if (changed) screen.receiveRevision({ description: 'Corrected elsewhere', updated_at: 'elsewhere' });
    screen.restoreAccess();
    waiting.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    const form = screen.render();
    assert.equal(form('Field', 'Description').value, 'Receipt correction');
    assert.equal(form('TransactionFormHeader').disabled, changed);
    if (changed) {
      const notice = form('ErrorNotice', ({ message }) => /related records changed/.test(message));
      assert.ok(notice);
      form('Button', 'Review latest changes').onPress();
      assert.equal(screen.render()('LedgerActionDialog').title, 'Review latest transaction');
      await new Promise((resolve) => setImmediate(resolve));
    } else {
      form('TransactionFormHeader').onSave();
      assert.deepEqual(screen.saves[0].patch, { description: 'Receipt correction' });
    }
  }
});

test('a replacement sign-in remounts the detail editor even for the same user and entry', () => {
  const bank = {};
  const screen = transactionScreen({ bank });
  const before = screen.renderRoute().props.children.key;
  bank.reader = {};
  assert.equal(screen.renderRoute(), null);
  assert.notEqual(screen.renderRoute().props.children.key, before);
});

test('a late save does not publish a snapshot or Activity confirmation after losing its scope', async () => {
  for (const change of ['session', 'access']) {
    const waiting = Promise.withResolvers();
    const bank = {};
    const screen = transactionScreen({ bank, activityEdit: 'activity-origin', saveCheck: { cancelWait: waiting.promise } });
    screen.render();
    screen.render()('Field', 'Description').onChangeText('Correction');
    screen.render()('TransactionFormHeader').onSave();
    const finished = screen.finishSave();
    if (change === 'session') bank.reader = {};
    else screen.setEditAccess({ revision: 4 });
    screen.render();
    waiting.resolve();
    await finished;
    assert.deepEqual(screen.cacheWrites, []);
    assert.deepEqual(screen.editDeliveries, []);
    assert.equal(screen.render()('Text', ({ children }) => children === 'Transaction saved.'), undefined);
  }
});

test('an uncertain edit checks saved values without replaying or inferring success', async () => {
  const bank = {};
  const saveCheck = {};
  const screen = transactionScreen({ activityEdit: 'activity-origin', bank, saveCheck });
  screen.render();
  screen.render()('Field', 'Description').onChangeText('Edited description');
  const save = screen.render()('TransactionFormHeader').onSave;
  save();
  await screen.finishSave({ error: new Error('Private transport detail'), committed: true });
  let view = screen.render();
  assert.match(view('ErrorNotice').message, /couldn’t confirm this save/);
  assert.equal(view('Field', 'Description'), undefined);
  assert.equal(screen.editDeliveries.length, 0);
  assert.equal(bank.invalidations, 1);
  save();
  assert.equal(screen.saves.length, 1);

  view('Button', 'Check saved transaction').onPress();
  await new Promise((resolve) => setImmediate(resolve));
  view = screen.render();
  assert.equal(saveCheck.reads, 1);
  assert.equal(view('Field', 'Description'), undefined);
  assert.ok(view('Text', ({ children }) => children === 'Edited description'));
  view('Button', 'Use latest saved values').onPress();
  view = screen.render();
  assert.equal(view('Field', 'Description').value, 'Edited description');
  assert.ok(view('Text', ({ children }) => children === 'Latest saved values loaded. Review them before editing again.'));
  assert.equal(view('Button', 'Undo last save'), undefined);
  assert.equal(screen.editDeliveries.length, 0);
  assert.equal(screen.saves.length, 1);
});

test('saving merchants or tags with catalog or automation side effects offers no Undo', async () => {
  for (const change of ['new merchant', 'merchant from another account', 'new tag', 'existing tag']) {
    const screen = transactionScreen({ activityEdit: 'activity-origin', record: { household_id: 'home' } });
    screen.render();
    const view = screen.render();
    if (change === 'new merchant') view('MerchantPicker').onSelect({ id: null, name: 'New merchant' });
    else if (change === 'merchant from another account') view('MerchantPicker').onSelect({ id: 'shared-merchant' });
    else {
      const picker = view('TagPicker');
      picker.onChange([change === 'new tag' ? picker.onStageTag('New tag') : 'existing-tag']);
    }
    screen.render()('TransactionFormHeader').onSave();
    await screen.finishSave(change === 'merchant from another account' ? { savedFields: { merchant_id: 'local-merchant' } } : undefined);
    assert.equal(screen.editDeliveries[0].result, 'updated');
    assert.equal(screen.editDeliveries[0].undo, undefined, change);
    assert.equal(screen.render()('Button', 'Undo last save'), undefined, change);
  }
});

test('visibility, review, and rule changes have no single-edit Undo', async () => {
  for (const change of ['Hide from reports', 'Needs review', 'enable rule']) {
    const screen = transactionScreen({ activityEdit: 'activity-origin', visibility: 'family',
      record: { household_id: 'home', needs_review: true, plaid_transaction_id: 'bank', original_description: 'BANK PURCHASE', category_id: 'food' } });
    screen.render();
    screen.render()('SegmentedControl').onChange('actions');
    const view = screen.render();
    if (change === 'enable rule') view('TransactionAutomationCard').onToggle(true);
    else view('SettingRow', change).right.props.onValueChange(change === 'Hide from reports');
    screen.render()('TransactionFormHeader').onSave();
    await screen.finishSave();
    assert.equal(screen.editDeliveries[0].result, 'updated');
    assert.equal(screen.editDeliveries[0].undo, undefined, change);
    assert.equal(screen.render()('Button', 'Undo last save'), undefined, change);
  }
});

test('selecting an existing account merchant remains reversible', async () => {
  const screen = transactionScreen({ activityEdit: 'activity-origin', record: { household_id: 'home',
    merchant_id: 'previous-merchant', merchant_overridden: false } });
  screen.render();
  screen.render()('MerchantPicker').onSelect({ id: 'local-merchant' });
  screen.render()('TransactionFormHeader').onSave();
  await screen.finishSave();
  const inverse = { merchant_id: 'previous-merchant', merchant_overridden: false };
  assert.deepEqual(screen.editDeliveries[0].undo.patch, inverse);
  screen.render()('Button', 'Undo last save').onPress();
  assert.deepEqual(screen.saves[1].patch, inverse);
});

test('a coordinated transfer date can be undone when the original dates matched', async () => {
  for (const datesMatched of [true, false]) {
    const screen = transactionScreen({
      record: { household_id: 'home', transfer_pair_id: 'paired', date_overridden: false },
      context: { manually_recorded_pair: true, counterpart_updated_at: 'reviewed-pair' },
      pair: { transaction: { id: 'paired', date: datesMatched ? '2026-12-21' : '2026-12-20', updated_at: 'reviewed-pair' } },
    });
    screen.render();
    screen.render()('BillDateInput', 'Transaction date').onChange('2026-12-22');
    screen.render()('TransactionFormHeader').onSave();
    await screen.finishSave();
    const undo = screen.render()('Button', 'Undo last save');
    assert.equal(Boolean(undo), datesMatched);
    if (undo) {
      undo.onPress();
      assert.deepEqual(screen.saves[1].patch, { date: '2026-12-21', date_overridden: false });
    }
  }
});

test('a legacy description the save endpoint would trim is not advertised as reversible', async () => {
  const screen = transactionScreen({ activityEdit: 'activity-origin', record: { household_id: 'home', description: ' Bank description ' } });
  screen.render();
  screen.render()('Field', 'Description').onChangeText('New description');
  screen.render()('TransactionFormHeader').onSave();
  await screen.finishSave();
  assert.equal(screen.editDeliveries[0].undo, undefined);
  assert.equal(screen.render()('Button', 'Undo last save'), undefined);
});

test('a failed read-back keeps the check available and an unchanged revision keeps the draft', async () => {
  const saveCheck = { readError: true };
  const screen = transactionScreen({ activityEdit: 'activity-origin', saveCheck });
  screen.render();
  screen.render()('Field', 'Description').onChangeText('Retry this edit');
  screen.render()('TransactionFormHeader').onSave();
  await screen.finishSave({ error: new Error('Reply unavailable') });
  screen.render()('Button', 'Check saved transaction').onPress();
  await new Promise((resolve) => setImmediate(resolve));
  let view = screen.render();
  assert.ok(view('ErrorNotice', ({ message }) => /Your edits are still here/.test(message)));
  assert.ok(view('Button', 'Check again'));
  assert.equal(view('TransactionFormHeader'), undefined);
  view('Button', 'Keep draft as is').onPress();
  screen.render();
  screen.back({ type: 'GO_BACK' });
  view = screen.render();
  assert.equal(view('LedgerActionDialog').title, 'Close without checking?');
  view('Button', 'Keep editing').onPress();

  saveCheck.readError = false;
  screen.render()('Button', 'Check saved transaction').onPress();
  await new Promise((resolve) => setImmediate(resolve));
  view = screen.render();
  assert.equal(saveCheck.reads, 2);
  assert.equal(view('Field', 'Description').value, 'Retry this edit');
  assert.ok(view('Text', ({ children }) => String(children).startsWith('The saved transaction is unchanged.')));
  assert.equal(screen.saves.length, 1);
  assert.equal(screen.editDeliveries.length, 0);
  view('TransactionFormHeader').onSave();
  await screen.finishSave();
  assert.equal(screen.saves.length, 2);
  assert.equal(screen.editDeliveries[0].result, 'updated');
});

test('a stale server rejection blocks retrying the old save and offers a draft review', async () => {
  const screen = transactionScreen();
  screen.render();
  screen.render()('Field', 'Description').onChangeText('Edited description');
  const submit = screen.render()('TransactionFormHeader').onSave;
  submit();
  await screen.finishSave({ error: Object.assign(new Error('Transaction changed'), { code: '40001' }) });
  const view = screen.render();
  assert.equal(view('Field', 'Description').value, 'Edited description');
  assert.equal(view('Button', 'Check saved transaction'), undefined);
  assert.equal(view('TransactionFormHeader').disabled, true);
  submit();
  assert.equal(screen.saves.length, 1);
  screen.receiveRevision({ notes: 'Saved elsewhere', updated_at: 'newer-revision' });
  view('Button', 'Review latest changes').onPress();
  assert.equal(screen.render()('LedgerActionDialog').title, 'Review latest transaction');
  await new Promise((resolve) => setImmediate(resolve));
  screen.render()('Button', 'Use latest and keep edits').onPress();
  const updated = screen.render();
  assert.equal(updated('Field', 'Description').value, 'Edited description');
  assert.equal(updated('Field', 'Memo').value, 'Saved elsewhere');
  assert.equal(screen.saves.length, 1);
});

test('a save check cannot publish values after the account access revision changes', async () => {
  const waiting = Promise.withResolvers();
  const saveCheck = { wait: () => waiting.promise };
  const screen = transactionScreen({ activityEdit: 'activity-origin', saveCheck });
  screen.render();
  screen.render()('Field', 'Description').onChangeText('Edited description');
  screen.render()('TransactionFormHeader').onSave();
  await screen.finishSave({ error: new Error('Reply unavailable'), committed: true });
  screen.render()('Button', 'Check saved transaction').onPress();
  assert.equal(saveCheck.reads, 1);
  screen.setEditAccess({ revision: 4 });
  screen.render();
  waiting.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(screen.render()('Field', 'Description'), undefined);
  assert.deepEqual(screen.editDeliveries, []);
  assert.deepEqual(screen.cacheWrites, []);
});

async function reviewLatestDraft(screen, label = 'Review latest changes') {
  screen.render()('Button', label).onPress();
  await new Promise((resolve) => setImmediate(resolve));
  return screen.render();
}

test('a private draft cannot carry text or staged tags into a changed account audience', async () => {
  const screen = transactionScreen();
  screen.render();
  screen.render()('Field', 'Memo').onChangeText('Private memo');
  screen.render()('Field', 'Description').onChangeText('Private draft');
  screen.render()('EditorChoice', 'Tags').onPress();
  const stagedId = screen.render()('TagPicker').onStageTag('Gift');
  screen.render()('TagPicker').onChange([stagedId]);
  screen.render()('TagPicker').onClose();
  screen.receiveContext({ audience_stamp: 'b'.repeat(64) });
  const old = screen.render();
  assert.equal(old('TransactionFormHeader').disabled, true);
  old('TransactionFormHeader').onSave();
  assert.equal(screen.saves.length, 0);
  const first = await reviewLatestDraft(screen);
  assert.ok(first('Text', ({ children }) => String(children).includes('Account access changed')));
  assert.equal(first('Button', 'Use latest and keep edits'), undefined);
  first('Button', 'Keep draft as is').onPress();
  assert.equal(screen.render()('Field', 'Memo').value, 'Private memo');
  const second = await reviewLatestDraft(screen);
  second('Button', 'Use latest saved values').onPress();
  const current = screen.render();
  assert.equal(current('Field', 'Description').value, 'Original');
  assert.equal(current('Field', 'Memo').value, '');
  assert.deepEqual(current('TagPicker').selected, []);
  assert.equal(screen.saves.length, 0);
});

test('a snapshot without reviewed access cannot save or reverse until it is refreshed', async () => {
  const screen = transactionScreen({ context: { audience_stamp: undefined } });
  screen.render();
  const first = screen.render();
  first('Field', 'Memo').onChangeText('Pending');
  const blocked = screen.render();
  assert.equal(blocked('TransactionFormHeader').disabled, true);
  blocked('TransactionFormHeader').onSave();
  assert.equal(screen.saves.length, 0);
  screen.receiveContext({ audience_stamp: 'a'.repeat(64) });
  const review = await reviewLatestDraft(screen);
  review('Button', 'Use latest saved values').onPress();
  screen.render()('Field', 'Memo').onChangeText('Reviewed');
  screen.render()('TransactionFormHeader').onSave();
  assert.equal(screen.saves.length, 1);
  assert.deepEqual(screen.saves[0].patch, { notes: 'Reviewed' });
});

test('a stopped review leaves the draft intact and the old reply cannot dismiss a second review', async () => {
  for (const exit of ['stop', 'close', 'browser']) {
    const first = Promise.withResolvers();
    const second = Promise.withResolvers();
    const saveCheck = { wait: () => first.promise };
    const screen = transactionScreen({ platform: exit === 'browser' ? 'web' : 'android', saveCheck });
    screen.render();
    screen.render()('Field', 'Memo').onChangeText('Travel receipt');
    screen.receiveRevision({ description: 'Fresh description', updated_at: 'saved' });
    screen.render()('Button', 'Review latest changes').onPress();
    const pending = screen.render();
    assert.ok(pending('Button', 'Stop checking'));
    if (exit === 'stop') pending('Button', 'Stop checking').onPress();
    if (exit === 'close') pending('LedgerActionDialog').onClose();
    if (exit === 'browser') assert.equal(screen.browserBack(), false);
    assert.equal(screen.render()('LedgerActionDialog'), undefined, exit);
    assert.equal(screen.render()('Field', 'Memo').value, 'Travel receipt');
    assert.equal(saveCheck.canceled, 1);
    saveCheck.wait = () => second.promise;
    screen.render()('Button', 'Review latest changes').onPress();
    first.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    assert.ok(screen.render()('Button', 'Stop checking'));
    second.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    screen.render()('Button', 'Use latest and keep edits').onPress();
    assert.equal(screen.render()('Field', 'Memo').value, 'Travel receipt');
    assert.equal(screen.render()('Field', 'Description').value, 'Fresh description');
    assert.deepEqual(screen.saves, []);
  }
});

test('stopping a read after an uncertain write preserves the check without enabling another save', async () => {
  const waiting = Promise.withResolvers();
  const screen = transactionScreen({ saveCheck: { wait: () => waiting.promise } });
  screen.render();
  screen.render()('Field', 'Memo').onChangeText('Travel receipt');
  screen.render()('TransactionFormHeader').onSave();
  await screen.finishSave({ error: new Error('Lost reply'), committed: true });
  screen.render()('Button', 'Check saved transaction').onPress();
  screen.render()('Button', 'Stop checking').onPress();
  waiting.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  const view = screen.render();
  assert.equal(view('TransactionFormHeader'), undefined);
  assert.ok(view('Button', 'Check saved transaction'));
  assert.equal(screen.saves.length, 1);
});

const reviewCategory = { id: 'food', name: 'Food', household_id: 'home', updated_at: '2026-12-21T00:00:00Z' };
const plaidSuggestion = { category_id: reviewCategory.id, category_name: reviewCategory.name, category_updated_at: reviewCategory.updated_at,
  correction_count: 3, source: 'plaid', review_stamp: 'b'.repeat(64) };
const eligibleForSuggestion = { household_id: 'home', plaid_transaction_id: 'purchase', merchant_id: 'market',
  original_description: 'Card charge', needs_review: true };

function suggestionScreen(overrides = {}) {
  return transactionScreen({ record: eligibleForSuggestion, categoryGroups: [{ categories: [reviewCategory] }],
    bank: { account: { household_id: 'home' } }, saveCheck: { suggestion: plaidSuggestion }, ...overrides });
}

test('a reviewed suggestion remains an explicit category-only save and Undo discards the proof', async () => {
  const screen = suggestionScreen();
  screen.render();
  screen.render()('Button', 'Use suggested category').onPress();
  assert.equal(screen.saves.length, 0);
  const draft = screen.render();
  assert.equal(draft('EditorChoice', 'Category').value, 'Food');
  draft('TransactionFormHeader').onSave();
  assert.deepEqual(screen.saves[0].patch, { category_id: 'food', category_suggestion_count: 3,
    category_suggestion_stamp: plaidSuggestion.review_stamp });
  await screen.finishSave();
  screen.render()('Button', 'Undo last save').onPress();
  assert.deepEqual(screen.saves[1].patch, { category_id: null, category_overridden: undefined });
  assert.equal(screen.saves[1].reverse, true);
});

test('choosing a suggestion moves focus to Category without interrupting another selection', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const screen = suggestionScreen({ platform, saveCheck: { suggestion: plaidSuggestion, deferFocus: true } });
    screen.render();
    const before = screen.render();
    const category = screen.webControl();
    before('EditorChoice', 'Category').buttonRef.current = category;
    screen.moveWebFocus(screen.webControl());
    before('Button', 'Use suggested category').onPress();
    assert.equal(screen.render()('EditorChoice', 'Category').value, 'Food');
    screen.paint();
    assert.deepEqual(screen.focusedControls, [category], platform);
  }

  const screen = suggestionScreen({ platform: 'web', saveCheck: { suggestion: plaidSuggestion, deferFocus: true } });
  screen.render();
  const before = screen.render();
  before('EditorChoice', 'Category').buttonRef.current = screen.webControl();
  screen.moveWebFocus(screen.webControl());
  before('Button', 'Use suggested category').onPress();
  screen.render();
  const other = screen.webControl();
  screen.moveWebFocus(other);
  screen.paint();
  assert.equal(screen.webDocument.activeElement, other);
  assert.deepEqual(screen.focusedControls, []);
});

test('suggestions stay out of manual, stale, conflicting, and unverified views', () => {
  for (const overrides of [
    { record: { ...eligibleForSuggestion, plaid_transaction_id: null } },
    { visibility: 'family' },
    { saveCheck: { suggestion: null } },
    { saveCheck: { suggestion: { ...plaidSuggestion, source: 'apple-card' } } },
    { categoryGroups: [{ categories: [{ ...reviewCategory, updated_at: 'different revision' }] }] },
    { categoryGroups: [{ categories: [{ ...reviewCategory, name: 'Renamed' }] }] },
    { categoryStatus: { isFetching: true } },
    { moveRead: { accounts: { isFetching: true } } },
  ]) {
    const saveCheck = overrides.saveCheck ?? { suggestion: plaidSuggestion };
    const screen = suggestionScreen({ ...overrides, saveCheck });
    screen.render();
    assert.equal(screen.render()('Button', 'Use suggested category'), undefined);
    if (overrides.record || overrides.visibility) assert.equal(saveCheck.suggestionEnabled, false);
  }
  const account = suggestionScreen();
  account.render();
  const stale = account.render()('Button', 'Use suggested category');
  account.accountRows[0].updated_at = 'different account revision';
  stale.onPress();
  assert.equal(account.render()('EditorChoice', 'Category').value, 'Uncategorized');
  const draft = suggestionScreen();
  draft.render();
  const before = draft.render();
  before('Field', 'Memo').onChangeText('Keep my draft');
  assert.equal(draft.render()('Button', 'Use suggested category'), undefined);
  before('Button', 'Use suggested category').onPress();
  assert.equal(draft.render()('EditorChoice', 'Category').value, 'Uncategorized');
  const changedAccess = suggestionScreen();
  changedAccess.render();
  changedAccess.render()('Button', 'Use suggested category').onPress();
  const oldSave = changedAccess.render()('TransactionFormHeader');
  changedAccess.setEditAccess({ status: 'unavailable', revision: 4 });
  oldSave.onSave();
  assert.equal(changedAccess.saves.length, 0);
});

test('a pending evidence refresh cannot submit the old suggestion and a changed stamp preserves the memo', () => {
  const saveCheck = { suggestion: plaidSuggestion, suggestionRead: {} };
  const screen = suggestionScreen({ saveCheck });
  screen.render();
  screen.render()('Button', 'Use suggested category').onPress();
  screen.render()('Field', 'Memo').onChangeText('Keep my draft');
  const staleSave = screen.render()('TransactionFormHeader');
  saveCheck.suggestionRead.isFetching = true;
  staleSave.onSave();
  assert.equal(screen.saves.length, 0);
  let view = screen.render();
  assert.equal(view('TransactionFormHeader').disabled, true);
  assert.equal(view('EditorChoice', 'Category').value, 'Uncategorized');
  saveCheck.suggestion = { ...plaidSuggestion, review_stamp: 'c'.repeat(64) };
  saveCheck.suggestionRead.isFetching = false;
  screen.render();
  view = screen.render();
  assert.equal(view('Field', 'Memo').value, 'Keep my draft');
  assert.equal(view('EditorChoice', 'Category').value, 'Uncategorized');
  view('TransactionFormHeader').onSave();
  assert.deepEqual(screen.saves[0].patch, { notes: 'Keep my draft' });
});

test('a transaction refresh blocks an already rendered suggestion and its Save', () => {
  for (const state of [{ isFetching: true }, { isInvalidated: true }]) {
    const moveRead = { editor: {} };
    const screen = suggestionScreen({ moveRead });
    screen.render();
    const apply = screen.render()('Button', 'Use suggested category');
    moveRead.editor = state;
    apply.onPress();
    moveRead.editor = {};
    const found = screen.render();
    assert.equal(found('EditorChoice', 'Category').value, 'Uncategorized');

    found('Button', 'Use suggested category').onPress();
    const save = screen.render()('TransactionFormHeader');
    moveRead.editor = state;
    save.onSave();
    assert.equal(screen.saves.length, 0);
  }
});

test('a stale category suggestion retires even when the edited row did not change', async () => {
  const screen = suggestionScreen();
  screen.render();
  screen.render()('Button', 'Use suggested category').onPress();
  screen.render()('Field', 'Memo').onChangeText('Travel receipt');
  screen.render()('TransactionFormHeader').onSave();
  assert.equal(screen.saves[0].patch.category_suggestion_count, 3);
  assert.equal(screen.saves[0].patch.category_suggestion_stamp, plaidSuggestion.review_stamp);
  await screen.finishSave({ error: Object.assign(new Error('Category evidence changed'), { code: '40001' }) });
  const view = await reviewLatestDraft(screen);
  assert.equal(view('Field', 'Memo').value, 'Travel receipt');
  assert.ok(view('Text', ({ children }) => String(children).startsWith('The category suggestion changed.')));
  assert.equal(view('Button', 'Clear category'), undefined);
  view('TransactionFormHeader').onSave();
  assert.deepEqual(screen.saves[1].patch, { notes: 'Travel receipt' });
});

test('a draft review keeps a memo and staged tag when bank amounts and dates change', async () => {
  const screen = transactionScreen({
    record: { plaid_transaction_id: 'purchase' }, context: { tag_ids: ['saved-tag'] },
  });
  screen.render();
  screen.render()('Field', 'Memo').onChangeText('Trip receipt');
  screen.render()('EditorChoice', 'Tags').onPress();
  const stagedId = screen.render()('TagPicker').onStageTag('Travel');
  const picker = screen.render()('TagPicker');
  picker.onChange(['saved-tag', stagedId]);
  picker.onClose();
  screen.receiveRevision({ amount_cents: -1595, date: '2026-12-22', updated_at: 'bank-revision' });

  const review = await reviewLatestDraft(screen);
  assert.equal(review('Field', 'Memo').value, 'Trip receipt');
  assert.equal(review('Field', 'Amount (USD)').value, '12.00');
  assert.equal(review('TransactionFormHeader').disabled, true);
  assert.ok(review('Text', ({ children }) => children === 'Keep your edits to Memo, Tags.'));
  review('Button', 'Use latest and keep edits').onPress();

  const updated = screen.render();
  assert.equal(updated('Field', 'Amount (USD)').value, '15.95');
  assert.equal(updated('BillDateInput').value, '2026-12-22');
  assert.equal(updated('Field', 'Memo').value, 'Trip receipt');
  assert.deepEqual(updated('TagPicker').selected, ['saved-tag', stagedId]);
  assert.equal(screen.saves.length, 0);
  updated('TransactionFormHeader').onSave();
  assert.equal(screen.saves[0].baseline.transaction.updated_at, 'bank-revision');
  assert.deepEqual(screen.saves[0].patch, { notes: 'Trip receipt', tag_ids: ['saved-tag'], new_tag_names: ['Travel'] });
});

test('an overlap review gets refreshed after a tag-only update and preserves the whole draft when canceled', async () => {
  const screen = transactionScreen({ context: { tag_ids: ['saved-tag'] } });
  screen.render();
  screen.render()('Field', 'Description').onChangeText('Draft description');
  screen.render()('Field', 'Memo').onChangeText('Retain this note');
  screen.render()('EditorChoice', 'Tags').onPress();
  const firstPicker = screen.render()('TagPicker');
  firstPicker.onChange(['draft-tag']);
  firstPicker.onClose();
  screen.receiveRevision({ description: 'Saved description', updated_at: 'newer-revision' });

  let review = await reviewLatestDraft(screen);
  const retired = review('Button', 'Use latest and keep edits').onPress;
  screen.receiveContext({ tag_ids: ['shared-tag'] });
  retired();
  review = screen.render();
  assert.equal(review('Button', 'Use latest and keep edits'), undefined);
  assert.ok(review('ErrorNotice', ({ message }) => message.includes('changed again')));
  assert.deepEqual(screen.saves, []);
  review = await reviewLatestDraft(screen, 'Check again');
  assert.ok(review('Text', ({ children }) => String(children).startsWith('Use saved values for Description, Tags.')));
  review('Button', 'Keep draft as is').onPress();
  retired();
  let view = screen.render();
  assert.equal(view('Field', 'Description').value, 'Draft description');
  assert.deepEqual(view('TagPicker').selected, ['draft-tag']);

  review = await reviewLatestDraft(screen);
  review('Button', 'Use latest and keep edits').onPress();
  view = screen.render();
  assert.equal(view('Field', 'Description').value, 'Saved description');
  assert.deepEqual(view('TagPicker').selected, ['shared-tag']);
  assert.equal(view('Field', 'Memo').value, 'Retain this note');
  view('TransactionFormHeader').onSave();
  assert.deepEqual(screen.saves[0].patch, { notes: 'Retain this note' });
});

test('financial edits carry over independent changes and require a new decision when split or transfer details change', async () => {
  for (const related of [null, 'split', 'transfer']) {
    const transfer = related === 'transfer';
    const screen = transactionScreen({
      record: transfer ? { transfer_pair_id: 'other-leg' } : {},
      context: transfer ? { manually_recorded_pair: true, counterpart_updated_at: 'reviewed-pair' } : {},
    });
    screen.render();
    screen.render()('Field', 'Amount (USD)').onChangeText('13.25');
    screen.render()('BillDateInput').onChange('2026-12-23');
    screen.render()('Field', 'Description').onChangeText('Retained description');
    if (related === 'split') screen.receiveRevision({ has_splits: true, updated_at: 'split-revision' });
    else if (transfer) screen.receiveContext({ counterpart_updated_at: 'changed-pair' });
    else screen.receiveRevision({ notes: 'Other memo', updated_at: 'memo-revision' });

    const review = await reviewLatestDraft(screen);
    assert.equal(Boolean(review('Text', ({ children }) => String(children).startsWith('Use saved values for Amount and date.'))), Boolean(related));
    review('Button', 'Use latest and keep edits').onPress();
    const view = screen.render();
    view('TransactionFormHeader').onSave();
    assert.deepEqual(screen.saves[0].patch, related ? { description: 'Retained description' } :
      { description: 'Retained description', amount_cents: -1325, date: '2026-12-23' });
  }
});

test('a checked uncertain save shows independent draft edits without replay or an Undo promise', async () => {
  const screen = transactionScreen({ activityEdit: 'activity-origin' });
  screen.render();
  screen.render()('Field', 'Memo').onChangeText('Unsaved note');
  screen.render()('TransactionFormHeader').onSave();
  await screen.finishSave({ error: new Error('Reply unavailable'), committed: false });
  screen.receiveRevision({ description: 'Another reader’s description', updated_at: 'next-revision' });

  const review = await reviewLatestDraft(screen, 'Check saved transaction');
  assert.ok(review('Text', ({ children }) => children === 'Another reader’s description'));
  review('Button', 'Use latest and keep edits').onPress();
  const view = screen.render();
  assert.equal(view('Field', 'Memo').value, 'Unsaved note');
  assert.equal(view('Field', 'Description').value, 'Another reader’s description');
  assert.equal(view('Button', 'Undo last save'), undefined);
  assert.deepEqual(screen.editDeliveries, []);
  assert.equal(screen.saves.length, 1);
});

test('manual transfer Details identify both accounts before a correction, from either leg', () => {
  const accounts = ['checking', 'savings'].map((id) => ({ id, name: 'Everyday', household_id: 'home',
    owner_user_id: 'reader', visibility: 'private', is_manual: true, currency: 'CAD' }));
  const qualifiers = new Map([['checking', 'Account 1'], ['savings', 'Account 2']]);
  const context = { manually_recorded_pair: true, counterpart_updated_at: 'reviewed-pair' };
  const hasText = (view, label) => view('Text', ({ children }) => [children].flat().join('') === label);

  for (const [leg, counterpart, amount] of [[0, 1, -1200], [1, 0, 1200]]) {
    const pair = { account: { ...accounts[counterpart] }, profile: { id: 'reader', household_id: 'home' }, status: {},
      transaction: { id: 'other-leg', account_id: accounts[counterpart].id, household_id: 'home', currency: 'CAD',
        amount_cents: -amount, transfer_pair_id: 'transaction', updated_at: 'reviewed-pair' } };
    const screen = transactionScreen({ platform: 'android', record: { account_id: accounts[leg].id,
      household_id: 'home', currency: 'CAD', amount_cents: amount, transfer_pair_id: 'other-leg' },
    bank: { account: accounts[leg] }, context, pair, qualifiers });
    screen.render();
    let details = screen.render();
    assert.ok(hasText(details, 'From Everyday · Account 1'));
    assert.ok(hasText(details, 'To Everyday · Account 2'));
    assert.equal(details('TransactionAmount').cents, amount);
    assert.equal(details('TransactionAmount').currency, 'CAD');
    const view = leg === 0 ? 'View sending account' : 'View receiving account';
    const accountAction = details('Pressable', ({ accessibilityLabel }) => accessibilityLabel?.startsWith(view));
    assert.equal(accountAction.accessibilityLabel, view + ', Everyday · Account ' + (leg + 1));
    assert.equal(accountAction.children[0].props.children, view);
    details('Field', 'Amount (CAD)').onChangeText('13.24');
    screen.render()('TransactionFormHeader').onSave();
    assert.equal(screen.saves[0].patch.amount_cents, Math.sign(amount) * 1324);
    assert.equal(screen.saves[0].baseline.context.counterpart_updated_at, 'reviewed-pair');

    for (const [target, key, value] of [
      [pair.transaction, 'updated_at', 'changed'], [pair.transaction, 'transfer_pair_id', 'another'],
      [pair.transaction, 'amount_cents', amount], [pair.transaction, 'currency', 'USD'],
      [pair.account, 'owner_user_id', 'another-reader'], [pair.account, 'is_hidden', true],
      [pair.profile, 'household_id', 'another-household'], [pair.status, 'isSuccess', false],
    ]) {
      const original = target[key];
      target[key] = value;
      details = screen.render();
      assert.equal(hasText(details, 'From Everyday · Account 1'), undefined);
      assert.equal(hasText(details, 'To Everyday · Account 2'), undefined);
      assert.ok(hasText(details, 'Linked transfer'));
      target[key] = original;
    }
  }
});

test('a refund previews its expense credit, can be canceled, and uses the regular Save and Undo', async () => {
  const dining = { id: 'dining', name: 'Dining', system_key: null };
  const salary = { id: 'salary', name: 'Salary', system_key: null };
  const expense = { type: 'expense', categories: [dining] };
  const screen = transactionScreen({ record: { amount_cents: 578, category_overridden: false }, categoryGroups: [
    expense, { type: 'income', categories: [salary] },
  ] });
  screen.render();
  function chooseRefund() {
    screen.render()('Button', 'Categorize as refund').onPress();
    return screen.render()('CategoryPicker', ({ visible, expenseOnly }) => visible && expenseOnly);
  }
  let picker = chooseRefund();
  assert.equal(picker.title, 'Choose a refund category');
  assert.match(picker.description, /\$5\.78 credit/);
  picker.onSelect(salary);
  assert.equal(screen.render()('TransactionFormHeader').disabled, true);
  picker.onClose();
  assert.equal(screen.render()('CategoryPicker', ({ visible }) => visible), undefined);

  picker = chooseRefund();
  picker.onSelect(dining);
  picker.onClose();
  let details = screen.render();
  assert.ok(details('Text', ({ children }) => /\$5\.78 as a credit to Dining spending/.test(children)));
  assert.equal(screen.saves.length, 0);
  expense.type = 'income';
  details = screen.render();
  assert.equal(details('TransactionFormHeader').disabled, true);
  details('TransactionFormHeader').onSave();
  assert.equal(screen.saves.length, 0);
  details('Button', 'Cancel refund').onPress();
  assert.equal(screen.render()('TransactionFormHeader').disabled, true);

  expense.type = 'expense';
  picker = chooseRefund();
  picker.onSelect(dining);
  picker.onClose();
  screen.render()('TransactionFormHeader').onSave();
  assert.deepEqual(screen.saves[0].patch, { category_id: 'dining' });
  await screen.finishSave();
  details = screen.render();
  assert.equal(details('Button', 'Categorize as refund'), undefined);
  details('Button', 'Undo last save').onPress();
  assert.deepEqual(screen.saves[1].patch, { category_id: null, category_overridden: false });
});

test('a newer transaction revision requires a fresh refund choice while preserving an independent edit', async () => {
  const dining = { id: 'dining', name: 'Dining', system_key: null };
  const screen = transactionScreen({ record: { amount_cents: 578 }, categoryGroups: [
    { type: 'expense', categories: [dining] },
  ] });
  screen.render();
  screen.render()('Button', 'Categorize as refund').onPress();
  const picker = screen.render()('CategoryPicker', ({ visible, expenseOnly }) => visible && expenseOnly);
  picker.onSelect(dining);
  picker.onClose();
  screen.render()('Field', 'Description').onChangeText('Local edit');
  screen.receiveRevision({ notes: 'Concurrent memo', updated_at: 'next-revision' });

  const review = await reviewLatestDraft(screen);
  assert.ok(review('Text', ({ children }) => String(children).startsWith('Use saved values for Category.')));
  review('Button', 'Use latest and keep edits').onPress();
  const view = screen.render();
  assert.equal(view('Button', 'Cancel refund'), undefined);
  view('TransactionFormHeader').onSave();
  assert.deepEqual(screen.saves[0].patch, { description: 'Local edit' });
});

test('receipt-enabled editors refresh when choosing a refund and reject unverified choices without closing', () => {
  const dining = { id: 'dining', name: 'Dining' };
  const categoryGroups = [{ type: 'expense', categories: [dining] }];
  const requests = [];
  const treeStatus = { refetch: (options) => requests.push(options) };
  const screen = transactionScreen({ record: { amount_cents: 578 }, receiptScan: true, categoryGroups, treeStatus });
  screen.render();
  screen.render()('Button', 'Categorize as refund').onPress();
  assert.deepEqual(requests, [{ cancelRefetch: false }]);
  const currentPicker = () => screen.render()('CategoryPicker', ({ visible, expenseOnly }) => visible && expenseOnly);
  for (const state of ['isFetching', 'isPaused', 'isPlaceholderData']) {
    treeStatus[state] = true;
    const picker = currentPicker();
    assert.equal(picker.categoryTree[state], true);
    assert.equal(picker.onSelect(dining), false);
    treeStatus[state] = false;
  }
  const picker = currentPicker();
  assert.notEqual(picker.onSelect(dining), false);
  picker.onClose();
  treeStatus.isPlaceholderData = true;
  screen.render()('TransactionFormHeader').onSave();
  assert.deepEqual(screen.saves, []);
  treeStatus.isPlaceholderData = false;
  screen.render()('TransactionFormHeader').onSave();
  assert.equal(screen.saves[0].patch.category_id, 'dining');
});

test('the refund shortcut respects posted, private, unsplit activity and keeps the full category chooser', () => {
  for (const options of [
    { record: { amount_cents: -578 } }, { record: { is_pending: true } }, { record: { has_splits: true } },
    { record: { parent_id: 'purchase' } }, { record: { transfer_pair_id: 'paired' } },
    { record: { plaid_category: { primary: 'TRANSFER_IN' } } }, { record: { is_hidden: true } },
    { record: { category_id: 'salary' } }, { visibility: 'family' }, { accountOwner: 'partner' }, { unavailable: true },
  ]) {
    const screen = transactionScreen({ ...options, record: { amount_cents: 578, ...options.record } });
    screen.render();
    assert.equal(screen.render()('Button', 'Categorize as refund'), undefined);
  }
  const screen = transactionScreen({ record: { amount_cents: 578, category_id: 'none' }, categoryGroups: [
    { type: 'expense', categories: [{ id: 'none', system_key: 'uncategorized' }] },
  ] });
  screen.render();
  const form = screen.render();
  assert.ok(form('Button', 'Categorize as refund'));
  form('EditorChoice', 'Category').onPress();
  const picker = screen.render()('CategoryPicker', ({ visible }) => visible);
  assert.ok(picker);
  assert.equal(picker.expenseOnly, undefined);
});

test('the ordinary editor explains an expense credit without changing the existing amount', () => {
  const dining = { id: 'dining', name: 'Dining', system_key: null, exclude_from_budget: true };
  const screen = transactionScreen({ record: { amount_cents: 578 }, categoryGroups: [{ type: 'expense', categories: [dining] }] });
  screen.render();
  screen.render()('EditorChoice', 'Category').onPress();
  const picker = screen.render()('CategoryPicker', ({ visible }) => visible);
  assert.match(categoryImpact.categoryImpact(dining, 'expense', picker.impact), /reduces spending in Reports.*excluded from Budget/);
  picker.onSelect(dining);
  picker.onClose();
  const form = screen.render();
  assert.ok(form('Text', ({ children }) => typeof children === 'string' && /reduces spending in Reports.*excluded from Budget/.test(children)));
  form('TransactionFormHeader').onSave();
  assert.equal(screen.saves[0].patch.category_id, dining.id);
  assert.equal(screen.saves[0].patch.amount_cents, undefined);
});

test('receipt category checks recover without closing the editor', () => {
  const reads = [];
  const categoryStatus = { refetch: () => reads.push('names') };
  const treeStatus = { isSuccess: false, isError: true, refetch: () => reads.push('groups') };
  const screen = transactionScreen({ platform: 'android', focus: 'add-receipt', receiptScan: true, categoryStatus, treeStatus });
  screen.render();
  screen.render();
  const receipt = screen.render()('TransactionReceipt');
  assert.ok(receipt.canAttach);
  assert.equal(receipt.scanTarget, undefined);
  assert.equal(receipt.scanCategoryStatus.message, 'Could not check categories for receipt items.');
  screen.setFocused(false);
  receipt.scanCategoryStatus.onRetry();
  assert.deepEqual(reads, []);
  screen.setFocused(true);
  receipt.scanCategoryStatus.onRetry();
  assert.deepEqual(reads, ['names', 'groups']);
  Object.assign(treeStatus, { isFetching: true });
  assert.equal(screen.render()('TransactionReceipt').scanCategoryStatus.message, 'Checking categories for receipt items…');
  Object.assign(treeStatus, { isFetching: false, isError: false, isSuccess: true });
  const ready = screen.render()('TransactionReceipt');
  assert.equal(ready.scanCategoryStatus, undefined);
  assert.equal(ready.scanTarget.postedCents, -1200);
});

test('scanned items reveal and focus the receipt heading on iOS and Android with the latest motion preference', () => {
  for (const platform of ['ios', 'android']) {
    const screen = transactionScreen({ platform, focus: 'receipt', receiptScan: true,
      insets: { left: 0, right: 0, top: 24, bottom: 48 } });
    screen.setMotionAllowed(true);
    screen.render();
    screen.render();
    let get = screen.render();
    const scrolls = [];
    const content = {};
    get('ScrollView').ref.current = { scrollTo: (options) => scrolls.push(options) };
    get('ScrollView').innerViewRef.current = content;
    const items = [{ name: 'Apples', price: '9.00' }, { name: 'Detergent', price: '12.00' }];
    get('TransactionReceipt').scanTarget.onApply(items);
    get = screen.render();
    assert.equal(get('TransactionReceipt'), undefined);
    const editor = get('TransactionSplitEditor');
    assert.deepEqual(editor.receiptSeed.items, items);
    const split = get('View', (props) => props.children?.type === 'TransactionSplitEditor');
    let measured;
    split.ref.current = { measureLayout: (relativeTo, callback) => {
      assert.equal(relativeTo, content);
      measured = callback;
    } };
    editor.headingRef.current = { name: 'Split transaction' };
    split.onLayout();
    assert.equal(measured, undefined);
    const heading = { name: 'Receipt items' };
    editor.receiptHeadingRef.current = heading;
    editor.onHeadingLayout();
    assert.deepEqual(scrolls, []);
    screen.setMotionAllowed(false);
    screen.render();
    measured(0, 412);
    assert.deepEqual(scrolls, [{ y: 412, animated: false }]);
    assert.deepEqual(screen.focusedControls, [heading]);
  }
});

test('opening the manual receipt calculator on web focuses its heading after layout', () => {
  const screen = transactionScreen({ platform: 'web' });
  screen.render();
  screen.render()('SegmentedControl', ({ value }) => value === 'details').onChange('actions');
  const get = screen.render();
  const editor = get('TransactionSplitEditor');
  const wrapper = get('View', (props) => props.children?.type === 'TransactionSplitEditor');
  const events = [];
  const content = {};
  get('ScrollView').ref.current = { getInnerViewNode: () => content, scrollTo: (options) => events.push(options) };
  wrapper.ref.current = { measureLayout: (relativeTo, callback) => {
    assert.equal(relativeTo, content);
    callback(0, 420);
  } };
  editor.headingRef.current = { focus: () => assert.fail('The split heading is not the receipt calculator.') };
  editor.onOpenReceipt();
  wrapper.onLayout();
  assert.deepEqual(events, []);
  editor.receiptHeadingRef.current = { focus: (options) => events.push(options) };
  editor.onHeadingLayout();
  assert.deepEqual(events, [{ y: 420, animated: false }, { preventScroll: true }]);
});

test('an interrupted iOS dismissal keeps transaction edits and requires a fresh discard confirmation', () => {
  const screen = transactionScreen();
  screen.render();
  screen.render()('Field', 'Description').onChangeText('Retained edit');
  screen.render();
  const back = { type: 'POP', target: 'root-stack' };
  screen.back(back);
  screen.render()('Button', 'Discard changes').onPress();
  const interrupted = screen.render()('LedgerActionDialog');
  assert.equal(interrupted.visible, false);

  screen.suspend();
  screen.render();
  screen.expireTimers();
  let get = screen.render();
  assert.equal(get('LedgerActionDialog').visible, true);
  assert.equal(get('Field', 'Description').value, 'Retained edit');
  assert.deepEqual(screen.dispatched, []);

  get('Button', 'Discard changes').onPress();
  get = screen.render();
  assert.equal(get('LedgerActionDialog').visible, false);
  interrupted.onDismiss();
  assert.deepEqual(screen.dispatched, []);
  get('LedgerActionDialog').onDismiss();
  assert.deepEqual(screen.dispatched, [back]);
});

test('iOS transaction detail ignores dismissal from a suspended window before the recovery timer', () => {
  const screen = transactionScreen();
  screen.render();
  screen.render()('Field', 'Description').onChangeText('Retained edit');
  screen.render();
  screen.back({ type: 'POP', target: 'root-stack' });
  screen.render()('Button', 'Discard changes').onPress();
  const closing = screen.render()('LedgerActionDialog');
  assert.equal(closing.visible, false);

  screen.suspendLayout();
  closing.onDismiss();
  assert.deepEqual(screen.dispatched, []);
  const restored = screen.render();
  assert.equal(restored('LedgerActionDialog')?.visible, true);
  assert.equal(restored('Field', 'Description').value, 'Retained edit');
});

test('reset only discards a transaction draft after confirmation and Back preserves its values and staged tags', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const saveCheck = {};
    const screen = transactionScreen({ platform, saveCheck, context: { tag_ids: ['saved-tag'] } });
    screen.render();
    screen.render()('Field', 'Description').onChangeText('Edited description');
    screen.render()('Field', 'Memo').onChangeText('Draft note');
    screen.render()('EditorChoice', 'Tags').onPress();
    screen.render()('TagPicker').onStageTag('Draft tag');
    const tagPicker = screen.render()('TagPicker');
    const staged = tagPicker.draftTags[0];
    tagPicker.onChange(['saved-tag', staged.id]);
    tagPicker.onClose();

    screen.render()('Button', 'Reset form').onPress();
    let view = screen.render();
    assert.equal(view('LedgerActionDialog').title, 'Reset transaction form?');
    assert.ok(view('Text', ({ children }) => String(children).includes('The transaction will stay open.')));
    const canceledReset = view('Button', 'Discard edits and reset').onPress;
    view('Button', 'Keep editing').onPress();
    canceledReset();
    view = screen.render();
    assert.equal(view('Field', 'Description').value, 'Edited description');
    assert.equal(view('Field', 'Memo').value, 'Draft note');
    assert.deepEqual(view('TagPicker').selected, ['saved-tag', staged.id]);
    assert.deepEqual(view('TagPicker').draftTags, [staged]);

    view('Button', 'Reset form').onPress();
    view = screen.render();
    if (platform === 'web') assert.equal(screen.browserBack(), false);
    else view('LedgerActionDialog').onClose();
    view = screen.render();
    assert.equal(view('LedgerActionDialog'), undefined);
    assert.equal(view('Field', 'Memo').value, 'Draft note');
    assert.deepEqual(view('TagPicker').draftTags, [staged]);

    view('Button', 'Reset form').onPress();
    screen.render()('Button', 'Discard edits and reset').onPress();
    view = screen.render();
    assert.equal(view('LedgerActionDialog'), undefined);
    assert.equal(view('Field', 'Description').value, 'Original');
    assert.equal(view('Field', 'Memo').value, '');
    assert.deepEqual(view('TagPicker').selected, ['saved-tag']);
    assert.deepEqual(view('TagPicker').draftTags, []);
    assert.equal(view('TransactionFormHeader').disabled, true);
    assert.deepEqual(screen.saves, []);
    assert.deepEqual(screen.dispatched, []);
    assert.equal(saveCheck.reads, undefined);
  }
});

test('reset checks a newer saved revision and keeps the transaction draft if it cannot reload', async () => {
  const saveCheck = { readError: true };
  const screen = transactionScreen({ saveCheck });
  screen.render();
  screen.render()('Field', 'Description').onChangeText('Retained draft');
  screen.render()('Button', 'Reset form').onPress();
  const confirm = screen.render()('Button', 'Discard edits and reset').onPress;
  screen.receiveRevision({ description: 'Saved elsewhere', updated_at: 'newer-revision' });
  confirm();
  await new Promise((resolve) => setImmediate(resolve));
  let view = screen.render();
  assert.equal(saveCheck.reads, 1);
  assert.equal(view('Field', 'Description').value, 'Retained draft');
  assert.ok(view('ErrorNotice', ({ message }) => message.includes('Your edits are still here')));

  saveCheck.readError = false;
  view('Button', 'Discard edits and reset').onPress();
  await new Promise((resolve) => setImmediate(resolve));
  view = screen.render();
  assert.equal(saveCheck.reads, 2);
  assert.equal(view('Field', 'Description').value, 'Saved elsewhere');
  assert.equal(view('LedgerActionDialog'), undefined);
  assert.deepEqual(screen.saves, []);
});

function purchaseReview(options = {}) {
  const bank = { account: { household_id: 'household', plaid_item_id: 'connection', plaid_account_id: 'bank-account',
    ...options.bank?.account }, ...options.bank };
  const screen = transactionScreen({ ...options, bank, record: {
    household_id: 'household', plaid_transaction_id: 'purchase', amount_overridden: true, date_overridden: true,
    notes: 'Keep this note', ...options.record,
  } });
  screen.render();
  const editor = screen.render();
  return { bank, screen, editor };
}

test('bank details load only after an explicit review and never become a regular save or a second mutation', async () => {
  const { screen, bank, editor } = purchaseReview({ activityEdit: 'activity-origin' });
  assert.equal(bank.query.enabled, false);
  assert.equal(editor('Button', 'Review bank amount').disabled, false);
  editor('Button', 'Review bank amount').onPress();
  const panel = screen.render();
  assert.equal(bank.query.enabled, true);
  assert.equal(bank.query.retry, false);
  assert.equal(bank.query.gcTime, 0);
  assert.equal(bank.query.staleTime, 'static');
  const signal = new AbortController().signal;
  const read = await bank.query.queryFn({ signal });
  assert.equal(read.field, 'amount');
  assert.equal(read.signal, signal);
  assert.equal(read.baseline.transaction.updated_at, 'reviewed-revision');
  assert.equal(panel('DialogFocusReturn').fallback, editor('Button', 'Review bank amount').ref);
  assert.equal(panel('DialogFocusReturn').section, editor('Text', ({ children }) => children === 'Bank import').ref);
  assert.equal(panel('BankRestoreSummary').accountName, 'Checking');
  assert.equal(panel('BankRestoreSummary').preview.bankAmountCents, -1123);
  assert.equal(panel('Button', 'Restore bank date'), undefined);
  const confirm = panel('Button', 'Restore bank amount').onPress;
  confirm();
  confirm();
  const waiting = screen.render();
  assert.equal(waiting('Button', 'Cancel').disabled, true);
  assert.equal(waiting('Button', 'Restore bank amount'), undefined);
  await screen.finishAction();
  const changed = screen.render();
  assert.equal(screen.restores.length, 1);
  assert.equal(screen.restores[0].observationRevision, 'bank-revision');
  assert.equal(screen.cacheWrites.length, 2);
  assert.equal(screen.cacheWrites[0].value.amount_cents, -1123);
  assert.equal(screen.cacheWrites[1].value.transaction.date_overridden, true);
  assert.equal(screen.cacheWrites[1].value.transaction.notes, 'Keep this note');
  assert.equal(changed('Button', 'Review bank amount'), undefined);
  assert.equal(changed('Field', 'Amount (USD)').value, '11.23');
  assert.equal(changed('Button', 'Undo last save'), undefined);
  const confirmation = changed('Text', ({ children }) => String(children).includes('Bank amount restored'));
  assert.equal(confirmation.ref, panel('DialogFocusReturn').section);
  assert.equal(confirmation.tabIndex, -1);
  changed('Button', 'Review bank date').onPress();
  screen.render()('Button', 'Restore bank date').onPress();
  await screen.finishAction();
  const done = screen.render();
  assert.equal(screen.restores[1].transactionRevision, 'restored-1');
  assert.equal(screen.cacheWrites[3].value.transaction.date, '2026-11-30');
  assert.deepEqual(screen.editDeliveries.map(({ token, result }) => [token, result]), [['activity-origin', 'updated'], ['activity-origin', 'updated']]);
  assert.equal(done('Button', 'Review bank date'), undefined);
  assert.equal(done('Field', 'Amount (USD)').value, '11.23');
  assert.equal(screen.saves.length, 0);
});

test('comparison stays private to an owner’s eligible connected purchase', () => {
  for (const options of [
    { visibility: 'family' }, { accountOwner: 'someone-else' }, { moveTarget: true },
    { bank: { account: { plaid_item_id: null } } }, { record: { household_id: 'another-household' } },
    { record: { plaid_transaction_id: null } }, { record: { amount_cents: 540 } }, { record: { amount_cents: 0 } },
    { record: { is_pending: true } }, { record: { is_hidden: true } }, { record: { deleted_at: 'removed' } },
    { record: { parent_id: 'parent' } }, { record: { has_splits: true } }, { record: { transfer_pair_id: 'pair' } },
    { record: { plaid_category: { primary: 'TRANSFER_OUT' } } },
    { record: { category_id: 'transfer' }, categoryGroups: [{ type: 'transfer', categories: [{ id: 'transfer' }] }] },
    { moveRead: { accounts: { isPaused: true } } }, { moveRead: { accounts: { isPlaceholderData: true } } },
  ]) {
    const { editor, bank } = purchaseReview(options);
    assert.equal(editor('Button', 'Review bank amount'), undefined, JSON.stringify(options));
    assert.equal(editor('Button', 'Review bank date'), undefined);
    assert.equal(bank.query.enabled, false);
  }
});

test('cancel, changed reader, lost focus, edits and stale values retire bank confirmation handlers', () => {
  for (const change of ['cancel', 'dismiss', 'reader', 'blur', 'edit', 'revision', 'fetching', 'paused', 'offline']) {
    const { bank, editor, screen } = purchaseReview();
    editor('Button', 'Review bank date').onPress();
    const review = screen.render();
    assert.equal(review('DialogFocusReturn').fallback, editor('Button', 'Review bank date').ref);
    const confirm = review('Button', 'Restore bank date').onPress;
    if (change === 'cancel') review('Button', 'Cancel').onPress();
    if (change === 'dismiss') review('LedgerActionDialog').onClose();
    if (change === 'reader') bank.reader = {};
    if (change === 'blur') screen.setFocused(false);
    if (change === 'edit') review('Field', 'Description').onChangeText('Unsaved');
    if (change === 'revision') screen.receiveRevision({ updated_at: 'later' });
    if (change === 'fetching') bank.read = { isFetching: true };
    if (change === 'paused') bank.read = { isPaused: true };
    if (change === 'offline') bank.offline = true;
    if (change !== 'offline') {
      const after = screen.render();
      assert.equal(after('BankRestoreSummary'), undefined, change);
      assert.equal(after('Button', 'Restore bank date'), undefined, change);
    }
    confirm();
    assert.equal(screen.restores.length, 0, change);
  }
  const { screen, editor } = purchaseReview();
  editor('Field', 'Description').onChangeText('Unsaved');
  const draft = screen.render();
  assert.equal(draft('Button', 'Review bank date').disabled, true);
  draft('Button', 'Review bank date').onPress();
  assert.equal(screen.render()('LedgerActionDialog'), undefined);
});

test('a bank confirmation cannot submit after account access changes before the next render', () => {
  for (const access of [{ revision: 4 }, { status: 'checking' }]) {
    const { screen, editor } = purchaseReview();
    editor('Button', 'Review bank amount').onPress();
    const confirm = screen.render()('Button', 'Restore bank amount').onPress;
    screen.setEditAccess(access);
    confirm();
    assert.deepEqual(screen.restores, []);
  }
});

test('a bank restore cannot publish to a replacement sign-in or access revision', async () => {
  for (const [change, pause] of [['reader', 'response'], ['access', 'cache']]) {
    const waiting = Promise.withResolvers();
    const { screen, editor, bank } = purchaseReview({
      activityEdit: 'activity-origin',
      bank: { restoreWait: pause === 'response' ? waiting.promise : undefined },
      saveCheck: { cancelWait: pause === 'cache' ? waiting.promise : undefined },
    });
    editor('Button', 'Review bank amount').onPress();
    screen.render()('Button', 'Restore bank amount').onPress();
    await Promise.resolve();
    if (change === 'reader') bank.reader = {};
    else screen.setEditAccess({ revision: 4 });
    screen.render();
    waiting.resolve();
    await screen.finishAction();
    const result = screen.render();
    assert.equal(screen.restores.length, 1);
    assert.deepEqual(screen.cacheWrites, []);
    assert.deepEqual(screen.editDeliveries, []);
    assert.equal(result('Text', ({ children }) => String(children).includes('Bank amount restored')), undefined);
    assert.equal(result('Button', 'Reload transaction'), undefined);
    assert.equal(result('LedgerActionDialog'), undefined);
    assert.equal(bank.invalidations, 1);
  }
});

test('a lost bank restore response from a retired scope cannot block the current editor', async () => {
  for (const change of ['reader', 'access']) {
    const waiting = Promise.withResolvers();
    const { screen, editor, bank } = purchaseReview({ bank: { restoreWait: waiting.promise, lostResponse: true } });
    editor('Button', 'Review bank date').onPress();
    screen.render()('Button', 'Restore bank date').onPress();
    if (change === 'reader') bank.reader = {};
    else screen.setEditAccess({ revision: 4 });
    screen.render();
    waiting.resolve();
    await screen.finishAction();
    const result = screen.render();
    assert.equal(screen.restores.length, 1);
    assert.equal(result('Button', 'Reload transaction'), undefined);
    assert.ok(result('TransactionFormHeader'));
    assert.equal(result('LedgerActionDialog'), undefined);
    assert.deepEqual(screen.cacheWrites, []);
    assert.equal(bank.invalidations, 1);
  }
});

test('a bank restore that completes while the same reader loses focus still requires a fresh read', async () => {
  for (const lostResponse of [false, true]) {
    const waiting = Promise.withResolvers();
    const saveCheck = {};
    const { screen, editor, bank } = purchaseReview({ saveCheck, activityEdit: 'activity-origin',
      bank: { restoreWait: waiting.promise, lostResponse } });
    editor('Button', 'Review bank amount').onPress();
    screen.render()('Button', 'Restore bank amount').onPress();
    screen.setFocused(false);
    screen.render();
    waiting.resolve();
    await screen.finishAction();
    assert.deepEqual(screen.cacheWrites, []);
    assert.deepEqual(screen.editDeliveries, []);

    screen.setFocused(true);
    const issue = screen.render();
    assert.match(issue('ErrorNotice').message, lostResponse ? /couldn’t confirm/ : /were restored/);
    const reload = issue('Button', 'Reload transaction').onPress;
    reload();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(saveCheck.reads, 1);
    assert.equal(screen.render()('Field', 'Amount (USD)').value, '11.23');
    assert.equal(screen.restores.length, 1);

    bank.reader = {};
    screen.render();
    reload();
    assert.equal(saveCheck.reads, 1);
  }
});

test('paused accounts and failed category checks do not accuse an unchanged purchase of being stale', () => {
  const accounts = {};
  const category = {};
  const moveRead = { accounts };
  const treeStatus = { refetch: () => { category.retried = true; } };
  const { screen, editor } = purchaseReview({ moveRead, treeStatus, record: { category_id: 'food' },
    categoryGroups: [{ type: 'expense', categories: [{ id: 'food' }] }] });
  editor('Button', 'Review bank amount').onPress();
  const confirm = screen.render()('Button', 'Restore bank amount').onPress;
  accounts.isPaused = true;
  let panel = screen.render();
  assert.equal(panel('ErrorNotice').message, 'Reconnect to review bank details.');
  assert.equal(panel('BankRestoreSummary'), undefined);
  confirm();
  assert.equal(screen.restores.length, 0);
  accounts.isPaused = false;
  Object.assign(treeStatus, { isSuccess: false, isError: true });
  panel = screen.render();
  assert.equal(panel('ErrorNotice').message, 'Could not check this account or category.');
  panel('ErrorNotice').onRetry();
  assert.equal(category.retried, true);
  Object.assign(treeStatus, { isSuccess: true, isError: false });
  assert.ok(screen.render()('Button', 'Restore bank amount'));
});

test('no bank observation and failed reads offer an exit without displaying a saved value as bank data', () => {
  for (const error of [false, true]) {
    const { screen, editor, bank } = purchaseReview();
    bank.unavailable = !error;
    if (error) bank.read = { isError: true, isSuccess: false, error: new Error('Raw query') };
    editor('Button', 'Review bank amount').onPress();
    const panel = screen.render();
    assert.equal(panel('Button', 'Restore bank amount'), undefined);
    assert.equal(panel('BankRestoreSummary'), undefined);
    if (error) {
      const notice = panel('ErrorNotice');
      assert.equal(notice.message, 'Could not verify the latest bank details.');
      notice.onRetry();
      assert.equal(bank.retried, true);
    } else assert.ok(panel('Text', ({ children }) => children?.[0] === 'No verified bank '));
    panel('Button', 'Cancel').onPress();
    assert.equal(screen.render()('Field', 'Amount (USD)').value, '12.00');
  }
});

test('a stale write and an unconfirmed success both require reading the purchase again before another decision', async () => {
  for (const lost of [false, true]) {
    const { screen, editor, bank } = purchaseReview();
    if (lost) bank.lostResponse = true;
    else bank.fail = Object.assign(new Error('Private details'), { code: '40001' });
    editor('Button', 'Review bank amount').onPress();
    const confirm = screen.render()('Button', 'Restore bank amount').onPress;
    confirm();
    await screen.finishAction();
    const issue = screen.render();
    assert.match(issue('ErrorNotice').message, lost ? /couldn’t confirm/ : /details changed/);
    assert.equal(issue('Field', 'Description'), undefined);
    assert.equal(issue('Button', 'Restore bank amount'), undefined);
    confirm();
    assert.equal(screen.restores.length, 1);
    assert.equal(screen.cacheWrites.length, 0);
    assert.equal(bank.invalidations, 1);
    assert.equal(bank.refreshOnError, true);
    issue('Button', 'Reload transaction').onPress();
    await new Promise((resolve) => setImmediate(resolve));
    const refreshed = screen.render();
    assert.equal(refreshed('Field', 'Amount (USD)').value, lost ? '11.23' : '12.00');
    assert.equal(Boolean(refreshed('Button', 'Review bank amount')), !lost);
    assert.equal(screen.restores.length, 1);
  }
});

test('the bank import panel lists saved overrides from the baseline even while a draft and a newer revision exist', () => {
  const screen = transactionScreen({ record: {
    plaid_transaction_id: 'bank-entry', amount_overridden: true, date_overridden: true,
    merchant_overridden: true, category_overridden: true, review_overridden: true,
  } });
  screen.render();
  const form = screen.render();
  assert.equal(form('Text', ({ children }) => children === 'Bank import').accessibilityRole, 'header');
  const overrideText = ({ children }) => children?.[0] === 'Saved values kept during bank sync · ';
  assert.equal(form('Text', overrideText)?.children.join(''), 'Saved values kept during bank sync · Amount, Date, Merchant, Category');
  form('Field', 'Amount (USD)').onChangeText('25.00');
  screen.receiveRevision({ amount_overridden: false, date_overridden: false, updated_at: 'new-revision' });
  screen.render();
  const afterRefresh = screen.render();
  assert.equal(afterRefresh('Field', 'Amount (USD)').value, '25.00');
  assert.equal(afterRefresh('Text', overrideText)?.children.join(''), 'Saved values kept during bank sync · Amount, Date, Merchant, Category');
});

test('bank wording can be copied into the draft without implying an override', () => {
  const screen = transactionScreen({ record: {
    plaid_transaction_id: 'bank-entry', description: 'Coffee shop', original_description: 'CARD PURCHASE COFFEE SHOP', review_overridden: true,
  } });
  screen.render();
  let form = screen.render();
  assert.equal(form('Text', ({ children }) => children?.[0] === 'Saved values kept during bank sync · '), undefined);
  assert.ok(form('Text', ({ children }) => children?.join?.('') === 'Bank description · CARD PURCHASE COFFEE SHOP'));
  form('Button', 'Use bank description').onPress();
  form = screen.render();
  assert.equal(form('Field', 'Description').value, 'CARD PURCHASE COFFEE SHOP');
  assert.equal(form('Button', 'Use bank description'), undefined);
  assert.equal(form('Button', 'Help with a wrong charge').disabled, false);
  assert.deepEqual(screen.saves, []);
});

test('manual transactions, split children, and bank split adjustments do not show bank import help', () => {
  for (const record of [{}, { plaid_transaction_id: 'bank-entry', parent_id: 'original' },
    { plaid_transaction_id: 'bank-entry', plaid_split_adjustment: true }]) {
    const screen = transactionScreen({ record: { original_description: 'BANK WORDING', amount_overridden: true, ...record } });
    screen.render();
    const form = screen.render();
    assert.equal(form('Text', ({ children }) => children === 'Bank import'), undefined);
    assert.equal(form('Button', 'Help with a wrong charge'), undefined);
  }
});

test('the wrong charge guide opens with a generic topic and the edited transaction still needs discard confirmation on return', () => {
  const screen = transactionScreen({ record: { plaid_transaction_id: 'bank-entry', original_description: 'BANK WORDING' } });
  screen.render();
  screen.render()('Field', 'Description').onChangeText('Draft description');
  const button = screen.render()('Button', 'Help with a wrong charge');
  const opener = {};
  button.ref.current = opener;
  assert.equal(button.disabled, false);
  button.onPress({ currentTarget: opener });
  const [[route, pressed, returnFocus]] = screen.opened;
  assert.deepEqual(route, { pathname: '/help', params: { topic: 'wrong-charge' } });
  assert.equal(pressed, opener);
  assert.equal(returnFocus(), opener);

  screen.setFocused(false);
  assert.equal(screen.render()('Button', 'Help with a wrong charge').disabled, true);
  button.onPress({ currentTarget: opener });
  assert.equal(screen.opened.length, 1);
  screen.setFocused(true);
  assert.equal(screen.render()('Field', 'Description').value, 'Draft description');
  screen.back({ type: 'POP', target: 'root-stack' });
  const returned = screen.render();
  assert.equal(returned('LedgerActionDialog').title, 'Discard changes?');
  assert.equal(returned('Field', 'Description').value, 'Draft description');
  assert.deepEqual(screen.dispatched, []);
  assert.deepEqual(screen.saves, []);
});

test('an allocation owner can explicitly open the original receipt gallery without losing an edited allocation', () => {
  const allocation = transactionScreen({ record: { id: 'allocation', parent_id: 'purchase' } });
  allocation.render();
  let get = allocation.render();
  assert.equal(get('Button', 'Receipts'), undefined);
  assert.equal(get('TransactionReceipt'), undefined);
  get('Field', 'Description').onChangeText('Edited allocation');
  get = allocation.render();
  const opener = {};
  const button = get('Button', 'View receipts');
  assert.equal(button.accessibilityLabel, 'View receipts on original transaction');
  assert.equal(button.disabled, false);
  button.ref.current = opener;
  button.onPress({ currentTarget: opener });
  const [[route, pressed, returnFocus]] = allocation.opened;
  assert.deepEqual(route, { pathname: '/transaction/[id]', params: { id: 'purchase', focus: 'receipt' } });
  assert.equal(pressed, opener);
  assert.equal(returnFocus(), opener);
  assert.equal(allocation.render()('Field', 'Description').value, 'Edited allocation');

  const original = transactionScreen({ record: { id: route.params.id }, focus: route.params.focus });
  original.render();
  original.render();
  const receipt = original.render()('TransactionReceipt');
  assert.equal(receipt.transactionId, 'purchase');
  assert.equal(receipt.initiallyAdding, false);
  assert.equal(receipt.canAttach, true);
});

test('a saved bank purchase opens its exact account and returns focus to the account action', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const purchase = transactionScreen({ platform, width: 320, fontScale: 2,
      record: { household_id: 'home', plaid_transaction_id: 'bank-purchase' },
      bank: { account: { household_id: 'home' } }, qualifiers: new Map([['checking', 'Ending in 1234']]),
    });
    purchase.accountRows.unshift({ ...purchase.accountRows[0], id: 'same-name-account' });
    purchase.render();
    const shortcut = purchase.render()('Pressable', ({ accessibilityLabel }) => accessibilityLabel?.startsWith('View account,'));
    const opener = {};
    shortcut.ref.current = opener;
    assert.equal(shortcut.accessibilityLabel, 'View account, Checking · Ending in 1234');
    assert.equal(shortcut.children[0].props.children, 'View account');
    assert.equal(shortcut.children[1].props['aria-hidden'], true);
    assert.match(shortcut.className, /min-h-\[44px\] android:min-h-\[48px\]/);
    assert.equal(shortcut.disabled, false);
    const checking = shortcut.onPress({ currentTarget: opener });
    shortcut.onPress({ currentTarget: opener });
    assert.deepEqual(purchase.opened, []);
    await checking;
    assert.equal(purchase.opened.length, 1);
    const [[href, source, fallback]] = purchase.opened;
    assert.deepEqual(href, { pathname: '/account/[id]', params: { id: 'checking' } });
    assert.equal(source, opener);
    assert.deepEqual(purchase.dismissed, []);
    assert.deepEqual(purchase.replaced, []);
    purchase.setFocused(false);
    purchase.render();
    purchase.setFocused(true);
    assert.equal(purchase.render()('Field', 'Description').value, 'Original');
    assert.equal(fallback(), opener);
    if (platform !== 'web') assert.deepEqual(purchase.focusedControls, [opener]);
  }
});

test('a keyboard press can finish after an unchanged purchase renders again', async () => {
  const screen = transactionScreen({ platform: 'web', record: { household_id: 'home' },
    bank: { account: { household_id: 'home' } } });
  screen.render();
  const button = screen.render()('Pressable', ({ accessibilityLabel }) => accessibilityLabel?.startsWith('View account,'));
  assert.equal(button.disabled, false);
  screen.render();
  const checking = button.onPress({ currentTarget: {} });
  button.onPress({ currentTarget: {} });
  await checking;
  assert.deepEqual(screen.opened.map(([href]) => href), [{ pathname: '/account/[id]', params: { id: 'checking' } }]);
});

test('View account rechecks an idle snapshot and stays in the editor when another device moved the transaction', async () => {
  const reply = Promise.withResolvers();
  const moveRead = { editorWait: () => reply.promise };
  const saveCheck = {
    readFromServer: (snapshot) => ({ ...snapshot, transaction: { ...snapshot.transaction,
      account_id: 'wallet', updated_at: 'moved-on-another-device', description: 'Updated purchase' } }),
  };
  const screen = transactionScreen({ platform: 'android', moveTarget: true, record: { household_id: 'home' },
    bank: { account: { household_id: 'home' } }, moveRead, saveCheck });
  screen.accountRows.at(-1).household_id = 'home';
  const accountButton = (render) => render('Pressable', ({ accessibilityLabel }) => accessibilityLabel?.startsWith('View account,'));
  screen.render();
  const before = screen.render();
  const old = accountButton(before);
  const accountContext = {};
  before('Text', ({ children, ref }) => ref && Array.isArray(children) && children.join('').startsWith('Checking · ')).ref.current = accountContext;
  const check = old.onPress({ currentTarget: {} });
  void old.onPress({ currentTarget: {} });
  const checking = accountButton(screen.render());
  assert.equal(checking.disabled, true);
  assert.equal(checking.accessibilityState.busy, true);
  assert.equal(saveCheck.reads, 1);
  assert.deepEqual(screen.opened, []);
  reply.resolve();
  await check;
  screen.render();
  const updated = screen.render();
  assert.equal(updated('Field', 'Description').value, 'Updated purchase');
  assert.equal(accountButton(updated).accessibilityLabel, 'View account, Wallet');
  assert.deepEqual(screen.opened, []);
  assert.deepEqual(screen.focusedControls, [accountContext]);
  await old.onPress({ currentTarget: {} });
  assert.equal(saveCheck.reads, 1);
  await accountButton(updated).onPress({ currentTarget: {} });
  assert.equal(saveCheck.reads, 2);
  assert.deepEqual(screen.opened.map(([href]) => href), [{ pathname: '/account/[id]', params: { id: 'wallet' } }]);
});

test('View account ignores late verification after an edit, blur, scope change or loss of account access', async () => {
  for (const change of ['draft', 'blur and return', 'reader', 'scope', 'account access']) {
    const reply = Promise.withResolvers();
    const screen = transactionScreen({ record: { household_id: 'home' }, bank: { account: { household_id: 'home' } },
      moveRead: { editorWait: () => reply.promise } });
    screen.render();
    const current = screen.render();
    const check = current('Pressable', ({ accessibilityLabel }) => accessibilityLabel?.startsWith('View account,')).onPress({ currentTarget: {} });
    if (change === 'draft') current('Field', 'Description').onChangeText('Unsubmitted purchase');
    if (change === 'blur and return') {
      screen.setFocused(false);
      screen.setFocused(true);
    }
    if (change === 'reader') screen.setSessionCurrent(false);
    if (change === 'scope') screen.setEditAccess({ revision: 4 });
    if (change === 'account access') screen.accountRows[0] = { ...screen.accountRows[0], owner_user_id: 'partner' };
    reply.resolve();
    await check;
    assert.deepEqual(screen.opened, [], change);
    if (change === 'draft') assert.equal(screen.render()('Field', 'Description').value, 'Unsubmitted purchase');
    if (change === 'reader' || change === 'scope' || change === 'blur and return') assert.deepEqual(screen.focusedControls, [], change);
  }
});

test('View account leaves failed and timed-out checks in the editor without a late navigation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const failure of ['error', 'timeout']) {
    const late = Promise.withResolvers();
    const saveCheck = failure === 'error' ? { readError: true } : { wait: () => late.promise };
    const screen = transactionScreen({ record: { household_id: 'home' }, bank: { account: { household_id: 'home' } }, saveCheck });
    const accountButton = (render) => render('Pressable', ({ accessibilityLabel }) => accessibilityLabel?.startsWith('View account,'));
    screen.render();
    const check = accountButton(screen.render()).onPress({ currentTarget: {} });
    if (failure === 'timeout') t.mock.timers.tick(15_000);
    await check;
    assert.deepEqual(screen.opened, [], failure);
    const failed = screen.render();
    assert.ok(failed('Text', ({ children }) => children === 'Could not verify this account. Try again.'), failure);
    assert.equal(accountButton(failed).accessibilityState.busy, false);
    late.resolve();
    await screen.finishEditorRead();
    assert.deepEqual(screen.opened, [], failure);
  }
});

test('View account hides saved details and focuses the recovery heading when the fresh read loses access', async () => {
  const late = Promise.withResolvers();
  const screen = transactionScreen({ record: { household_id: 'home' }, bank: { account: { household_id: 'home' } },
    saveCheck: { wait: () => late.promise } });
  screen.render();
  const before = screen.render();
  const check = before('Pressable', ({ accessibilityLabel }) => accessibilityLabel?.startsWith('View account,')).onPress({ currentTarget: {} });
  screen.failEditorRead();
  const heading = {};
  screen.render()('ModalHeader').titleRef.current = heading;
  late.resolve();
  await check;
  const blocked = screen.render();
  assert.equal(blocked('Field', 'Description'), undefined);
  assert.deepEqual(screen.opened, []);
  assert.deepEqual(screen.focusedControls, [heading]);
});

test('the account action cannot leave an active edit or use an obsolete account snapshot', async () => {
  const accountButton = (render) => render('Pressable', ({ accessibilityLabel }) => accessibilityLabel?.startsWith('View account,'));
  const setup = (options = {}) => transactionScreen({ record: { household_id: 'home' },
    bank: { account: { household_id: 'home' } }, ...options });
  for (const change of [
    (screen) => screen.render()('Field', 'Description').onChangeText('Unsaved purchase'),
    (screen) => screen.render()('EditorChoice', 'Merchant').onPress(),
    (screen) => screen.setEditAccess({ status: 'checking' }),
  ]) {
    const screen = setup();
    screen.render();
    const old = accountButton(screen.render());
    change(screen);
    assert.equal(accountButton(screen.render()).disabled, true);
    old.onPress({ currentTarget: {} });
    assert.deepEqual(screen.opened, []);
  }

  for (const change of [
    (screen) => screen.receiveRevision({ account_id: 'other-account', updated_at: 'moved' }),
    (screen) => { screen.accountRows[0] = { ...screen.accountRows[0], deleted_at: '2026-12-25' }; },
    (screen) => screen.setEditAccess({ revision: 4 }),
  ]) {
    const screen = setup();
    screen.render();
    const old = accountButton(screen.render());
    change(screen);
    old.onPress({ currentTarget: {} });
    assert.deepEqual(screen.opened, []);
  }

  for (const options of [
    { accountOwner: 'partner' },
    { bank: { account: { household_id: 'other-home' } } },
    { bank: { account: { household_id: 'home', merged_into_account_id: 'another-account' } } },
  ]) {
    const screen = setup(options);
    screen.render();
    assert.equal(accountButton(screen.render()), undefined);
  }
  const family = setup({ accountOwner: 'partner', visibility: 'family' });
  family.render();
  await accountButton(family.render()).onPress({ currentTarget: {} });
  assert.deepEqual(family.opened[0][0], { pathname: '/account/[id]', params: { id: 'checking' } });
});

test('account navigation checks both live reads and a signed-out session before using a captured press', () => {
  const button = (render) => render('Pressable', ({ accessibilityLabel }) => accessibilityLabel?.startsWith('View account,'));
  for (const query of ['editor', 'accounts']) {
    const moveRead = { [query]: {} };
    const screen = transactionScreen({ record: { household_id: 'home' }, bank: { account: { household_id: 'home' } }, moveRead });
    screen.render();
    const old = button(screen.render());
    assert.equal(old.disabled, false);
    moveRead[query].isFetching = true;
    old.onPress({ currentTarget: {} });
    assert.deepEqual(screen.opened, []);
    const fetching = button(screen.render());
    assert.equal(fetching.disabled, true);
    moveRead[query].isFetching = false;
    const ready = button(screen.render());
    assert.equal(ready.disabled, false);
    screen.setSessionCurrent(false);
    ready.onPress({ currentTarget: {} });
    assert.deepEqual(screen.opened, []);
  }
});

test('native Back returns accessibility focus to the account context when offline', async () => {
  const bank = { account: { household_id: 'home' } };
  const screen = transactionScreen({ platform: 'android', record: { household_id: 'home' }, bank });
  screen.render();
  const current = screen.render();
  const opener = {};
  const context = {};
  const button = (render) => render('Pressable', ({ accessibilityLabel }) => accessibilityLabel?.startsWith('View account,'));
  button(current).ref.current = opener;
  current('Text', ({ children, ref }) => ref && Array.isArray(children) && children.join('').startsWith('Checking · ')).ref.current = context;
  await button(current).onPress({ currentTarget: opener });
  screen.setFocused(false);
  screen.render();
  bank.offline = true;
  screen.setFocused(true);
  assert.equal(button(screen.render()).disabled, true);
  assert.deepEqual(screen.focusedControls, [context]);
});

test('web return waits for a refresh before focusing the account action', async () => {
  const moveRead = { editor: {} };
  const screen = transactionScreen({ platform: 'web', record: { household_id: 'home' }, bank: { account: { household_id: 'home' } }, moveRead });
  screen.render();
  const shortcut = screen.render()('Pressable', ({ accessibilityLabel }) => accessibilityLabel?.startsWith('View account,'));
  const opener = {};
  shortcut.ref.current = opener;
  await shortcut.onPress({ currentTarget: opener });
  const [[, , fallback]] = screen.opened;
  screen.setFocused(false);
  screen.render();
  moveRead.editor.isFetching = true;
  screen.setFocused(true);
  screen.render();
  assert.equal(fallback(), null);
  moveRead.editor.isFetching = false;
  screen.render();
  assert.equal(fallback(), opener);
});

test('Back waits beyond the route focus deadline without moving focus to a previous session', async () => {
  for (const query of ['editor', 'accounts']) for (const changedReader of [false, true]) {
    const moveRead = { [query]: {} };
    const screen = transactionScreen({ platform: 'web', record: { household_id: 'home' },
      bank: { account: { household_id: 'home' } }, moveRead });
    const button = (render) => render('Pressable', ({ accessibilityLabel }) => accessibilityLabel?.startsWith('View account,'));
    screen.render();
    const original = button(screen.render());
    await original.onPress({ currentTarget: {} });
    screen.setFocused(false);
    screen.render();
    moveRead[query].isFetching = true;
    screen.setFocused(true);
    assert.equal(button(screen.render()).disabled, true);
    screen.advanceClock(1_200);
    screen.expireTimers();
    assert.deepEqual(screen.focusedControls, []);

    const remounted = {};
    screen.webControls.set(original.nativeID, remounted);
    if (changedReader) screen.setSessionCurrent(false);
    moveRead[query].isFetching = false;
    screen.render();
    screen.render();
    assert.deepEqual(screen.focusedControls, changedReader ? [] : [remounted]);
  }
});

test('Back focuses the error heading after a failed account return read settles in the original scope', async () => {
  for (const platform of ['web', 'android']) for (const changedReader of [false, true]) {
    const moveRead = { editor: {}, accounts: {} };
    const screen = transactionScreen({ platform, record: { household_id: 'home' },
      bank: { account: { household_id: 'home' } }, moveRead });
    screen.render();
    await screen.render()('Pressable', ({ accessibilityLabel }) => accessibilityLabel?.startsWith('View account,')).onPress({ currentTarget: {} });
    screen.setFocused(false);
    screen.render();
    moveRead.editor.isError = true;
    moveRead.accounts.isFetching = true;
    screen.setFocused(true);
    const heading = {};
    screen.render()('ModalHeader').titleRef.current = heading;
    assert.deepEqual(screen.focusedControls, []);
    if (changedReader) screen.setSessionCurrent(false);
    moveRead.accounts.isFetching = false;
    screen.render();
    assert.deepEqual(screen.focusedControls, changedReader ? [] : [heading]);
  }
});

test('saved bank transfer legs name the current account before the counterpart loads', async () => {
  for (const [transferId, amount, label] of [
    ['bank-counterpart', -1200, 'View sending account'], ['bank-counterpart', 1200, 'View receiving account'],
    ['bank-counterpart', 0, 'View account'], [null, -1200, 'View account'],
  ]) {
    const screen = transactionScreen({ record: { household_id: 'home', plaid_transaction_id: 'bank-entry',
      transfer_pair_id: transferId, amount_cents: amount }, bank: { account: { household_id: 'home' } }, pair: { status: { isFetching: true } } });
    screen.render();
    const button = screen.render()('Pressable', ({ accessibilityLabel }) => accessibilityLabel === `${label}, Checking`);
    assert.equal(button.children[0].props.children, label);
    await button.onPress({ currentTarget: {} });
    assert.deepEqual(screen.opened.at(-1)[0], { pathname: '/account/[id]', params: { id: 'checking' } });
  }
});

test('an allocation opens its original split as a separate screen and keeps the unsaved allocation on return', () => {
  const allocation = transactionScreen({
    record: { id: 'allocation', parent_id: 'purchase', household_id: 'home' },
    accountOwner: 'partner', visibility: 'family', bank: { account: { household_id: 'home' } },
  });
  allocation.render();
  allocation.render()('Field', 'Description').onChangeText('Corrected allocation');
  const button = allocation.render()('Button', 'Open split editor');
  const opener = {};
  assert.equal(button.disabled, false);
  button.ref.current = opener;
  button.onPress({ currentTarget: opener });
  const [[route, pressed, returnFocus]] = allocation.opened;
  assert.deepEqual(route, { pathname: '/transaction/[id]', params: { id: 'purchase', focus: 'split' } });
  assert.equal(pressed, opener);
  assert.equal(returnFocus(), opener);
  assert.deepEqual(allocation.removals, []);

  allocation.setFocused(false);
  allocation.render();
  allocation.receiveRevision({ amount_cents: -900, updated_at: 'split-edited' });
  allocation.setFocused(true);
  const returned = allocation.render();
  assert.equal(returned('Field', 'Description').value, 'Corrected allocation');
  assert.equal(returned('TransactionFormHeader').disabled, true);
  assert.match(returned('ErrorNotice').message, /related records changed/);
  allocation.back({ type: 'POP', target: 'root-stack' });
  const draft = allocation.render();
  assert.equal(draft('LedgerActionDialog').title, 'Discard changes?');
  assert.equal(draft('Field', 'Description').value, 'Corrected allocation');
});

test('the original editor reveals and focuses the split, and a stale or private original stays unavailable', () => {
  const restricted = transactionScreen({
    record: { id: 'allocation', parent_id: 'purchase', household_id: 'home' },
    accountOwner: 'partner', visibility: 'private', bank: { account: { household_id: 'home' } },
  });
  restricted.render();
  assert.equal(restricted.render()('Button', 'Open split editor'), undefined);

  const revoked = transactionScreen({ record: { id: 'allocation', parent_id: 'purchase', household_id: 'home' },
    bank: { account: { household_id: 'home' } } });
  revoked.render();
  const previousButton = revoked.render()('Button', 'Open split editor');
  revoked.setEditAccess({ revision: 4 });
  previousButton.onPress({ currentTarget: {} });
  assert.deepEqual(revoked.opened, []);

  const denied = transactionScreen({ record: { id: 'purchase' }, focus: 'split', unavailable: true });
  const blocked = denied.render();
  assert.equal(blocked('TransactionSplitEditor'), undefined);
  assert.equal(blocked('ErrorNotice').message, 'Could not open the original transaction to edit its split.');

  const original = transactionScreen({ record: { id: 'purchase', has_splits: true }, focus: 'split' });
  original.render();
  const get = original.render();
  const editor = get('TransactionSplitEditor');
  assert.equal(editor.parent.id, 'purchase');
  const heading = {};
  editor.headingRef.current = heading;
  const scrolls = [];
  const content = {};
  get('ScrollView').ref.current = { scrollTo: (options) => scrolls.push(options) };
  get('ScrollView').innerViewRef.current = content;
  const wrapper = get('View', (props) => props.children?.type === 'TransactionSplitEditor');
  wrapper.ref.current = { measureLayout: (relativeTo, callback) => {
    assert.equal(relativeTo, content);
    callback(0, 412);
  } };
  editor.onHeadingLayout();
  wrapper.onLayout();
  assert.deepEqual(scrolls, [{ y: 412, animated: false }]);
  assert.deepEqual(original.focusedControls, [heading]);
  get('TransactionFormHeader').onClose();
  assert.deepEqual(original.dismissed, [true]);
});

test('focusing a web split leaves its scroll animation in control of the viewport', () => {
  const screen = transactionScreen({ platform: 'web', record: { id: 'purchase', has_splits: true }, focus: 'split' });
  screen.setMotionAllowed(true);
  screen.render();
  const get = screen.render();
  const editor = get('TransactionSplitEditor');
  const events = [];
  const content = {};
  get('ScrollView').ref.current = { getInnerViewNode: () => content, scrollTo: (options) => events.push(options) };
  const wrapper = get('View', (props) => props.children?.type === 'TransactionSplitEditor');
  wrapper.ref.current = { measureLayout: (relative, callback) => {
    assert.equal(relative, content);
    callback(0, 460);
  } };
  // The loading placeholder has layout but no heading yet.
  wrapper.onLayout();
  assert.deepEqual(events, []);
  editor.headingRef.current = { focus: (options) => events.push(options) };
  editor.onHeadingLayout();
  wrapper.onLayout();
  assert.deepEqual(events, [{ y: 460, animated: true }, { preventScroll: true }]);
});

test('removal from an allocation still reviews the original and every split part', () => {
  const allocation = transactionScreen({ record: { id: 'allocation', parent_id: 'purchase' }, preview: { splitParts: 2 } });
  allocation.render();
  allocation.render()('SegmentedControl', ({ value }) => value === 'details').onChange('actions');
  allocation.render()('Button', 'Remove original transaction').onPress();
  const dialog = allocation.render()('LedgerActionDialog');
  assert.equal(dialog.title, 'Remove the original transaction?');
  assert.match(dialog.children.find((entry) => entry?.type === 'Text').props.children.join(''),
    /removes the original transaction and its 2 split parts/);
  assert.deepEqual(allocation.removals, []);
});

test('receipt requests never open an allocation gallery or expose receipts to a family reader', () => {
  const allocation = { id: 'allocation', parent_id: 'purchase' };
  const owner = transactionScreen({ record: allocation, focus: 'add-receipt' });
  owner.render();
  owner.render();
  const get = owner.render();
  assert.ok(get('Button', 'View receipts'));
  assert.equal(get('TransactionReceipt'), undefined);
  assert.deepEqual(owner.opened, []);

  for (const record of [allocation, { id: 'purchase' }]) {
    const reader = transactionScreen({ record, focus: 'receipt', accountOwner: 'partner' });
    reader.render();
    reader.render();
    const view = reader.render();
    assert.equal(view('Button', 'View receipts'), undefined);
    assert.equal(view('Button', 'Receipts'), undefined);
    assert.equal(view('TransactionReceipt'), undefined);
    assert.deepEqual(reader.opened, []);
  }
});

test('an unavailable original shows receipt recovery and opens the same original after a successful retry', async () => {
  const allocation = transactionScreen({ record: { id: 'allocation', parent_id: 'purchase' } });
  allocation.render();
  allocation.render()('Button', 'View receipts').onPress({ currentTarget: {} });
  const [[{ params }]] = allocation.opened;
  const missing = transactionScreen({ record: { id: params.id }, focus: params.focus, unavailable: true });
  const view = missing.render();
  assert.equal(view('TransactionReceipt'), undefined);
  const error = view('ErrorNotice');
  assert.equal(error.message, 'Could not open the transaction to check its receipts.');
  missing.restoreAccess();
  error.onRetry();
  await missing.finishEditorRead();
  missing.render();
  assert.equal(missing.render()('TransactionReceipt').transactionId, 'purchase');
});

test('ordinary transactions retain the receipt button and Record and add receipt handoff', () => {
  const normal = transactionScreen();
  normal.render();
  const view = normal.render();
  assert.equal(view('Button', 'View receipts'), undefined);
  view('Button', 'Receipts').onPress();
  assert.equal(normal.render()('TransactionReceipt').transactionId, 'transaction');

  const recorded = transactionScreen({ focus: 'add-receipt' });
  recorded.render();
  recorded.render();
  const added = recorded.render()('TransactionReceipt');
  assert.equal(added.initiallyAdding, true);
  assert.equal(added.canAttach, true);

  const pending = transactionScreen({ focus: 'add-receipt', record: { is_pending: true } });
  pending.render();
  pending.render();
  assert.equal(pending.render()('TransactionReceipt'), undefined);
});

test('closing the receipt dialog restores its launcher on web and native', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const screen = transactionScreen({ platform });
    screen.render();
    const opener = screen.render()('Button', 'Receipts');
    const control = {};
    opener.ref.current = control;
    opener.onPress();
    const opened = screen.render();
    assert.equal(opened('DialogFocusReturn').fallback, opener.ref);
    opened('TransactionReceipt').onClose();
    assert.equal(screen.render()('TransactionReceipt'), undefined);
    assert.deepEqual(screen.focusedControls, platform === 'web' ? [] : [control]);
  }
});

function reviewRemoval(screen) {
  screen.render();
  screen.render()('SegmentedControl').onChange('actions');
  screen.render()('Button', 'Remove transaction').onPress();
  return screen.render();
}

function confirmRemoval(screen) {
  reviewRemoval(screen)('Button', (props) => props.label === 'Remove transaction' && 'loading' in props).onPress();
  return screen.finishAction();
}

function manualTransferScreen({ visibility = 'private', destinationType = 'credit', preview = {}, lostRemoval = false, routeFocus } = {}) {
  return transactionScreen({
    platform: routeFocus ? 'web' : 'ios',
    visibility,
    context: { manually_recorded_pair: true, counterpart_updated_at: 'pair-revision' },
    record: { household_id: 'home', transfer_pair_id: 'paired' },
    bank: { account: { household_id: 'home', is_manual: true } },
    pair: {
      profile: { id: 'reader', household_id: 'home' },
      transaction: { id: 'paired', account_id: 'card', household_id: 'home', currency: 'USD',
        amount_cents: 1200, transfer_pair_id: 'transaction', updated_at: 'pair-revision' },
      account: { id: 'card', owner_user_id: 'reader', name: 'Card', is_manual: true, type: destinationType, visibility: 'private',
        household_id: 'home', updated_at: 'card-revision' },
      removalPreview: {
        source_id: 'transaction', source_revision: 'reviewed-revision', source_account_id: 'checking', source_account_revision: 'source-revision',
        destination_id: 'paired', destination_revision: 'pair-revision', destination_account_id: 'card', destination_account_revision: 'card-revision',
        review_revision: 'exact-transfer-review', blocked_reason: null, ...preview,
      },
      lostRemoval, routeFocus,
    },
  });
}

test('closing the other transfer entry returns to the original Activity row', () => {
  const focus = createModalRouteFocus();
  const activity = { key: 'tabs', name: '(tabs)', state: { routes: [{ key: 'activity', name: 'transactions' }] } };
  const path = '/transactions?review=1';
  const opener = {};
  const routeName = 'transaction/[id]';
  const first = { routes: [activity, { key: 'source', name: routeName, params: { id: 'transaction' } }] };
  focus.arm({ routes: [activity] }, 'activity', path, { name: routeName, id: 'transaction' }, opener);
  focus.observe(first);
  const screen = manualTransferScreen({ routeFocus: {
    remember: ({ params }) => focus.replace(first, 'source', { name: routeName, id: params.id }),
    navigate: ({ params }) => focus.observe({ routes: [activity, { key: 'destination', name: routeName, params }] }),
  } });
  screen.render();
  screen.render()('SegmentedControl').onChange('actions');
  screen.render()('TransferMatchPanel').onOpenPair();
  assert.deepEqual(screen.replaced, [{ pathname: '/transaction/[id]', params: { id: 'paired' } }]);
  assert.equal(focus.pending(), null);
  focus.observe({ routes: [activity] });
  assert.equal(focus.pending()?.focus, opener);
  assert.equal(focus.matches({ routes: [activity] }, path), true);
});

test('removing a recorded transfer requires a clean draft and reviews both accounts before replaying a lost response', async () => {
  const screen = manualTransferScreen({ visibility: 'family', lostRemoval: true });
  screen.render();
  screen.render()('Field', 'Description').onChangeText('Unsaved');
  screen.render()('SegmentedControl').onChange('actions');
  assert.equal(screen.render()('Button', 'Remove transfer').disabled, true);
  screen.render()('TransferMatchPanel').onOpenPair();
  assert.deepEqual(screen.replaced, []);
  screen.render()('Button', 'Reset form').onPress();
  screen.render()('Button', 'Discard edits and reset').onPress();
  screen.render()('TransferMatchPanel').onOpenPair();
  assert.deepEqual(screen.replaced, [{ pathname: '/transaction/[id]', params: { id: 'paired' } }]);
  screen.render()('Button', 'Remove transfer').onPress();
  let get = screen.render();
  assert.ok(get('LedgerActionDialog', ({ title }) => title === 'Remove both transfer entries?'));
  assert.ok(get('Text', ({ children }) => Array.isArray(children) && children.join('') === 'From Checking'));
  assert.ok(get('Text', ({ children }) => Array.isArray(children) && children.join('') === 'To Card'));
  assert.ok(get('Text', ({ children }) => /everyone who can see either account/.test(String(children))));
  assert.ok(get('Text', ({ children }) => /can’t undo this removal.*keeps a record of both entries/.test(String(children))));
  assert.ok(get('Text', ({ children }) => /statement matched to this payment/.test(String(children))));
  assert.equal(get('Button', 'Remove transaction'), undefined);
  const confirm = get('Button', (props) => props.label === 'Remove transfer' && 'loading' in props);
  confirm.onPress();
  confirm.onPress();
  await screen.finishAction();
  get = screen.render();
  assert.equal(get('ModalHeader').title, 'Transfer removal unconfirmed');
  assert.equal(get('Button', 'Undo removal'), undefined);
  assert.deepEqual(screen.transferRemovals, [{ id: 'transaction', reviewRevision: 'exact-transfer-review', requestId: 'fixed-removal-id' }]);
  get('Button', 'Check removal').onPress();
  await screen.finishAction();
  assert.equal(screen.render()('ModalHeader').title, 'Transfer removed');
  assert.deepEqual(screen.transferRemovals, [screen.transferRemovals[0], screen.transferRemovals[0]]);
  assert.deepEqual(screen.removals, []);
});

test('paired removal cannot proceed on an account revision mismatch or attached receipt', () => {
  for (const [preview, message] of [[{ destination_account_revision: 'changed' }, /changed or is unavailable/],
    [{ blocked_reason: 'receipt' }, /has a receipt/]]) {
    const screen = manualTransferScreen({ preview });
    screen.render();
    screen.render()('SegmentedControl').onChange('actions');
    screen.render()('Button', 'Remove transfer').onPress();
    const get = screen.render();
    assert.ok(get('ErrorNotice', (props) => message.test(props.message)));
    const confirm = get('Button', (props) => props.label === 'Remove transfer' && 'loading' in props);
    assert.equal(confirm.disabled, true);
    confirm.onPress();
    assert.deepEqual(screen.transferRemovals, []);
  }
});

test('a recorded transfer to a manual investment presents paired removal', async () => {
  const screen = manualTransferScreen({ destinationType: 'investment' });
  screen.render();
  screen.render()('SegmentedControl').onChange('actions');
  const actions = screen.render();
  assert.equal(actions('Button', 'Remove transaction'), undefined);
  actions('Button', 'Remove transfer').onPress();
  const review = screen.render();
  assert.ok(review('LedgerActionDialog', ({ title }) => title === 'Remove both transfer entries?'));
  review('Button', (props) => props.label === 'Remove transfer' && 'loading' in props).onPress();
  await screen.finishAction();
  assert.equal(screen.transferRemovals.length, 1);
  assert.deepEqual(screen.removals, []);
});

function chooseMove(screen) {
  screen.render();
  screen.render()('SegmentedControl').onChange('actions');
  screen.render()('Button', 'Move to another account').onPress();
  return screen.render()('LedgerActionChoice', 'Wallet');
}

async function reviewMove(screen) {
  await chooseMove(screen).onPress();
  return screen.render();
}

test('move authorization is prepared once per explicit destination choice and canceled reviews cannot submit', async () => {
  const gate = Promise.withResolvers();
  const screen = transactionScreen({ moveTarget: true, moveRead: { prepare: () => gate.promise } });
  const choice = chooseMove(screen);
  assert.equal(screen.preparations.length, 0);
  const waiting = choice.onPress();
  await choice.onPress();
  assert.equal(screen.preparations.length, 1);
  const checking = screen.render();
  assert.ok(checking('Loading', 'Checking this move…'));
  assert.equal(checking('Button', 'Move transaction'), undefined);
  checking('Button', 'Cancel move').onPress();
  await waiting;
  assert.equal(screen.preparations[0].signal.aborted, true);
  gate.resolve();
  assert.equal(screen.render()('LedgerActionDialog'), undefined);
  await choice.onPress();
  assert.equal(screen.preparations.length, 1);
  const review = await reviewMove(screen);
  const old = review('Button', 'Move transaction');
  review('Button', 'Choose another account').onPress();
  old.onPress();
  assert.deepEqual(screen.moves, []);
  await screen.render()('LedgerActionChoice', 'Wallet').onPress();
  old.onPress();
  assert.deepEqual(screen.moves, []);
  screen.render()('Button', 'Move transaction').onPress();
  await screen.finishAction();
  assert.equal(screen.moves.length, 1);
  assert.equal(screen.moves[0].requestId, 'issued-3');
  assert.equal('requestId' in screen.preparations[0].selection, false);
});

test('returning to move choices refreshes the review generation and only current choices can prepare', async () => {
  const refreshed = [];
  const moveRead = { refresh: (key) => refreshed.push(key) };
  const screen = transactionScreen({ moveTarget: true, moveRead });
  const withGeneration = (generation) => {
    screen.moveTargets[0] = { ...screen.moveTargets[0], review_generation: generation };
  };
  withGeneration(1);
  const original = chooseMove(screen);
  moveRead.prepare = async () => withGeneration(2);
  await original.onPress();
  const authorized = screen.render();
  assert.equal(authorized('Button', 'Move transaction').disabled, false);
  refreshed.length = 0;
  authorized('Button', 'Choose another account').onPress();
  assert.deepEqual(refreshed, ['accounts', 'transaction-move-preview']);
  screen.render();
  await original.onPress();
  assert.equal(screen.preparations.length, 1);

  moveRead.prepare = async () => withGeneration(3);
  await screen.render()('LedgerActionChoice', 'Wallet').onPress();
  assert.equal(screen.preparations[1].selection.target.review_generation, 2);
  screen.render()('Button', 'Move transaction').onPress();
  await screen.finishAction();
  assert.equal(screen.moves[0].requestId, 'issued-2');
});

test('an issued move review waits for refreshing accounts or preview before allowing the same move', async () => {
  for (const resource of ['accounts', 'transaction-move-preview']) {
    const issued = Promise.withResolvers();
    const moveRead = { prepare: () => issued.promise };
    const screen = transactionScreen({ moveTarget: true, moveRead });
    screen.moveTargets[0].review_generation = 1;
    const preparation = chooseMove(screen).onPress();
    moveRead[resource] = { isFetching: true };
    issued.resolve();
    await preparation;

    const checking = screen.render();
    assert.ok(checking('Loading', 'Checking account details…'), resource);
    assert.ok(checking('Text', ({ children }) => String(children) === 'To ,Wallet'), resource);
    const pending = checking('Button', 'Move transaction');
    assert.equal(pending.disabled, true, resource);
    pending.onPress();
    assert.deepEqual(screen.moves, [], resource);

    screen.moveTargets[0] = { ...screen.moveTargets[0], review_generation: 2 };
    delete moveRead[resource];
    const confirm = screen.render()('Button', 'Move transaction');
    assert.equal(confirm.disabled, false, resource);
    confirm.onPress();
    await screen.finishAction();
    assert.equal(screen.preparations.length, 1, resource);
    assert.deepEqual(screen.moves, [{ ...screen.preparations[0].selection, requestId: 'issued-1' }], resource);
  }
});

test('a superseded, older or invalid move generation blocks the visible review and its captured confirmation', async () => {
  for (const generation of [12, 9, undefined, null, NaN, -1, 10.5, 2_147_483_648, '11']) {
    const screen = transactionScreen({ moveTarget: true });
    screen.moveTargets[0].review_generation = 10;
    const confirm = (await reviewMove(screen))('Button', 'Move transaction');
    assert.equal(confirm.disabled, false);

    screen.moveTargets[0] = { ...screen.moveTargets[0], review_generation: generation };
    confirm.onPress();
    assert.deepEqual(screen.moves, [], `captured confirmation at generation ${generation}`);
    const review = screen.render();
    assert.equal(review('Button', 'Move transaction').disabled, true, `visible confirmation at generation ${generation}`);
    assert.ok(review('ErrorNotice', ({ message }) => message.includes('Review the move again')));
  }
});

test('a move review superseded before preparation returns requires a fresh choice', async () => {
  const issued = Promise.withResolvers();
  const screen = transactionScreen({ moveTarget: true, moveRead: { prepare: () => issued.promise } });
  const preparation = chooseMove(screen).onPress();
  screen.moveTargets[0] = { ...screen.moveTargets[0], review_generation: 2 };
  issued.resolve();
  await preparation;

  const review = screen.render();
  assert.equal(review('Button', 'Move transaction'), undefined);
  assert.ok(review('ErrorNotice', ({ message }) => message.includes('Review the move again')));
  assert.equal(screen.preparations.length, 1);
  assert.deepEqual(screen.moves, []);
});

test('a move choice rejects invalid or exhausted generations but can confirm the last valid authorization', async () => {
  for (const generation of [undefined, -1, 1.5, 2_147_483_647]) {
    const screen = transactionScreen({ moveTarget: true });
    screen.moveTargets[0].review_generation = generation;
    await chooseMove(screen).onPress();
    assert.deepEqual(screen.preparations, [], `choice at generation ${generation}`);
  }

  const screen = transactionScreen({ moveTarget: true });
  screen.moveTargets[0].review_generation = 2_147_483_646;
  await reviewMove(screen);
  screen.moveTargets[0] = { ...screen.moveTargets[0], review_generation: 2_147_483_647 };
  const confirm = screen.render()('Button', 'Move transaction');
  assert.equal(confirm.disabled, false);
  confirm.onPress();
  await screen.finishAction();
  assert.deepEqual(screen.moves, [{ ...screen.preparations[0].selection, requestId: 'issued-1' }]);
});

test('an issued move cannot submit when the refresh finds a different destination or visibility', async () => {
  const changes = [
    ['accounts', (screen) => { screen.accountRows[1].visibility = 'family'; }],
    ['transaction-move-preview', (screen) => {
      screen.moveTargets[0] = { ...screen.moveTargets[0], destination_id: 'cash' };
    }],
  ];
  for (const [resource, change] of changes) {
    const issued = Promise.withResolvers();
    const moveRead = { prepare: () => issued.promise };
    const screen = transactionScreen({ moveTarget: true, moveRead });
    const preparation = chooseMove(screen).onPress();
    moveRead[resource] = { isFetching: true };
    issued.resolve();
    await preparation;
    assert.ok(screen.render()('Loading', 'Checking account details…'), resource);

    change(screen);
    delete moveRead[resource];
    const review = screen.render();
    assert.ok(review('ErrorNotice', ({ message }) => message.includes('Review the move again')), resource);
    const confirm = review('Button', 'Move transaction');
    assert.equal(confirm.disabled, true, resource);
    confirm.onPress();
    assert.deepEqual(screen.moves, [], resource);
    assert.equal(screen.preparations.length, 1, resource);
  }
});

test('an obsolete, interrupted or timed-out move review cannot expose an actionable confirmation', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const change of ['reader', 'scope', 'accounts', 'transaction', 'blur', 'timeout', 'stale']) {
    const gate = Promise.withResolvers();
    const screen = transactionScreen({ moveTarget: true, moveRead: { prepare: () => gate.promise } });
    const waiting = chooseMove(screen).onPress();
    if (change === 'reader') screen.setSessionCurrent(false);
    if (change === 'scope') screen.setEditAccess({ revision: 4 });
    if (change === 'accounts') screen.accountRows[1].updated_at = 'different';
    if (change === 'transaction') screen.receiveRevision({ updated_at: 'different' });
    if (change === 'blur') { screen.setFocused(false); screen.setFocused(true); }
    if (change === 'timeout') t.mock.timers.tick(15_000);
    if (change === 'stale') gate.reject(Object.assign(new Error('Changed'), { code: '40001' }));
    else gate.resolve();
    await waiting;
    const result = screen.render();
    assert.equal(result('Button', 'Move transaction'), undefined, change);
    assert.deepEqual(screen.moves, [], change);
    if (change === 'timeout') {
      assert.ok(screen.preparations[0].signal.aborted);
      const retry = result('ErrorNotice', ({ message }) => message.startsWith('Could not check this move'));
      retry.onRetry();
      assert.equal(screen.preparations.length, 1);
      await screen.render()('LedgerActionChoice', 'Wallet').onPress();
      assert.equal(screen.preparations.length, 2);
      assert.ok(screen.render()('Button', 'Move transaction'));
    }
    if (change === 'stale') assert.ok(result('ErrorNotice', ({ message }) => message.includes('Review the move again')));
  }
});

test('a prepared move cannot submit after replacement access or closing the review', async () => {
  for (const change of ['reader', 'scope', 'close']) {
    const screen = transactionScreen({ moveTarget: true });
    const review = await reviewMove(screen);
    if (change === 'reader') screen.setSessionCurrent(false);
    if (change === 'scope') screen.setEditAccess({ revision: 4 });
    if (change === 'close') review('Button', 'Cancel move').onPress();
    review('Button', 'Move transaction').onPress();
    assert.deepEqual(screen.moves, [], change);
  }
});

test('captured move choices and confirmations use the live eligibility reads', async () => {
  const cases = [
    ['accounts refreshing', (read) => { read.accounts = { isFetching: true }; }],
    ['accounts failed', (read) => { read.accounts = { isSuccess: false, isError: true }; }],
    ['source revision changed', (_read, screen) => { screen.accountRows[0].updated_at = 'different'; }],
    ['destination revision changed', (_read, screen) => { screen.accountRows[1].updated_at = 'different'; }],
    ['preview refreshing', (read) => { read['transaction-move-preview'] = { isFetching: true }; }],
    ['preview failed', (read) => { read['transaction-move-preview'] = { isSuccess: false, isError: true }; }],
    ['destination removed from preview', (_read, screen) => { screen.moveTargets.pop(); }],
    ['preview revision changed', (_read, screen) => {
      screen.moveTargets[0] = { ...screen.moveTargets[0], destination_revision: 'different' };
    }],
  ];
  for (const [name, change] of cases) {
    const chooserRead = {};
    const chooser = transactionScreen({ moveTarget: true, moveRead: chooserRead });
    const choice = chooseMove(chooser);
    change(chooserRead, chooser);
    await choice.onPress();
    assert.deepEqual(chooser.preparations, [], name);

    const confirmationRead = {};
    const confirmation = transactionScreen({ moveTarget: true, moveRead: confirmationRead });
    const confirm = (await reviewMove(confirmation))('Button', 'Move transaction');
    assert.equal(confirm.disabled, false, name);
    change(confirmationRead, confirmation);
    confirm.onPress();
    assert.deepEqual(confirmation.moves, [], name);
    assert.equal(confirmation.render()('Button', 'Move transaction').disabled, true, name);
  }
});

test('a manual move shows the reviewed source and destination and reopens the same transaction after saving', async () => {
  const screen = transactionScreen({ moveTarget: true });
  const review = await reviewMove(screen);
  assert.ok(review('Text', ({ children }) => String(children).includes('From ,Checking')));
  assert.ok(review('Text', ({ children }) => String(children).includes('To ,Wallet')));
  assert.deepEqual(screen.moves, []);
  review('Button', 'Move transaction').onPress();
  await screen.finishAction();
  assert.deepEqual(screen.moves, [{
    id: 'transaction', revision: 'reviewed-revision', requestId: 'issued-1',
    target: { source_id: 'checking', source_revision: 'source-revision',
      destination_id: 'wallet', destination_revision: 'destination-revision', review_generation: 0 },
  }]);
  const saved = screen.render();
  assert.equal(saved('LedgerActionDialog'), undefined);
  assert.ok(saved('Text', ({ children }) => String(children).startsWith('Wallet')));
  assert.ok(saved('Text', ({ children }) => children === 'Transaction moved.'));
});

test('the editor delivers a confirmed move to its Activity origin only under the current access revision', async () => {
  for (const revoke of [false, true]) {
    const screen = transactionScreen({ moveTarget: true, activityEdit: 'activity-origin', record: { household_id: 'home' },
      bank: { account: { household_id: 'home' } } });
    screen.accountRows.at(-1).household_id = 'home';
    (await reviewMove(screen))('Button', 'Move transaction').onPress();
    assert.deepEqual(screen.editDeliveries, []);
    if (revoke) screen.setEditAccess({ revision: 4 });
    await screen.finishAction();
    if (revoke) assert.deepEqual(screen.editDeliveries, []);
    else {
      const [receipt] = screen.editDeliveries;
      assert.equal(receipt.token, 'activity-origin');
      assert.equal(receipt.result, 'moved');
      assert.equal(receipt.sourceAccountId, 'checking');
      assert.equal(receipt.entry.id, 'transaction');
      assert.equal(receipt.entry.account_id, 'wallet');
    }
  }
});

test('checking a lost move reply reports the reviewed destination to Activity exactly once', async () => {
  for (const [accountId, message] of [
    ['wallet', 'Transaction moved.'],
    ['cash', 'The move completed. Review the current account.'],
    ['checking', 'The move completed. Review the current account.'],
  ]) {
    const screen = transactionScreen({ moveTarget: true, activityEdit: 'activity-origin', moveError: new Error('Lost response'),
      moveRead: { checkOutcome: async () => 'moved' }, record: { household_id: 'home' },
      bank: { account: { household_id: 'home' } } });
    screen.accountRows.at(-1).household_id = 'home';
    (await reviewMove(screen))('Button', 'Move transaction').onPress();
    await screen.finishAction();
    assert.deepEqual(screen.editDeliveries, []);

    screen.receiveRevision({ account_id: accountId, updated_at: 'saved-revision' });
    await screen.render()('Button', 'Check saved transaction').onPress();
    await screen.readEditor();
    assert.deepEqual(screen.moveChecks, screen.moves);
    assert.equal(screen.moves.length, 1);
    screen.render();
    const notice = (render) => render('Text', ({ role, children }) => role === 'status' && children === message);
    assert.equal(notice(screen.render()).accessibilityLiveRegion, 'polite');
    if (accountId !== 'wallet') assert.deepEqual(screen.editDeliveries, []);
    else {
      assert.equal(screen.editDeliveries.length, 1);
      const [receipt] = screen.editDeliveries;
      assert.equal(receipt.token, 'activity-origin');
      assert.equal(receipt.result, 'moved');
      assert.equal(receipt.sourceAccountId, 'checking');
      assert.equal(receipt.entry.id, 'transaction');
      assert.equal(receipt.entry.account_id, 'wallet');
    }
    screen.receiveRevision({ notes: 'Changed again', updated_at: 'newer-revision' });
    assert.equal(notice(screen.render()), undefined);
  }
});

test('move and removal confirmations identify the exact entry before any change', async () => {
  for (const [open, amount] of [[reviewMove, -5725], [reviewRemoval, 3480]]) {
    const screen = transactionScreen({ moveTarget: true, record: {
      description: 'Market receipt', date: '2026-12-12', currency: 'CAD', amount_cents: amount,
    } });
    const review = await open(screen);
    const dialog = review('LedgerActionDialog');
    const inside = [];
    function visit(node) {
      if (Array.isArray(node)) { node.forEach(visit); return; }
      if (!node?.props) return;
      inside.push(node);
      visit(node.props.children);
    }
    visit(dialog.children);
    const contains = (text) => inside.some(({ type, props }) => type === 'Text' && String(props.children).includes(text));
    assert.ok(contains('Market receipt'));
    assert.ok(contains('2026-12-12'));
    assert.ok(contains('Checking'));
    assert.ok(inside.some(({ type, props }) => type === 'TransactionAmount' && props.cents === amount && props.currency === 'CAD'));
    assert.deepEqual(screen.moves, []);
    assert.deepEqual(screen.removals, []);
  }
});

test('a blurred editor leaves the checked move for a focused read and reports the outcome only once', async () => {
  for (const outcome of ['moved', 'retired']) {
    const moveRead = { checkOutcome: async () => outcome };
    const workspace = { store: createTransactionMoveRecovery(), reader: {} };
    const screen = transactionScreen({ moveTarget: true, moveWorkspace: workspace, activityEdit: 'activity-origin',
      moveError: new Error('Lost response'), moveRead, record: { household_id: 'home' }, bank: { account: { household_id: 'home' } } });
    screen.accountRows.at(-1).household_id = 'home';
    (await reviewMove(screen))('Button', 'Move transaction').onPress();
    await screen.finishAction();
    screen.render()('Button', 'Close move review').onPress();
    await screen.finishEditorRead();
    const started = Promise.withResolvers();
    const response = Promise.withResolvers();
    moveRead.editorWait = () => { started.resolve(); return response.promise; };
    if (outcome === 'moved') screen.receiveRevision({ account_id: 'wallet', updated_at: 'saved-revision' });
    const checking = screen.render()('Button', 'Check saved transaction').onPress();
    await started.promise;
    screen.setFocused(false);
    screen.render();
    response.resolve();
    await checking;
    delete moveRead.editorWait;
    const message = outcome === 'moved' ? 'Transaction moved.' : 'This move didn’t go through.';
    const notice = () => screen.render()('Text', ({ role, children }) => role === 'status' && children === message);
    assert.equal(notice(), undefined);
    assert.equal(workspace.store.read('transaction')?.status, outcome === 'moved' ? 'recovered' : 'retired');
    assert.deepEqual(screen.editDeliveries, []);
    screen.setFocused(true);
    screen.render();
    await screen.finishEditorRead();
    screen.render();
    assert.equal(notice()?.accessibilityLiveRegion, 'polite');
    assert.equal(workspace.store.read('transaction'), null);
    await screen.readEditor();
    assert.equal(screen.editDeliveries.length, outcome === 'moved' ? 1 : 0);
    assert.equal(screen.moves.length, 1);
    assert.equal(screen.moveChecks.length, 1);
  }
});

test('a pending move check keeps verified account labels without offering a retry or exposing changed accounts', async () => {
  const outcome = Promise.withResolvers();
  const screen = transactionScreen({ moveTarget: true, moveError: new Error('Lost response'),
    moveRead: { checkOutcome: () => outcome.promise }, record: { household_id: 'home' }, bank: { account: { household_id: 'home' } } });
  screen.accountRows.at(-1).household_id = 'home';
  (await reviewMove(screen))('Button', 'Move transaction').onPress();
  await screen.finishAction();
  screen.render()('Button', 'Close move review').onPress();
  await screen.finishEditorRead();
  const checking = screen.render()('Button', 'Check saved transaction').onPress();
  const label = (render, value) => render('Text', ({ children }) => Array.isArray(children) && children.join('') === value);
  const verifying = screen.render();
  assert.ok(label(verifying, 'From Checking'));
  assert.ok(label(verifying, 'To Wallet'));
  assert.equal(verifying('Button', 'Retry move'), undefined);
  screen.accountRows.at(-1).visibility = 'family';
  const changed = screen.render();
  assert.equal(label(changed, 'To Wallet'), undefined);
  assert.equal(label(changed, 'From Checking'), undefined);
  outcome.resolve('retired');
  await checking;
  assert.equal(screen.moves.length, 1);
});

test('a second editor changing the entry retires a move confirmation and any earlier success notice', async () => {
  const screen = transactionScreen({ moveTarget: true });
  (await reviewMove(screen))('Button', 'Move transaction').onPress();
  await screen.finishAction();
  const success = ({ children }) => children === 'Transaction moved.';
  assert.ok(screen.render()('Text', success));
  screen.receiveRevision({ account_id: 'checking', updated_at: 'changed-elsewhere' });
  screen.render();
  assert.equal(screen.render()('Text', success), undefined);
});

test('a removal whose entry changed elsewhere offers a new review and suppresses stale Undo promises', () => {
  const screen = transactionScreen({ canUndoRemoval: true });
  reviewRemoval(screen);
  screen.receiveRevision({ amount_cents: -1500, updated_at: 'changed-elsewhere' });
  const reviewed = screen.render();
  const remove = reviewed('Button', (props) => props.label === 'Remove transaction' && 'loading' in props);
  assert.equal(remove.disabled, true);
  assert.ok(reviewed('ErrorNotice', ({ message }) => message.includes('Review it again before removing')).onRetry);
  assert.equal(reviewed('Text', ({ children }) => /most recent removal/.test(String(children))), undefined);
  remove.onPress();
  assert.deepEqual(screen.removals, []);
});

test('a stale destination reloads both account labels and server choices before the next move', async () => {
  let renamed = false;
  const refreshed = new Set();
  const moveRead = { refresh: (resource, rows, targets) => {
    if (!renamed) return;
    refreshed.add(resource);
    if (resource === 'accounts') Object.assign(rows[1], { name: 'New wallet', updated_at: 'second-revision' });
    if (resource === 'transaction-move-preview') targets[0] = { ...targets[0], destination_revision: 'second-revision' };
  } };
  const screen = transactionScreen({ moveTarget: true, moveRead,
    moveError: Object.assign(new Error('Revision changed'), { code: '40001' }) });
  (await reviewMove(screen))('Button', 'Move transaction').onPress();
  await screen.finishAction();
  renamed = true;
  screen.render()('ErrorNotice', ({ message }) => message.includes('Review the move again')).onRetry();
  await new Promise((resolve) => setImmediate(resolve));
  assert.deepEqual([...refreshed].sort(), ['accounts', 'transaction-move-preview']);
  const current = screen.render();
  if (!current('LedgerActionDialog')) current('Button', 'Move to another account').onPress();
  await screen.render()('LedgerActionChoice', 'New wallet').onPress();
  screen.render()('Button', 'Move transaction').onPress();
  await screen.finishAction();
  assert.equal(screen.moves[0].target.destination_revision, 'destination-revision');
  assert.equal(screen.moves[1].target.destination_revision, 'second-revision');
});

test('a failed account or move preview read at confirmation offers a retry instead of waiting forever', async () => {
  for (const resource of ['accounts', 'transaction-move-preview']) {
    const refreshed = new Set();
    const moveRead = { refresh: (key) => refreshed.add(key) };
    const screen = transactionScreen({ moveTarget: true, moveRead });
    await reviewMove(screen);
    refreshed.clear();
    moveRead[resource] = { isSuccess: false, isError: true };
    const failed = screen.render();
    assert.equal(failed('Button', 'Move transaction').disabled, true);
    assert.equal(failed('Loading', 'Checking account details…'), undefined);
    failed('ErrorNotice', ({ message }) => message.includes('Could not check eligible accounts')).onRetry();
    assert.deepEqual([...refreshed].sort(), ['accounts', 'transaction-move-preview']);
    assert.equal(screen.moves.length, 0);
  }
});

test('an unconfirmed move retries the same request and a stale move requires review', async () => {
  const interrupted = transactionScreen({ moveTarget: true, moveError: new Error('Network lost') });
  (await reviewMove(interrupted))('Button', 'Move transaction').onPress();
  await interrupted.finishAction();
  const recovery = interrupted.render();
  assert.equal(recovery('Button', 'Check saved transaction').variant, 'primary');
  assert.equal(recovery('Button', 'Retry move').variant, 'secondary');
  assert.ok(recovery('Text', ({ accessibilityLiveRegion, children }) =>
    accessibilityLiveRegion === 'polite' && /couldn’t confirm the move/.test(String(children))));
  recovery('Button', 'Retry move').onPress();
  await interrupted.finishAction();
  assert.equal(interrupted.moves.length, 2);
  assert.deepEqual(interrupted.moves[0], interrupted.moves[1]);

  const stale = transactionScreen({ moveTarget: true, moveError: Object.assign(new Error('Revision changed'), { code: '40001' }) });
  (await reviewMove(stale))('Button', 'Move transaction').onPress();
  await stale.finishAction();
  const blocked = stale.render();
  assert.equal(blocked('Button', 'Move transaction').disabled, true);
  assert.ok(blocked('ErrorNotice', ({ message }) => message.includes('Review the move again')).onRetry);
  assert.equal(stale.moves.length, 1);
});

test('closing an unconfirmed move keeps the account locked through a read of the original revision', async () => {
  for (const moveCommitted of [true, false]) {
    const accountRefreshes = [];
    const moveRead = { refresh: (key) => accountRefreshes.push(key) };
    const screen = transactionScreen({ moveTarget: true, moveCommitted, moveRead, moveError: new Error('Lost response'),
      record: { household_id: 'home' }, bank: { account: { household_id: 'home' } } });
    screen.accountRows.find(({ id }) => id === 'wallet').household_id = 'home';
    const confirm = (await reviewMove(screen))('Button', 'Move transaction');
    const reviewsBeforeMove = accountRefreshes.length;
    const preMoveRead = Promise.withResolvers();
    moveRead.editorWait = () => preMoveRead.promise;
    const oldRead = screen.readEditor();
    confirm.onPress();
    await screen.finishAction();
    assert.deepEqual(accountRefreshes.slice(reviewsBeforeMove), ['accounts']);
    preMoveRead.resolve();
    await oldRead;
    delete moveRead.editorWait;

    moveRead.editorFailure = true;
    screen.render()('LedgerActionDialog').onClose();
    await screen.finishEditorRead();
    const lock = screen.render();
    const account = (render) => render('Pressable', ({ accessibilityLabel }) => accessibilityLabel?.startsWith('View account,'));
    assert.equal(account(lock).disabled, true);
    account(lock).onPress({ currentTarget: {} });
    assert.deepEqual(screen.opened, []);

    moveRead.editorFailure = false;
    await lock('Button', 'Check saved transaction').onPress();
    await screen.finishEditorRead();
    assert.equal(screen.moves.length, 1);
    if (!moveCommitted) {
      const original = screen.render();
      assert.equal(screen.currentRecord().updated_at, 'reviewed-revision');
      assert.ok(original('Text', ({ children }) => children === 'We couldn’t confirm the move.'));
      assert.equal(original('Text', ({ role, children }) => role === 'status' && children === 'Transaction moved.'), undefined);
      assert.equal(account(original).disabled, true);
      assert.equal(original('TransactionSplitEditor').disabled, true);
      assert.equal(original('Button', 'Move to another account').disabled, true);
      original('Button', 'Move to another account').onPress();
      assert.equal(screen.render()('LedgerActionDialog'), undefined);
      assert.equal(original('Button', 'Retry move').disabled, false);
      screen.commitLostMove();
      await original('Button', 'Check saved transaction').onPress();
      await screen.finishEditorRead();
    }
    screen.render();
    const settled = screen.render();
    assert.equal(settled('TransactionSplitEditor').disabled, false);
    const confirmed = account(settled);
    assert.equal(confirmed.disabled, false);
    await confirmed.onPress({ currentTarget: {} });
    assert.deepEqual(screen.opened.at(-1)[0], { pathname: '/account/[id]', params: { id: 'wallet' } });
    assert.equal(screen.moves.length, 1);
    assert.equal(screen.invalidations.length, 1);
    const [{ queryKey, predicate }] = screen.invalidations;
    assert.deepEqual(queryKey, ['transactions']);
    assert.equal(predicate({ queryKey: ['transactions', { accountId: 'checking' }] }), true);
    assert.equal(predicate({ queryKey: ['transactions', { accountId: 'wallet' }] }), true);
    assert.equal(predicate({ queryKey: ['transactions', 'editor', 'reader', 'transaction'] }), false);
  }
});

test('a stalled move and its retry time out without retiring the original request or trusting a late result', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = Promise.withResolvers();
  const signals = [];
  const workspace = { store: createTransactionMoveRecovery(), reader: {} };
  const screen = transactionScreen({ moveWorkspace: workspace, moveTarget: true,
    moveRead: { writeWait: pending.promise, observeSignal: (signal) => signals.push(signal) },
    record: { household_id: 'home' }, bank: { account: { household_id: 'home' } } });
  screen.accountRows.at(-1).household_id = 'home';
  (await reviewMove(screen))('Button', 'Move transaction').onPress();
  for (let attempt = 0; attempt < 2; attempt++) {
    if (attempt) screen.render()('Button', 'Retry move').onPress();
    assert.equal(signals[attempt].aborted, false);
    t.mock.timers.tick(15_000);
    await screen.finishAction();
    assert.equal(signals[attempt].aborted, true);
    assert.equal(workspace.store.read('transaction').status, 'unconfirmed');
    assert.equal(screen.render()('Button', 'Close move review').disabled, false);
  }
  assert.deepEqual(screen.moves, [screen.moves[0], screen.moves[0]]);
  screen.render()('Button', 'Close move review').onPress();
  await screen.finishEditorRead();
  pending.resolve();
  await new Promise((resolve) => setImmediate(resolve));
  assert.equal(workspace.store.read('transaction').status, 'unconfirmed');
  assert.equal(screen.invalidations.length, 0);
  await screen.render()('Button', 'Check saved transaction').onPress();
  assert.deepEqual(screen.moveChecks, [screen.moves[0]]);
  assert.equal(screen.currentRecord().account_id, 'wallet');
  assert.equal(workspace.store.read('transaction'), null);
  assert.equal(screen.invalidations.length, 1);
});

test('a successful retry from a closed move review uses the original request', async () => {
  const screen = transactionScreen({ moveTarget: true, moveError: new Error('Lost response'),
    record: { household_id: 'home' }, bank: { account: { household_id: 'home' } } });
  screen.accountRows.find(({ id }) => id === 'wallet').household_id = 'home';
  (await reviewMove(screen))('Button', 'Move transaction').onPress();
  await screen.finishAction();
  screen.render()('Button', 'Close move review').onPress();
  await screen.finishEditorRead();
  assert.equal(screen.moves.length, 1);
  screen.render()('Button', 'Retry move').onPress();
  await screen.finishAction();
  assert.equal(screen.moves.length, 2);
  assert.deepEqual(screen.moves[1], screen.moves[0]);
  const checked = screen.render();
  assert.equal(checked('Button', 'Check saved transaction'), undefined);
  assert.equal(checked('Pressable', ({ accessibilityLabel }) => accessibilityLabel?.startsWith('View account,')).disabled, false);
  assert.equal(screen.currentRecord().account_id, 'wallet');
});

test('a reopened editor keeps the original move locked and shares its retry across concurrent editors', async () => {
  const workspace = { store: createTransactionMoveRecovery(), reader: {} };
  const makeScreen = (options = {}) => {
    const screen = transactionScreen({ moveWorkspace: workspace, moveTarget: true, record: { household_id: 'home' },
      bank: { account: { household_id: 'home' } }, ...options });
    screen.accountRows.at(-1).household_id = 'home';
    return screen;
  };
  const original = makeScreen({ moveError: new Error('Lost response') });
  const existing = makeScreen();
  const otherConfirmation = (await reviewMove(existing))('Button', 'Move transaction');
  (await reviewMove(original))('Button', 'Move transaction').onPress();
  otherConfirmation.onPress();
  assert.deepEqual(existing.moves, []);
  await original.finishAction();
  original.render()('Button', 'Close move review').onPress();
  await original.finishEditorRead();
  original.render()('TransactionFormHeader').onClose();
  assert.deepEqual(original.dismissed, [true]);
  original.setFocused(false);
  original.suspend();

  const write = Promise.withResolvers();
  const reads = { writeWait: write.promise, accounts: { isFetchedAfterMount: false } };
  const reopened = makeScreen({ moveRead: reads });
  reopened.render();
  const precheck = reopened.render();
  assert.equal(precheck('Button', 'Retry move').disabled, true);
  reads.accounts.isFetchedAfterMount = true;
  await reopened.readEditor();
  const source = reopened.render();
  const account = (render) => render('Pressable', ({ accessibilityLabel }) => accessibilityLabel?.startsWith('View account,'));
  assert.equal(account(source).disabled, true);
  assert.equal(source('Button', 'Retry move').disabled, false);
  assert.deepEqual(reopened.moves, []);
  const otherReader = makeScreen({ moveWorkspace: { ...workspace, reader: {} } });
  otherReader.render();
  assert.equal(otherReader.render()('Button', 'Retry move'), undefined);
  const otherRevision = makeScreen();
  otherRevision.setEditAccess({ revision: 4 });
  otherRevision.render();
  assert.equal(account(otherRevision.render()).disabled, true);
  assert.equal(otherRevision.render()('Button', 'Retry move').disabled, false);
  const otherHousehold = makeScreen({ record: { household_id: 'other-home' } });
  otherHousehold.render();
  assert.equal(otherHousehold.render()('Button', 'Retry move'), undefined);
  const otherPurchase = makeScreen({ record: { id: 'other-purchase', household_id: 'home' } });
  otherPurchase.render();
  assert.equal(otherPurchase.render()('Button', 'Retry move'), undefined);

  const second = makeScreen();
  second.render();
  const rivalRetry = second.render()('Button', 'Retry move');
  source('Button', 'Retry move').onPress();
  rivalRetry.onPress();
  assert.deepEqual(second.moves, []);
  assert.deepEqual(reopened.moves, original.moves);
  write.resolve();
  await reopened.finishAction();
  assert.equal(reopened.currentRecord().account_id, 'wallet');
});

test('a competing move review displays the shared retry destination and sends that exact request', async () => {
  const workspace = { store: createTransactionMoveRecovery(), reader: {} };
  const options = { moveWorkspace: workspace, moveTarget: true, record: { household_id: 'home' },
    bank: { account: { household_id: 'home' } } };
  const original = transactionScreen({ ...options, moveError: new Error('Lost response') });
  const competing = transactionScreen(options);
  original.accountRows.at(-1).household_id = 'home';
  const wallet = competing.accountRows.at(-1);
  wallet.household_id = 'home';
  competing.accountRows.push({ ...wallet, id: 'cash', name: 'Cash', updated_at: 'cash-revision' });
  competing.moveTargets.push({ ...competing.moveTargets[0], destination_id: 'cash', destination_revision: 'cash-revision' });
  chooseMove(competing);
  await competing.render()('LedgerActionChoice', 'Cash').onPress();
  const destination = (view, name) => view('Text', ({ children }) => String(children) === `To ,${name}`);
  assert.ok(destination(competing.render(), 'Cash'));

  (await reviewMove(original))('Button', 'Move transaction').onPress();
  await original.finishAction();
  const shared = competing.render();
  assert.equal(destination(shared, 'Cash'), undefined);
  assert.ok(destination(shared, 'Wallet'));
  const retry = shared('Button', 'Retry move');
  assert.equal(retry.disabled, false);
  retry.onPress();
  await competing.finishAction();
  assert.deepEqual(competing.moves, original.moves);
});

test('a confirmed move refreshes Activity in a replacement native cache even when the access revision matches', async () => {
  for (const revision of [3, 4]) {
    const write = Promise.withResolvers();
    const workspace = { store: createTransactionMoveRecovery(), reader: {} };
    const openScreen = (moveRead = {}) => {
      const screen = transactionScreen({ platform: 'android', moveWorkspace: workspace, moveTarget: true, moveRead,
        record: { household_id: 'home' }, bank: { account: { household_id: 'home' } } });
      screen.accountRows.at(-1).household_id = 'home';
      return screen;
    };
    const original = openScreen({ writeWait: write.promise });
    (await reviewMove(original))('Button', 'Move transaction').onPress();
    original.setEditAccess({ status: 'checking', revision });
    const reopened = openScreen();
    reopened.setEditAccess({ revision });
    reopened.render();

    write.resolve();
    await original.finishAction();
    assert.equal(original.invalidations.length, 1);
    assert.equal(workspace.store.read('transaction').status, 'confirmed');

    await original.readEditor();
    assert.equal(workspace.store.read('transaction').status, 'confirmed');
    assert.deepEqual(reopened.invalidations, []);
    reopened.receiveRevision({ account_id: 'wallet', updated_at: 'moved-revision' });
    await reopened.readEditor();

    assert.equal(workspace.store.read('transaction'), null);
    assert.equal(reopened.invalidations.length, 1);
    const [{ queryKey, predicate }] = reopened.invalidations;
    assert.deepEqual(queryKey, ['transactions']);
    assert.equal(predicate({ queryKey: ['transactions', { accountId: 'checking' }] }), true);
    assert.equal(predicate({ queryKey: ['transactions', { accountId: 'wallet' }] }), true);
    assert.equal(predicate({ queryKey: ['transactions', 'editor', 'reader', 'transaction'] }), false);
  }
});

test('a gateway or ambiguous move retry failure keeps an original revision locked across a newer preview', async () => {
  for (const failure of [
    Object.assign(new Error('RPC not in schema cache'), { code: 'PGRST202' }),
    Object.assign(new Error('Unspecified serialization failure'), { code: '40001' }),
    Object.assign(new Error('This transaction or the accounts changed. Review the move again.'), { code: '40001' }),
  ]) {
    const screen = transactionScreen({ moveTarget: true, moveError: new Error('Lost response'), moveRetryError: failure,
      record: { household_id: 'home' }, bank: { account: { household_id: 'home' } } });
    screen.accountRows.at(-1).household_id = 'home';
    (await reviewMove(screen))('Button', 'Move transaction').onPress();
    await screen.finishAction();
    screen.moveTargets[0] = { ...screen.moveTargets[0], review_generation: 2 };
    screen.render()('Button', 'Retry move').onPress();
    await screen.finishAction();
    screen.render()('Button', 'Close move review').onPress();
    await screen.finishEditorRead();
    const unchanged = screen.render();
    const account = (render) => render('Pressable', ({ accessibilityLabel }) => accessibilityLabel?.startsWith('View account,'));
    assert.equal(account(unchanged).disabled, true);
    assert.equal(unchanged('Button', 'Retry move').disabled, false);
    assert.deepEqual(screen.moves, [screen.moves[0], screen.moves[0]]);
    assert.deepEqual(screen.invalidations, []);
    screen.commitLostMove();
    await unchanged('Button', 'Check saved transaction').onPress();
    await screen.finishEditorRead();
    screen.render();
    assert.equal(account(screen.render()).disabled, false);
    assert.equal(screen.invalidations.length, 1);
  }
});

test('changed reviewed accounts keep the shortcut locked until the server retires the original move', async () => {
  for (const changed of ['checking', 'wallet']) {
    const result = Promise.withResolvers();
    const workspace = { store: createTransactionMoveRecovery(), reader: {} };
    const screen = transactionScreen({ moveWorkspace: workspace, moveTarget: true, moveError: new Error('Lost response'),
      moveRead: { checkOutcome: () => result.promise }, record: { household_id: 'home' }, bank: { account: { household_id: 'home' } } });
    screen.accountRows.at(-1).household_id = 'home';
    (await reviewMove(screen))('Button', 'Move transaction').onPress();
    await screen.finishAction();
    screen.render()('Button', 'Close move review').onPress();
    await screen.finishEditorRead();

    const retry = screen.render()('Button', 'Retry move');
    screen.accountRows.find(({ id }) => id === changed).updated_at = 'renamed';
    retry.onPress();
    assert.equal(screen.moves.length, 1);

    const locked = screen.render();
    const account = (render) => render('Pressable', ({ accessibilityLabel }) => accessibilityLabel?.startsWith('View account,'));
    assert.equal(locked('Button', 'Retry move').disabled, true);
    const checking = locked('Button', 'Check saved transaction').onPress();
    assert.ok(screen.render()('Text', ({ accessibilityLiveRegion, children }) =>
      accessibilityLiveRegion === 'polite' && children === 'Checking the saved transaction…'));
    assert.deepEqual(screen.moveChecks, screen.moves);
    assert.equal(account(screen.render()).disabled, true);
    result.resolve('retired');
    await checking;
    const checked = screen.render();
    assert.equal(checked('Button', 'Check saved transaction'), undefined);
    assert.equal(account(checked).disabled, false);
    assert.equal(screen.currentRecord().account_id, 'checking');
    assert.equal(screen.currentRecord().updated_at, 'reviewed-revision');
    const notice = (render) => render('Text', ({ role, children }) => role === 'status' && children === 'This move didn’t go through.');
    assert.equal(notice(checked).accessibilityLiveRegion, 'polite');
    screen.setEditAccess({ status: 'checking', revision: 4 });
    assert.equal(notice(screen.render()), undefined);
  }
});

test('an unrelated memo revision cannot unlock a move after a failed or inconclusive outcome check', async () => {
  for (const result of ['offline', 'unconfirmed']) {
    const workspace = { store: createTransactionMoveRecovery(), reader: {} };
    let reads = 0;
    const moveRead = {
      editorWait: async () => { reads++; },
      checkOutcome: async () => {
        if (result === 'offline') throw new Error('Could not check');
        return result;
      },
    };
    const screen = transactionScreen({ moveWorkspace: workspace, moveTarget: true, moveError: new Error('Lost response'),
      moveRead, record: { household_id: 'home' }, bank: { account: { household_id: 'home' } } });
    screen.accountRows.at(-1).household_id = 'home';
    (await reviewMove(screen))('Button', 'Move transaction').onPress();
    await screen.finishAction();
    screen.render()('Button', 'Close move review').onPress();
    await screen.finishEditorRead();
    const before = reads;
    const original = workspace.store.read('transaction');
    assert.equal(original.status, 'unconfirmed');
    screen.receiveRevision({ notes: 'Changed elsewhere', updated_at: 'memo-revision' });
    await screen.render()('Button', 'Check saved transaction').onPress();
    if (result === 'offline') assert.equal(reads, before);
    assert.equal(workspace.store.read('transaction').status, 'unconfirmed');
    assert.deepEqual(screen.moveChecks, screen.moves);
    // A focus refresh or a second editor can read the memo independently.
    await screen.readEditor();
    screen.render();
    const locked = screen.render();
    const account = (render) => render('Pressable', ({ accessibilityLabel }) => accessibilityLabel?.startsWith('View account,'));
    assert.equal(account(locked).disabled, true);
    assert.equal(locked('TransactionFormHeader').disabled, true);
    assert.equal(locked('TransactionSplitEditor').disabled, true);
    assert.equal(locked('Button', 'Retry move').disabled, true);
    assert.equal(workspace.store.read('transaction').request, original.request);
    assert.deepEqual(screen.invalidations, []);
    moveRead.checkOutcome = async () => 'retired';
    await locked('Button', 'Check saved transaction').onPress();
    screen.render();
    const settled = screen.render();
    assert.equal(workspace.store.read('transaction'), null);
    assert.equal(account(settled).disabled, false);
    assert.equal(screen.currentRecord().notes, 'Changed elsewhere');
    assert.deepEqual(screen.moveChecks, [original.request, original.request]);
    assert.equal(screen.moves.length, 1);
  }
});

test('retiring a move replaces a read started while its outcome was pending', async () => {
  const outcome = Promise.withResolvers();
  const staleReply = Promise.withResolvers();
  const staleStarted = Promise.withResolvers();
  const moveRead = { checkOutcome: () => outcome.promise };
  const screen = transactionScreen({ moveTarget: true, moveError: new Error('Lost response'), moveRead,
    record: { household_id: 'home' }, bank: { account: { household_id: 'home' } } });
  screen.accountRows.at(-1).household_id = 'home';
  (await reviewMove(screen))('Button', 'Move transaction').onPress();
  await screen.finishAction();
  screen.render()('Button', 'Close move review').onPress();
  await screen.finishEditorRead();

  const checking = screen.render()('Button', 'Check saved transaction').onPress();
  moveRead.editorWait = (signal) => {
    staleStarted.resolve(signal);
    return staleReply.promise;
  };
  const staleRead = screen.readEditor();
  const staleSignal = await staleStarted.promise;
  delete moveRead.editorWait;
  screen.receiveRevision({ description: 'Saved during the check', updated_at: 'settled-revision' });
  outcome.resolve('retired');
  try {
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(staleSignal.aborted, true);
    await checking;
    screen.render();
    const settled = screen.render();
    assert.equal(settled('Button', 'Check saved transaction'), undefined);
    assert.equal(settled('Pressable', ({ accessibilityLabel }) => accessibilityLabel?.startsWith('View account,')).disabled, false);
  } finally {
    staleReply.resolve();
    await staleRead;
    await checking;
  }
  assert.equal(screen.currentRecord().updated_at, 'settled-revision');
});

test('access verification and a saved move check can settle in either order', async () => {
  for (const [outcomeFirst, outcome] of [[false, 'moved'], [true, 'retired']]) {
    const result = Promise.withResolvers();
    const workspace = { store: createTransactionMoveRecovery(), reader: {} };
    const saveCheck = {};
    const screen = transactionScreen({ moveWorkspace: workspace, moveTarget: true, moveError: new Error('Lost response'),
      moveRead: { checkOutcome: () => result.promise }, record: { household_id: 'home' },
      bank: { account: { household_id: 'home' } }, saveCheck });
    screen.accountRows.at(-1).household_id = 'home';
    (await reviewMove(screen))('Button', 'Move transaction').onPress();
    await screen.finishAction();
    screen.render()('Button', 'Close move review').onPress();
    await screen.finishEditorRead();
    const baselineReads = saveCheck.reads;
    const check = screen.render()('Button', 'Check saved transaction').onPress();
    screen.setEditAccess({ status: 'checking', revision: 4 });
    screen.render();
    if (outcomeFirst) {
      result.resolve(outcome);
      await check;
      screen.render();
      assert.equal(saveCheck.reads, baselineReads);
    }
    screen.setEditAccess({ status: 'ready' });
    screen.render();
    if (!outcomeFirst) {
      assert.equal(workspace.store.read('transaction')?.status, 'checking');
      assert.equal(saveCheck.reads, baselineReads);
      screen.commitLostMove();
      result.resolve(outcome);
      await check;
      screen.render();
    }
    await new Promise(setImmediate);
    await screen.finishEditorRead();
    screen.render();
    const settled = screen.render();
    assert.equal(workspace.store.read('transaction'), null, outcome);
    assert.equal(saveCheck.reads, baselineReads + 1);
    assert.equal(settled('Button', 'Check saved transaction'), undefined);
    assert.equal(settled('Pressable', ({ accessibilityLabel }) => accessibilityLabel?.startsWith('View account,')).disabled, false);
    assert.equal(screen.currentRecord().account_id, outcome === 'moved' ? 'wallet' : 'checking');
    assert.equal(screen.moveChecks.length, 1);
    assert.equal(screen.moves.length, 1);
  }
});

test('a checked move arriving in a ready editor replaces its older snapshot read', async () => {
  const outcome = Promise.withResolvers();
  const staleReply = Promise.withResolvers();
  const staleStarted = Promise.withResolvers();
  const workspace = { store: createTransactionMoveRecovery(), reader: {} };
  const options = { moveWorkspace: workspace, moveTarget: true, record: { household_id: 'home' },
    bank: { account: { household_id: 'home' } } };
  const original = transactionScreen({ ...options, moveError: new Error('Lost response'), moveRead: { checkOutcome: () => outcome.promise } });
  original.accountRows.at(-1).household_id = 'home';
  (await reviewMove(original))('Button', 'Move transaction').onPress();
  await original.finishAction();
  original.render()('Button', 'Close move review').onPress();
  await original.finishEditorRead();
  const checking = original.render()('Button', 'Check saved transaction').onPress();
  original.setFocused(false);
  original.render();

  const saveCheck = {};
  const moveRead = { editorWait: (signal) => { staleStarted.resolve(signal); return staleReply.promise; } };
  const reopened = transactionScreen({ ...options, moveRead, saveCheck });
  reopened.accountRows.at(-1).household_id = 'home';
  reopened.render();
  const stale = reopened.readEditor();
  const staleSignal = await staleStarted.promise;
  delete moveRead.editorWait;
  saveCheck.readFromServer = (snapshot) => ({ ...snapshot, transaction: {
    ...snapshot.transaction, description: 'Checked after move retirement', updated_at: 'latest-revision',
  } });
  outcome.resolve('retired');
  await checking;
  try {
    reopened.render();
    reopened.render();
    await new Promise(setImmediate);
    assert.equal(staleSignal.aborted, true);
    await reopened.finishEditorRead();
    reopened.render();
    assert.equal(workspace.store.read('transaction'), null);
    assert.equal(reopened.currentRecord().updated_at, 'latest-revision');
    assert.equal(saveCheck.reads, 2);
    assert.deepEqual(reopened.moveChecks, []);
    assert.deepEqual(reopened.moves, []);
  } finally {
    staleReply.resolve();
    await stale;
  }
  assert.equal(reopened.currentRecord().updated_at, 'latest-revision');
});

test('changing sign-in during move snapshot cancellation does not start a read under the new scope', async () => {
  const cancel = Promise.withResolvers();
  const saveCheck = { cancelWait: cancel.promise };
  const bank = { account: { household_id: 'home' } };
  const workspace = { store: createTransactionMoveRecovery(), reader: {} };
  const screen = transactionScreen({ moveWorkspace: workspace, moveTarget: true, record: { household_id: 'home' }, bank, saveCheck });
  screen.render();
  const receipt = {
    reader: workspace.reader, accessRevision: 3, householdId: 'home', status: 'retired', retrying: false,
    request: { id: 'transaction', requestId: 'checked-move', revision: 'reviewed-revision',
      target: { source_id: 'checking', destination_id: 'wallet' } },
  };
  workspace.store.replace('transaction', null, receipt);
  screen.render();
  screen.render();
  assert.equal(saveCheck.canceled, 1);
  bank.reader = {};
  screen.render();
  cancel.resolve();
  await new Promise(setImmediate);
  const switched = screen.render();
  assert.equal(workspace.store.read('transaction'), receipt);
  assert.equal(saveCheck.reads, undefined);
  assert.equal(switched('Button', 'Check saved transaction'), undefined);
  assert.deepEqual(screen.editDeliveries, []);
});

test('an interrupted move cannot retry from a stale draft or a replaced access revision', async () => {
  for (const change of ['draft', 'access']) {
    const screen = transactionScreen({ moveTarget: true, moveError: new Error('Lost response') });
    (await reviewMove(screen))('Button', 'Move transaction').onPress();
    await screen.finishAction();
    screen.render()('Button', 'Close move review').onPress();
    await screen.finishEditorRead();
    screen.render()('SegmentedControl').onChange('details');
    const clean = screen.render();
    const retry = clean('Button', 'Retry move');
    assert.equal(retry.disabled, false);
    if (change === 'draft') {
      clean('Field', 'Description').onChangeText('Unsaved edit');
      const edited = screen.render();
      assert.equal(edited('Button', 'Retry move').disabled, true);
      assert.equal(edited('Field', 'Description').value, 'Unsaved edit');
    } else {
      screen.setEditAccess({ revision: 4 });
    }
    retry.onPress();
    assert.equal(screen.moves.length, 1);
  }
});

test('shared removals state who loses the entry, what happens to related rows and whether Undo is possible', () => {
  for (const preview of [{}, { splitParts: 3 }, { linked: true }]) {
    const screen = transactionScreen({ visibility: 'family', preview });
    const get = reviewRemoval(screen);
    const explanation = get('Text', (props) => String(props.children).includes('everyone who can see this account'));
    assert.ok(explanation);
    assert.match(String(explanation.children), /Transaction details can remain stored in Mintea after removal/);
    if (preview.splitParts) assert.match(String(explanation.children), /3 split parts/);
    if (preview.linked) assert.match(String(explanation.children), /stay in the ledger and become unlinked/);
    assert.ok(get('Text', (props) => props.children === 'You can’t undo this removal.'));
    get('Button', 'Cancel removal').onPress();
    assert.equal(screen.render()('Button', 'Cancel removal'), undefined);
    assert.deepEqual(screen.removals, []);
  }
  const eligible = reviewRemoval(transactionScreen({ canUndoRemoval: true }));
  assert.ok(eligible('Text', (props) => String(props.children).includes('Transaction details can remain stored in Mintea')));
  assert.ok(eligible('Text', (props) => String(props.children).includes('most recent removal for up to 10 minutes')));
  assert.equal(eligible('Text', (props) => /everyone who can see|can’t undo/.test(String(props.children))), undefined);
});

test('an incomplete removal preview never promises Undo or allows a stale review to be submitted', () => {
  for (const previewStatus of [{ isPaused: true }, { isFetching: true },
    { isSuccess: false, isPending: true }, { isSuccess: false, isError: true }]) {
    const screen = transactionScreen({ canUndoRemoval: true, previewStatus });
    const get = reviewRemoval(screen);
    assert.equal(get('Text', (props) => /most recent removal|can’t undo/.test(String(props.children))), undefined);
    const button = get('Button', (props) => props.label === 'Remove transaction' && 'loading' in props);
    assert.equal(button.disabled, true);
    button.onPress();
    assert.deepEqual(screen.removals, []);
  }
});

test('a recoverable removal offers Undo and Done even after the editor record disappears', async () => {
  const screen = transactionScreen({ canUndoRemoval: true, activityEdit: 'activity-origin', record: { household_id: 'home' } });
  screen.render();
  screen.render()('Field', 'Description').onChangeText('Corrected purchase');
  screen.render()('TransactionFormHeader').onSave();
  await screen.finishSave();
  assert.equal(screen.editDeliveries[0].result, 'updated');
  assert.deepEqual(screen.editRemovals, []);
  await confirmRemoval(screen);
  assert.deepEqual(screen.editRemovals, [{ scope: screen.editDeliveries[0].scope, id: 'transaction',
    change: { kind: 'removed', requestId: 'fixed-removal-id' } }]);
  let get = screen.render();
  assert.equal(get('ModalHeader').title, 'Transaction removed');
  assert.equal(get('Field', 'Description'), undefined);
  assert.ok(get('Button', 'Done'));
  get('Button', 'Undo removal').onPress();
  await screen.finishAction();
  get = screen.render();
  assert.equal(get('ModalHeader').title, 'Transaction restored');
  assert.equal(get('Button', 'Undo removal'), undefined);
  assert.deepEqual(screen.undos, [{ id: 'transaction', requestId: 'fixed-removal-id' }]);
  assert.deepEqual(screen.editRemovals[1], { scope: screen.editDeliveries[0].scope, id: 'transaction',
    change: { kind: 'restored', requestId: 'fixed-removal-id' } });
  get('Button', 'Done').onPress();
  assert.deepEqual(screen.dismissed, [true]);
});

test('a lost remove response can be checked with the same operation and expiry clears the action', async () => {
  const screen = transactionScreen({ canUndoRemoval: true, loseRemovalResponse: true });
  await confirmRemoval(screen);
  let get = screen.render();
  assert.equal(get('ModalHeader').title, 'Removal unconfirmed');
  get('Button', 'Check removal').onPress();
  await screen.finishAction();
  assert.deepEqual(screen.removals, [screen.removals[0], screen.removals[0]]);
  get = screen.render();
  assert.ok(get('Button', 'Undo removal'));
  screen.expireTimers();
  get = screen.render();
  assert.equal(get('Button', 'Undo removal'), undefined);
  assert.equal(get('Button', 'Check removal'), undefined);
  assert.ok(get('Button', 'Done'));
  assert.deepEqual(screen.undos, []);
});

test('expiry after a lost Undo response leaves the transaction status unconfirmed', async () => {
  const screen = transactionScreen({ canUndoRemoval: true, loseUndoResponse: true });
  await confirmRemoval(screen);
  screen.render()('Button', 'Undo removal').onPress();
  const pendingTitle = screen.render()('ModalHeader').title;
  await screen.finishAction();
  const beforeExpiry = screen.render();
  assert.match(beforeExpiry('ErrorNotice').message, /Could not confirm Undo/);
  assert.ok(beforeExpiry('Button', 'Undo removal'));
  screen.expireTimers();
  const expired = screen.render();
  assert.equal(expired('ModalHeader').title, 'Undo unavailable');
  assert.ok(expired('Text', (props) => /Return to Activity to check/.test(String(props.children))));
  assert.equal(pendingTitle, 'Checking Undo…');
  assert.equal(beforeExpiry('ModalHeader').title, 'Undo unconfirmed');
  assert.equal(expired('Button', 'Undo removal'), undefined);
  assert.equal(expired('Button', 'Check removal'), undefined);
  expired('Button', 'Done').onPress();
  assert.deepEqual(screen.dismissed, [true]);
  assert.deepEqual(screen.undos, [{ id: 'transaction', requestId: 'fixed-removal-id' }]);
});

test('an unsupported transaction uses legacy reviewed removal and dismisses without an Undo offer', async () => {
  const screen = transactionScreen();
  await confirmRemoval(screen);
  const get = screen.render();
  assert.equal(get('Button', 'Undo removal'), undefined);
  assert.deepEqual(screen.removals, [{ id: 'transaction' }]);
  assert.deepEqual(screen.dismissed, [true]);
});

test('a lost non-Undo removal reply refreshes Activity and lets the reader check the ledger without resubmitting', async () => {
  for (const legacyRemovalCommitted of [true, false]) {
    const bank = {};
    const screen = transactionScreen({ loseRemovalResponse: true, legacyRemovalCommitted, bank, activityEdit: 'activity-origin',
      record: { plaid_transaction_id: 'posted-purchase', household_id: 'home' } });
    await confirmRemoval(screen);
    const get = screen.render();
    assert.equal(get('ModalHeader').title, 'Removal unconfirmed');
    assert.ok(get('Text', ({ children }) => /Return to Activity to check/.test(String(children))));
    assert.equal(get('Button', 'Check removal'), undefined);
    assert.equal(get('Button', 'Undo removal'), undefined);
    assert.equal(bank.invalidations, 1);
    assert.deepEqual(screen.editRemovals, []);
    assert.deepEqual(screen.dismissed, []);
    get('Button', 'Done').onPress();
    assert.deepEqual(screen.dismissed, [true]);
    assert.deepEqual(screen.removals, [{ id: 'transaction' }]);
  }
});

test('a definitive non-Undo removal rejection stays in the review', async () => {
  const bank = {};
  const screen = transactionScreen({ bank, legacyRemovalError: Object.assign(new Error('Transaction changed'), { code: '40001' }) });
  await confirmRemoval(screen);
  const get = screen.render();
  assert.equal(get('LedgerActionDialog').title, 'Remove this transaction?');
  assert.ok(get('ErrorNotice', ({ message }) => message === 'Transaction changed').onRetry);
  assert.equal(bank.invalidations, undefined);
  assert.deepEqual(screen.dismissed, []);
});

function openDescriptionReplacement(screen) {
  screen.render();
  const details = screen.render();
  assert.equal(details('Button', 'Replace stored description'), undefined);
  details('SegmentedControl').onChange('actions');
  screen.render()('Button', 'Replace stored description').onPress();
  return screen.render();
}

const privateDescriptionReview = {
  review_revision: 'reviewed-description', scope: 'transaction', current_visibility: 'private', counterpart_visibility: null,
};

test('owner can explicitly replace both stored descriptions after reviewing a new value', async () => {
  const screen = transactionScreen({ record: { description: 'Displayed text', original_description: 'Sensitive original text', notes: 'Existing notes' },
    manualDescription: { preview: privateDescriptionReview }, platform: 'web' });
  let get = openDescriptionReplacement(screen);
  const dialog = get('LedgerActionDialog', ({ title }) => title === 'Replace stored description');
  assert.equal(dialog.form, true);
  assert.ok(get('DialogFocusReturn', ({ fallback }) => fallback));
  assert.ok(get('Text', ({ children }) => [children].flat().join('').includes('Regular edits change the displayed description')));
  assert.ok(get('Text', ({ children }) => String(children).includes('previously downloaded copies')));
  assert.equal(get('Text', ({ children }) => [children].flat().join('').includes('Sensitive original text')), undefined);
  assert.equal(get('Field', 'Replacement description').value, '');

  get('Field', 'Replacement description').onChangeText('x'.repeat(201));
  get = screen.render();
  assert.equal(get('Button', 'Review replacement').disabled, true);
  get('Field', 'Replacement description').onChangeText('  Daily purchase  ');
  screen.render()('Field', 'Replacement description').onSubmitEditing();
  get = screen.render();
  assert.ok(get('LedgerActionDialog', ({ title }) => title === 'Confirm description replacement'));
  assert.equal(get('Text', ({ children }) => children === 'Daily purchase').children, 'Daily purchase');
  assert.equal(screen.descriptionWrites.length, 0);
  get('Button', 'Replace description').onPress();
  await screen.finishAction();
  assert.deepEqual(screen.descriptionWrites, [{ id: 'transaction', requestId: 'fixed-removal-id', review: privateDescriptionReview, description: 'Daily purchase' }]);
  assert.equal(screen.currentRecord().description, 'Daily purchase');
  assert.equal(screen.currentRecord().original_description, 'Daily purchase');
  assert.equal(screen.currentRecord().notes, 'Existing notes');
  get = screen.render();
  assert.ok(get('Text', ({ children }) => children === 'Description replaced.'));
  assert.equal(get('Button', 'Undo last save'), undefined);
});

test('transfer replacement describes which leg is shared without displaying another account name', () => {
  for (const amount_cents of [-1200, 1200]) {
    const screen = transactionScreen({ record: { amount_cents, transfer_pair_id: 'second' }, context: { manually_recorded_pair: true },
      manualDescription: { preview: { ...privateDescriptionReview, scope: 'transfer', counterpart_visibility: 'shared' } } });
    const get = openDescriptionReplacement(screen);
    const text = (snippet) => get('Text', ({ children }) => [children].flat().join('').includes(snippet));
    assert.ok(text('on both sides of the transfer'));
    assert.ok(text(amount_cents < 0 ? 'Money out · Private account' : 'Money in · Private account'));
    assert.ok(text(amount_cents < 0 ? 'Money in · Shared with Family' : 'Money out · Shared with Family'));
    assert.deepEqual(screen.descriptionWrites, []);
  }
});

test('replacement requires an owned entry and a fresh reviewed snapshot', () => {
  for (const config of [{ accountOwner: 'partner' }, { record: { parent_id: 'original' } }, { record: { plaid_transaction_id: 'import' } }]) {
    const screen = transactionScreen({ ...config, manualDescription: { preview: privateDescriptionReview } });
    screen.render();
    screen.render()('SegmentedControl').onChange('actions');
    assert.equal(screen.render()('Button', 'Replace stored description'), undefined);
  }

  const unavailable = transactionScreen({ manualDescription: { preview: null } });
  const get = openDescriptionReplacement(unavailable);
  assert.match(get('ErrorNotice', ({ message }) => message.includes('eligible manually recorded')).message, /own both accounts and both entries must still be linked/);
  assert.equal(get('Button', 'Review replacement'), undefined);

  for (const revoke of [
    (screen) => screen.setEditAccess({ status: 'checking' }),
    (screen) => screen.receiveRevision({ updated_at: 'external-change' }),
    (screen) => screen.suspendLayout(),
  ]) {
    const screen = transactionScreen({ manualDescription: { preview: privateDescriptionReview } });
    openDescriptionReplacement(screen)('Field', 'Replacement description').onChangeText('New text');
    screen.render()('Button', 'Review replacement').onPress();
    const confirm = screen.render()('Button', 'Replace description');
    revoke(screen);
    confirm.onPress();
    assert.deepEqual(screen.descriptionWrites, []);
  }
});

test('a lost replacement response can be confirmed only with the exact prior request', async () => {
  const screen = transactionScreen({ manualDescription: { preview: privateDescriptionReview, lostResponse: true } });
  openDescriptionReplacement(screen)('Field', 'Replacement description').onChangeText('Reviewed text');
  screen.render()('Button', 'Review replacement').onPress();
  screen.render()('Button', 'Replace description').onPress();
  await screen.finishAction();
  let get = screen.render();
  assert.ok(get('ErrorNotice', ({ message }) => message.includes('couldn’t confirm the replacement')));
  assert.equal(get('Field', 'Replacement description'), undefined);
  assert.equal(get('Button', 'Edit replacement'), undefined);
  get('Button', 'Check replacement').onPress();
  await screen.finishAction();
  assert.deepEqual(screen.descriptionWrites, [screen.descriptionWrites[0], screen.descriptionWrites[0]]);
  get = screen.render();
  assert.ok(get('Text', ({ children }) => children === 'Description replaced.'));
});
