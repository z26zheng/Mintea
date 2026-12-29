import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { FunctionsFetchError, FunctionsHttpError } from '@supabase/supabase-js';
import { formKeyboardDismissMode } from '../apps/mintea/lib/formKeyboard.ts';
import { withQueryDeadline, withRequestDeadline } from '../apps/mintea/lib/requestDeadline.ts';
import { ReceiptCameraPermissionError } from '../apps/mintea/lib/receiptCameraAccess.ts';
import { EdgeFunctionResponseError, invokeFunction } from '../packages/core/src/db/client.ts';
import * as receiptCalculations from '../packages/core/src/domain/splits.ts';
import { formatExactMoney } from '../packages/core/src/domain/money.ts';
import * as modalRouteFocus from '../apps/mintea/lib/modalRouteFocus.ts';
import { keyboardFocus } from './support/keyboardFocus.mjs';

function loadComponent(name, modules, exportName = name, {
  document, requestFrame = (callback) => { callback(); return 1; }, cancelFrame = () => {},
} = {}) {
  const file = new URL(`../apps/mintea/components/${name}.tsx`, import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('require', 'exports', 'requestAnimationFrame', 'cancelAnimationFrame', 'document', outputText)((specifier) => {
    assert.ok(Object.hasOwn(modules, specifier), specifier);
    return modules[specifier];
  }, exports, requestFrame, cancelFrame, document);
  return exports[exportName];
}

test('receipt file intake and native recognition stay paused even with old build flags', () => {
  function load(name, env, modules = {}) {
    const file = new URL(`../apps/mintea/lib/${name}.ts`, import.meta.url);
    const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
      fileName: file.pathname, compilerOptions: { module: ts.ModuleKind.CommonJS },
    });
    const exports = {};
    new Function('require', 'exports', 'process', outputText)((key) => modules[key], exports, { env });
    return exports;
  }
  for (const [upload, ocr] of [[undefined, undefined], ['1', 'TRUE'], ['false', 'true'], ['true', 'false'], ['true', 'true']]) {
    const env = { EXPO_PUBLIC_MINTEA_RECEIPT_UPLOADS: upload, EXPO_PUBLIC_MINTEA_RECEIPT_OCR: ocr };
    const availability = load('receiptAvailability', env);
    let nativeLookups = 0;
    const native = load('receiptScan.native', env, {
      './receiptAvailability': availability,
      './receiptScanData': { createReceiptTextReader: (module) => ({ available: Boolean(module) }) },
      expo: { requireOptionalNativeModule(name) { assert.equal(name, 'MinteaReceiptText'); nativeLookups++; return {}; } },
    });
    assert.equal(availability.receiptUploadsEnabled, false);
    assert.equal(availability.receiptOcrEnabled, false);
    assert.equal(native.receiptTextReader.available, false);
    assert.equal(nativeLookups, 0);
  }
});

const node = (type, props, key) => ({ type, props, key });
const jsxRuntime = { jsx: node, jsxs: node, Fragment: 'Fragment' };
const sourcePicture = { uri: 'data:image/jpeg;base64,/9j/4A==', width: 900, height: 1800 };
const teaScan = { text: 'Tea 8.00', picture: sourcePicture };

function renderedElements(root) {
  const elements = [];
  function visit(element) {
    if (Array.isArray(element)) return element.forEach(visit);
    if (!element?.props) return;
    elements.push(element);
    if (element.type === 'Activity' && element.props.mode === 'hidden') return;
    visit(element.props.children);
    if (element.type === 'ReceiptDialogContent') visit(element.props.primaryAction);
  }
  visit(root);
  return elements;
}

function entryControl(elements) {
  return elements.find(({ type, props }) => {
    if (type !== 'ReceiptEntryControl' || props.first === false) return false;
    const { disabled, loading, editable } = props.children.props;
    return !disabled && !loading && editable !== false;
  })?.props.children.props.label;
}

function gallery({ initiallyAdding = false, read, chooseFile, prepare = async () => ({}), download, remove, list, document,
  ownsReceipt = true, platform = 'ios', items = [], openSettings = async () => {}, protection, uploadFile, canEnterReceiptItems,
  receiptUploadsEnabled = true } = {}) {
  const state = [];
  const frames = new Map();
  let frameId = 0;
  const mutations = [];
  const calls = [];
  const pending = new Map();
  const mutationErrors = new Map();
  const mutationVariables = new Map();
  const requests = [];
  const uploadRequests = [];
  const refreshes = [];
  const removalReads = [];
  const bytes = new Uint8Array([1, 2, 3]).buffer;
  const chosen = { file: bytes, name: 'fixture.jpg', contentType: 'image/jpeg' };
  const query = { isPending: true, isPaused: true };
  const access = { status: 'ready', revision: 0 };
  const accessListeners = new Set();
  const monitor = { getSnapshot: () => access, subscribe(listener) {
    accessListeners.add(listener);
    return () => accessListeners.delete(listener);
  } };
  let online = false;
  let focused = true;
  let closed = 0;
  let sessionScope = {};
  let transactionId = 'fixture';
  let uploadIds = 0;
  let index;
  let effects;
  const listeners = new Set();
  const AppState = { currentState: 'active', addEventListener(_event, listener) {
    listeners.add(listener);
    return { remove: () => listeners.delete(listener) };
  } };
  const navigation = { isFocused: () => focused };
  const client = { from(table) {
    const filters = [];
    return {
      select() { return this; },
      eq(name, value) { filters.push([name, value]); return this; },
      is(name, value) { filters.push([name, value]); return this; },
      abortSignal() { return this; },
      async maybeSingle() {
        removalReads.push([table, filters]);
        return { error: null, data: table === 'transactions' ? { account_id: 'account' } : ownsReceipt ? { id: 'account' } : null };
      },
    };
  } };
  const modules = {
    react: {
      Activity: 'Activity',
      useCallback(callback, deps) {
        const slot = index++;
        const old = state[slot];
        if (old && deps.every((value, i) => Object.is(value, old.dependencies[i]))) return old.callback;
        state[slot] = { callback, dependencies: deps };
        return callback;
      },
      useEffect(effect, deps) {
        const slot = index++;
        const previous = state[slot];
        if (previous && deps.every((value, i) => Object.is(value, previous.deps[i]))) return;
        effects.push(() => {
          previous?.cleanup?.();
          state[slot] = { deps, cleanup: effect() };
        });
      },
      useInsertionEffect(effect) {
        const slot = index++;
        if (!state[slot]) effects.push(() => { state[slot] = { cleanup: effect() }; });
      },
      useRef(current) {
        const slot = index++;
        return state[slot] ??= { current };
      },
      useState(initial) {
        const slot = index++;
        if (!(slot in state)) state[slot] = initial;
        return [state[slot], (next) => { state[slot] = typeof next === 'function' ? next(state[slot]) : next; }];
      },
      useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
    },
    'react/jsx-runtime': jsxRuntime,
    'react-native': { AppState, ActivityIndicator: 'ActivityIndicator', AccessibilityInfo: { sendAccessibilityEvent() {} }, Linking: { openSettings },
      Image: 'Image', Platform: { OS: platform }, Text: 'Text', View: 'View' },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: 'Icon' },
    'expo-router': { useNavigation: () => navigation, useIsFocused: () => focused },
    'expo-crypto': { randomUUID: () => ++uploadIds === 1 ? 'synthetic-request' : `synthetic-request-${uploadIds}` },
    '@tanstack/react-query': {
      onlineManager: { isOnline: () => online, subscribe: () => () => {} },
      useQuery: () => query,
      useQueryClient: () => ({
        invalidateQueries: async () => { refreshes.push('refresh'); },
        cancelQueries: async () => {},
        setQueryData: (_key, update) => { query.data = typeof update === 'function' ? update(query.data) : update; },
      }),
      useMutation: (options) => {
        const slot = mutations.length;
        mutations.push(options);
        const run = async (value) => {
          const action = { value };
          pending.set(slot, action);
          mutationVariables.set(slot, value);
          let result;
          let failure = null;
          try {
            result = await options.mutationFn(value);
            options.onSuccess?.(result, value);
            return result;
          } catch (error) {
            failure = error;
            throw error;
          } finally {
            options.onSettled?.(result, failure, value);
            if (pending.get(slot) === action) pending.delete(slot);
          }
        };
        return { isPending: pending.has(slot), variables: mutationVariables.get(slot), error: mutationErrors.get(slot),
          reset: () => { pending.delete(slot); mutationErrors.delete(slot); mutationVariables.delete(slot); },
          mutate: (value) => { void run(value).catch(() => {}); },
          mutateAsync(value) {
            calls.push(value);
            return run(value).catch((error) => {
              if (mutationVariables.get(slot) === value) mutationErrors.set(slot, error);
              throw error;
            });
          } };
      },
    },
    '@mintea/core': {
      EdgeFunctionResponseError,
      receiptFileTypes: { 'image/jpeg': { label: 'JPEG' }, 'image/png': { label: 'PNG' }, 'application/pdf': { label: 'PDF' } },
      uploadGalleryReceipt: async (_client, transaction, request, file, contentType, signal) => {
        calls.push([transaction, request, file, contentType]);
        uploadRequests.push(signal);
        return uploadFile?.();
      },
      downloadTransactionReceipt: (_client, id, signal) => {
        calls.push(['download', id]);
        requests.push(signal);
        return download ? download(id) : Promise.resolve(new Blob([bytes]));
      },
      receiptFileName: ({ id }) => `${id}.jpg`,
      deleteTransactionReceipt: (_client, id, signal) => remove?.(id, signal),
      fetchTransactionReceipts: (_client, id, signal) => {
        removalReads.push(['list', id]);
        return list?.(id, signal) ?? Promise.resolve(query.data);
      },
    },
    '../lib/auth': { useAuth: () => {
      const expected = sessionScope;
      return { client, session: { user: { id: 'reader' } }, sessionScope, isCurrentSession: () => expected === sessionScope };
    } },
    '../lib/requestDeadline': { withQueryDeadline, withRequestDeadline },
    '../lib/deviceLock': { ProtectOlderAndroid: 'ProtectOlderAndroid' },
    '../lib/accountAccessBoundary': { useAccountAccess: () => ({ ...access, monitor }) },
    '../lib/modalRouteFocus': modalRouteFocus,
    '../lib/receiptAvailability': { receiptUploadsEnabled },
    '../lib/receiptFile': { canCaptureReceipt: true, pickReceiptFile: chooseFile ?? (async () => chosen), prepareReceiptView: prepare,
      saveReceiptFile: async (name, _file, type, isCurrent) => { if (isCurrent()) calls.push(['save', name, type]); } },
    '../lib/receiptScan': {
      canReadReceiptImage: ({ contentType }) => contentType === 'image/jpeg' || contentType === 'image/png',
      receiptTextReader: { available: Boolean(read), read },
    },
    '../lib/receiptCameraAccess': { ReceiptCameraPermissionError },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    './LedgerActionDialog': { LedgerActionDialog: 'LedgerActionDialog' },
    './PdfReceiptPreview': { PdfReceiptPreview: 'PdfReceiptPreview' },
    './ReceiptDialogContent': { ReceiptDialogContent: 'ReceiptDialogContent', ReceiptEntryControl: 'ReceiptEntryControl' },
    './ReceiptPasteReview': { ReceiptPasteReview: 'ReceiptPasteReview' },
    './ui': { Button: 'Button', ErrorNotice: 'ErrorNotice', Field: 'Field' },
  };
  const renderReceipt = loadComponent('TransactionReceipt', modules, 'TransactionReceipt', document ? {
    document,
    requestFrame(callback) { frames.set(++frameId, callback); return frameId; },
    cancelFrame(id) { frames.delete(id); },
  } : undefined);
  const TransactionReceipt = (props) => renderReceipt({ ...props, transactionId });

  return {
    mutations, calls, requests, uploadRequests, refreshes, removalReads, chosen, access,
    get closed() { return closed; },
    replaceSession() { sessionScope = {}; },
    replaceTransaction() { transactionId = 'other-transaction'; },
    paint() {
      for (const [id, callback] of [...frames]) { frames.delete(id); callback(); }
    },
    changeAccess(patch) { Object.assign(access, patch); accessListeners.forEach((listener) => listener()); },
    connect() { online = true; Object.assign(query, { isPending: false, isPaused: false, isSuccess: true, data: items }); },
    disconnect() { online = false; },
    changeReceipts(rows) { query.data = rows; },
    changeFocus(value) { focused = value; },
    changeAppState(value) { AppState.currentState = value; listeners.forEach((listener) => listener(value)); },
    suspend() {
      // React Activity disconnects passive effects while preserving insertion effects, state, and refs.
      for (const [slot, entry] of state.entries()) {
        if (!entry?.deps) continue;
        entry.cleanup?.();
        delete state[slot];
      }
    },
    unmount() {
      state.forEach((entry) => entry?.cleanup?.());
      state.length = 0;
    },
    render(scanTarget, scanCategoryStatus) {
      index = 0;
      effects = [];
      mutations.length = 0;
      const scene = TransactionReceipt({ initiallyAdding, transactionId: 'fixture', scanTarget, scanCategoryStatus, canEnterReceiptItems,
        onClose: () => { closed++; } });
      const dialog = !protection || protection.ready ? scene.props.children : scene.props.fallback(protection.retry);
      const elements = renderedElements(dialog);
      const preview = elements.find(({ type }) => type.name === 'Preview');
      if (preview) elements.push(...renderedElements(preview.type(preview.props)));
      const review = elements.find(({ type }) => type === 'ReceiptPasteReview');
      if (review) elements.push(...renderedElements(review.props.attachmentAction));
      effects.forEach((effect) => effect());
      const get = (type, label, occurrence = 0) => elements.filter((element) => element.type === type &&
        (label === undefined || element.props.label === label))[occurrence]?.props;
      get.entryControl = () => entryControl(elements);
      get.dialogKey = dialog.key;
      get.textContent = () => elements.filter(({ type }) => type === 'Text')
        .map(({ props }) => [props.children].flat().join('')).join('\n');
      return get;
    },
  };
}

test('receipt protection uses a separate closeable dialog without mounting private content', () => {
  let retries = 0;
  const protection = { ready: false };
  const view = gallery({ platform: 'android', items: [{ ...savedReceipt, content_type: 'application/pdf' }], protection });
  view.connect();
  const checking = view.render();
  assert.equal(checking.dialogKey, 'protect-receipts');
  assert.equal(checking('Button', 'Open'), undefined);
  assert.equal(checking('Text').children, 'Protecting receipts…');

  protection.retry = () => { retries++; };
  const failed = view.render();
  assert.equal(failed('ErrorNotice').message, 'Could not protect receipts on this device.');
  failed('ErrorNotice').onRetry();
  assert.equal(retries, 1);

  protection.ready = true;
  const ready = view.render();
  assert.equal(ready.dialogKey, 'private-receipts');
  assert.ok(ready('Button', 'Open'));

  protection.ready = false;
  view.render()('LedgerActionDialog').onClose();
  assert.equal(view.closed, 1);
});

test('camera settings are explicit, available only after permanent denial, and never start a capture on return', async () => {
  const events = [];
  let denial = new ReceiptCameraPermissionError(true);
  const view = gallery({ initiallyAdding: true, openSettings: async () => { events.push('settings'); },
    chooseFile: async (source) => { events.push(source); if (denial) throw denial; return null; } });
  view.connect();
  const flush = () => new Promise((resolve) => setImmediate(resolve));
  view.render()('Button', 'Take a photo').onPress();
  await flush();
  assert.equal(view.render()('Button', 'Open device settings'), undefined);
  assert.match(view.render()('ErrorNotice').message, /Try again/);

  denial = new ReceiptCameraPermissionError(false);
  view.render()('Button', 'Take a photo').onPress();
  await flush();
  const settings = view.render()('Button', 'Open device settings');
  assert.ok(settings);
  view.disconnect();
  view.changeAccess({ status: 'checking' });
  settings.onPress();
  assert.deepEqual(events, ['camera', 'camera']);
  view.changeAccess({ status: 'ready' });
  settings.onPress();
  view.changeAppState('background');
  view.changeAppState('active');
  await flush();
  assert.deepEqual(events, ['camera', 'camera', 'settings']);
  assert.ok(view.render()('Button', 'Choose a file'));
  assert.deepEqual(view.calls, []);

  denial = null;
  view.connect();
  view.render()('Button', 'Take a photo').onPress();
  await flush();
  assert.deepEqual(events, ['camera', 'camera', 'settings', 'camera']);
  assert.equal(view.render()('Button', 'Open device settings'), undefined);
  view.replaceSession();
  view.render();
  settings.onPress();
  assert.equal(events.filter((event) => event === 'settings').length, 1);
});

test('a camera request waits while the same receipt scene is covered and cancels after a session or transaction change', async () => {
  for (const replace of ['replaceSession', 'replaceTransaction']) {
    const result = Promise.withResolvers();
    let cameraState;
    const view = gallery({ initiallyAdding: true, chooseFile: (_source, state) => {
      cameraState = state;
      return result.promise;
    } });
    view.connect();
    view.render()('Button', 'Take a photo').onPress();
    assert.equal(cameraState(), 'ready');
    view.changeAccess({ status: 'checking' });
    view.suspend();
    assert.equal(cameraState(), 'waiting');
    view.changeAccess({ status: 'ready' });
    assert.equal(cameraState(), 'waiting');
    view.render();
    assert.equal(cameraState(), 'ready');

    view[replace]();
    view.render();
    assert.equal(cameraState(), 'canceled');
    result.resolve(view.chosen);
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(view.render()('Button', 'Save receipt'), undefined);
  }
});

test('receipt actions identify each item even with two identical descriptions and unfinished removal', () => {
  const items = ['first', 'second', 'third'].map((id, index) => ({
    id, description: index === 2 ? null : 'Parking', content_type: 'image/jpeg',
    created_at: '2026-12-20', size_bytes: 1452, state: index === 2 ? 'deleting' : 'available',
  }));
  const view = gallery({ items });
  view.connect();
  const get = view.render();
  assert.equal(get('Button', 'Open', 0).accessibilityLabel, 'Open receipt 1 of 3, Parking');
  assert.equal(get('Button', 'Open', 1).accessibilityLabel, 'Open receipt 2 of 3, Parking');
  assert.equal(get('Button', 'Edit description', 1).accessibilityLabel, 'Edit description for receipt 2 of 3, Parking');
  assert.equal(get('Button', 'Remove', 0).accessibilityLabel, 'Remove receipt 1 of 3, Parking');
  assert.equal(get('Button', 'Finish removal').accessibilityLabel, 'Finish removal of receipt 3 of 3, JPEG');
});

test('Android receipt entry targets the first gallery or staged-file action without targeting the preview', async () => {
  const first = { id: 'first', description: 'Parking', content_type: 'image/jpeg', created_at: '2026-12-20', size_bytes: 1200, state: 'available' };
  const pendingRead = Promise.withResolvers();
  const view = gallery({ items: [first], platform: 'android', read: () => pendingRead.promise });
  const target = { key: 'purchase-v1', currency: 'USD', postedCents: -800, onApply() {} };
  Object.assign(view.chosen, { thumbnail: sourcePicture.uri });
  view.connect();

  let get = view.render(target);
  assert.equal(get.entryControl(), 'Open');
  const contentButtons = () => renderedElements(get('ReceiptDialogContent').children)
    .filter(({ type }) => type === 'Button').map(({ props }) => props.label);
  assert.deepEqual(contentButtons(), ['Open', 'Edit description', 'Remove']);
  get('Button', 'Add a receipt').onPress();
  await view.render(target)('Button', 'Choose a photo').onPress();
  get = view.render(target);
  assert.equal(get.entryControl(), 'Read item prices on this device');
  assert.deepEqual(contentButtons(), ['Read item prices on this device', 'Choose another file', 'Cancel']);
  assert.equal(get('ReceiptDialogContent').primaryAction.props.label, 'Save receipt');
  const image = get('Image');
  assert.equal(image.accessible, false);
  assert.equal(image.screenReaderFocusable, true);
  assert.equal(image.importantForAccessibility, 'yes');
  assert.equal(image.accessibilityLabel, 'Selected receipt preview');

  get('Button', 'Read item prices on this device').onPress();
  assert.equal(view.render(target).entryControl(), 'Cancel reading');
  view.render(target)('Button', 'Cancel reading').onPress();
  pendingRead.resolve(teaScan);
  await pendingRead.promise;
  assert.equal(view.render(target).entryControl(), 'Read item prices on this device');
  assert.equal(view.render().entryControl(), 'Choose another file');

  const unfinished = gallery({ items: [{ ...first, state: 'deleting' }, { ...first, id: 'second' }], platform: 'android' });
  unfinished.connect();
  assert.equal(unfinished.render().entryControl(), 'Finish removal');
});

test('preview failures leave an authenticated save action for the receipt the user opened', async () => {
  const items = ['first', 'second'].map((id) => ({ id, description: null, content_type: 'image/jpeg', state: 'available',
    size_bytes: 3, created_at: '2026-12-21' }));
  for (const [platform, label] of [['web', 'Download'], ['ios', 'Save or share receipt'], ['android', 'Share receipt']]) {
    const view = gallery({ platform, items, prepare: async () => { throw new Error('Preview unavailable'); } });
    view.connect();
    assert.ok(view.render()('Button', 'Open'));
    await view.mutations[1].mutationFn(items[1]);
    view.render();
    await Promise.resolve();
    await Promise.resolve();
    const preview = view.render();
    assert.equal(preview('ErrorNotice').message, 'Preview unavailable');
    if (platform !== 'web') assert.match(preview.textContent(), /system share sheet.*original receipt image/);
    preview('Button', label).onPress();
    await Promise.resolve();
    assert.deepEqual(view.calls, [['download', 'second'], ['download', 'second'], ['save', 'second.jpg', 'image/jpeg']]);
  }
});

const savedReceipt = { id: 'saved-image', transaction_id: 'fixture', household_id: 'home', owner_user_id: 'reader',
  description: 'Parking', content_type: 'image/jpeg', state: 'available', size_bytes: 5, created_at: '2026-12-21' };
const purchase = { key: 'purchase-v1', currency: 'USD', postedCents: -800 };
const flush = () => new Promise((resolve) => setImmediate(resolve));

async function openSavedPreview(view, target, receipt = savedReceipt) {
  view.connect();
  view.render(target);
  await view.mutations[1].mutationFn(receipt);
  view.render(target);
  await flush();
  return view.render(target);
}

test('Close aborts a stalled receipt download or share and ignores its late result on web and native', async () => {
  for (const [platform, label] of [['web', 'Download'], ['ios', 'Save or share PDF'], ['android', 'Share PDF']]) {
    for (const action of ['open', 'share']) {
      const receipt = { ...savedReceipt, content_type: 'application/pdf' };
      const file = new Blob(['%PDF-1.4']);
      const stalled = Promise.withResolvers();
      let reads = 0;
      const view = gallery({ platform, items: [receipt], prepare: async (pdfFile) => ({ pdfFile }),
        download: () => action === 'share' && reads++ === 0 ? Promise.resolve(file) : stalled.promise });
      if (action === 'share') (await openSavedPreview(view, undefined, receipt))('Button', label).onPress();
      else {
        view.connect();
        view.render()('Button', 'Open').onPress();
      }
      const signal = view.requests.at(-1);
      assert.equal(signal.aborted, false);
      const pending = view.render();
      assert.equal(pending('Button', action === 'share' ? label : 'Open').loading, true);
      pending('LedgerActionDialog').onClose();
      assert.equal(view.closed, 1);
      assert.equal(signal.aborted, true);
      if (platform === 'android') stalled.reject(new Error('late provider detail'));
      else stalled.resolve(file);
      await flush();
      assert.equal(view.calls.some(([operation]) => operation === 'save'), false);
      assert.deepEqual(view.refreshes, []);
      assert.equal(view.render()('ErrorNotice'), undefined);
      assert.equal(view.render()('PdfReceiptPreview'), undefined);
    }
  }
});

test('Back to receipts abandons an in-flight share without closing the gallery', async () => {
  const pdfFile = new Blob(['%PDF-1.4']);
  const receipt = { ...savedReceipt, content_type: 'application/pdf' };
  const stalled = Promise.withResolvers();
  let reads = 0;
  const view = gallery({ platform: 'ios', items: [receipt], prepare: async (file) => ({ pdfFile: file }),
    download: () => ++reads === 2 ? stalled.promise : Promise.resolve(pdfFile) });
  (await openSavedPreview(view, undefined, receipt))('Button', 'Save or share PDF').onPress();
  const pending = view.render();
  assert.equal(pending('Button', 'Back to receipts').disabled, false);
  pending('Button', 'Back to receipts').onPress();
  assert.equal(view.requests[1].aborted, true);
  assert.equal(view.closed, 0);
  assert.equal(view.render()('Button', 'Open').disabled, false);
  stalled.resolve(pdfFile);
  await flush();
  assert.equal(view.calls.some(([operation]) => operation === 'save'), false);
  assert.equal(view.render()('PdfReceiptPreview'), undefined);
});

test('Close still waits for a receipt write to settle', async () => {
  const removal = Promise.withResolvers();
  const view = gallery({ items: [savedReceipt], remove: () => removal.promise });
  view.connect();
  view.render()('Button', 'Remove').onPress();
  assert.match(view.render().textContent(), /attachment and its description.*Copies you downloaded or shared can remain/);
  view.render()('Button', 'Remove receipt').onPress();
  const pending = view.render();
  assert.equal(pending('Button', 'Remove receipt').loading, true);
  pending('LedgerActionDialog').onClose();
  assert.equal(view.closed, 0);
  removal.resolve({ removed: true });
  await flush();
  view.render()('LedgerActionDialog').onClose();
  assert.equal(view.closed, 1);
});

function requestRemoval(view) {
  view.connect();
  view.render()('Button', 'Remove').onPress();
  view.render()('Button', 'Remove receipt').onPress();
}

test('a stalled delete and its status check release the dialog without retrying or accepting late results', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const write = Promise.withResolvers();
  const read = Promise.withResolvers();
  const writes = [], reads = [];
  const view = gallery({
    items: [savedReceipt],
    remove: (_id, signal) => { writes.push(signal); return write.promise; },
    list: (_id, signal) => { reads.push(signal); return read.promise; },
  });
  requestRemoval(view);
  t.mock.timers.tick(15_000);
  await flush();
  assert.equal(writes[0].aborted, true);
  assert.equal(reads[0].aborted, false);
  t.mock.timers.tick(15_000);
  await flush();
  assert.equal(reads[0].aborted, true);
  assert.equal(view.render()('Button', 'Check removal status').disabled, false);
  write.resolve({ removed: true });
  read.resolve([]);
  await flush();
  assert.equal(writes.length, 1);
  assert.deepEqual(view.removalReads, [['list', 'fixture']]);
  const screen = view.render();
  assert.ok(screen('Button', 'Check removal status'));
  screen('LedgerActionDialog').onClose();
  assert.equal(view.closed, 1);
});

test('a lost removal reply checks the fresh list by ID and keeps another receipt with the same description', async () => {
  const reply = Promise.withResolvers();
  const writeIds = [];
  const other = { ...savedReceipt, id: 'another' };
  const view = gallery({ items: [savedReceipt, other], remove: async (id) => {
    writeIds.push(id);
    throw new Error('Reply lost');
  }, list: () => reply.promise });
  requestRemoval(view);
  await flush();
  view.changeReceipts([other]);
  assert.equal(view.render()('ErrorNotice'), undefined);
  assert.ok(view.render()('Button', 'Remove receipt').loading);
  reply.resolve([other]);
  await flush();
  let result = view.render();
  assert.ok(result('Button', 'Open'));
  assert.equal(result('Button', 'Open', 1), undefined);
  assert.equal(result('Text', undefined, 3).children, 'Receipt removed.');
  assert.equal(result('ErrorNotice'), undefined);
  assert.deepEqual(writeIds, [savedReceipt.id]);
  assert.deepEqual(view.removalReads, [['list', 'fixture']]);

  // A read that was already in flight cannot bring a confirmed removal back.
  view.changeReceipts([savedReceipt, other]);
  result = view.render();
  assert.equal(result('Button', 'Open', 1), undefined);
  assert.equal(result('ErrorNotice'), undefined);
});

test('a lost reply for the last receipt verifies the owned transaction before describing an empty list', async () => {
  for (const ownsReceipt of [true, false]) {
    const writeIds = [];
    const view = gallery({ items: [savedReceipt], ownsReceipt, remove: async (id) => {
      writeIds.push(id);
      throw new Error('Reply lost');
    }, list: async () => [] });
    requestRemoval(view);
    await flush();
    const result = view.render();
    assert.equal(result('ErrorNotice'), undefined);
    assert.deepEqual(writeIds, [savedReceipt.id]);
    assert.deepEqual(view.removalReads, [
      ['list', 'fixture'],
      ['transactions', [['id', 'fixture'], ['household_id', 'home'], ['deleted_at', null]]],
      ['accounts', [['id', 'account'], ['owner_user_id', 'reader'], ['household_id', 'home'],
        ['deleted_at', null], ['merged_into_account_id', null]]],
    ]);
    if (ownsReceipt) {
      assert.equal(result('Text', undefined, 2).children, 'The refreshed list no longer shows this receipt.');
      assert.equal(result('Button', 'Check removal status'), undefined);
    } else {
      assert.match(result('Text').children, /Could not confirm whether this receipt was removed/);
      result('Button', 'Check removal status').onPress();
      await flush();
      assert.deepEqual(writeIds, [savedReceipt.id]);
      assert.ok(view.render()('Button', 'Check removal status'));
    }
  }
});

test('a pending removal is distinct from a denied status check and can be finished by explicit request', async () => {
  const writes = [];
  let canCheck = false;
  const view = gallery({ items: [savedReceipt], remove: async (id) => {
    writes.push(id);
    if (writes.length === 1) throw new Error('Reply lost');
    return { removed: true };
  }, list: async () => {
    if (!canCheck) throw new Error('Permission is unavailable');
    return [{ ...savedReceipt, state: 'deleting' }];
  } });
  requestRemoval(view);
  await flush();
  const unknown = view.render();
  assert.equal(unknown('ErrorNotice'), undefined);
  assert.match(unknown('Text').children, /Could not confirm whether this receipt was removed/);
  canCheck = true;
  unknown('Button', 'Check removal status').onPress();
  await flush();
  assert.deepEqual(writes, [savedReceipt.id]);
  const pending = view.render();
  assert.equal(pending('Text').children, 'Receipt removal is pending.');
  pending('Button', 'Finish removal').onPress();
  await flush();
  assert.deepEqual(writes, [savedReceipt.id, savedReceipt.id]);
  assert.equal(view.render()('Text', undefined, 2).children, 'Receipt removed.');
});

test('a latest list that drops a previously present receipt requires another read-only status check', async () => {
  let rows = [savedReceipt];
  let writes = 0;
  const view = gallery({ items: rows, remove: async () => { writes++; throw new Error('Reply lost'); }, list: async () => rows });
  requestRemoval(view);
  await flush();
  assert.match(view.render()('Text', undefined, 1).children, /still in the refreshed list/);
  rows = [];
  view.changeReceipts(rows);
  const unknown = view.render();
  assert.equal(unknown('Button', 'Remove receipt'), undefined);
  unknown('Button', 'Check removal status').onPress();
  await flush();
  assert.equal(writes, 1);
  assert.equal(view.render()('Text', undefined, 2).children, 'The refreshed list no longer shows this receipt.');
});

test('a fresh removal result from a retired access revision cannot replace the current gallery', async () => {
  const late = Promise.withResolvers();
  let requestSignal;
  const other = { ...savedReceipt, id: 'another' };
  const view = gallery({ items: [savedReceipt, other], remove: async () => { throw new Error('Reply lost'); },
    list: (_id, signal) => { requestSignal = signal; return late.promise; } });
  requestRemoval(view);
  await flush();
  view.changeAccess({ revision: 1 });
  assert.equal(requestSignal.aborted, true);
  late.resolve([other]);
  await flush();
  const result = view.render();
  assert.ok(result('Button', 'Check removal status'));
  result('Button', 'Cancel').onPress();
  assert.ok(view.render()('Button', 'Open', 1));
});

test('a saved image reuses its preview bytes for explicit on-device reading and split review', async () => {
  for (const platform of ['android', 'ios']) {
    const file = new Blob(['image']);
    const image = { file: await file.arrayBuffer(), contentType: 'image/jpeg' };
    const reads = [];
    const applied = [];
    const target = { ...purchase, onApply: (rows) => applied.push(rows) };
    const view = gallery({ platform, items: [savedReceipt], download: async () => file,
      prepare: async (previewFile) => {
        assert.equal(previewFile, file);
        return { imageUri: 'data:image/jpeg;base64,fixture', loadScanImage: async () => image };
      }, read: async (source) => { reads.push(source); return teaScan; } });
    const unchecked = await openSavedPreview(view, undefined);
    assert.equal(unchecked('Button', 'Read item prices on this device'), undefined);
    const preview = view.render(target);
    assert.equal(preview.entryControl(), 'Read item prices on this device');
    assert.equal(preview('Image').accessible, platform === 'ios');
    if (platform === 'android') assert.equal(preview('Image').screenReaderFocusable, true);
    assert.deepEqual(reads, []);
    assert.equal(preview('Button', 'Save receipt'), undefined);
    preview('Button', 'Read item prices on this device').onPress();
    await flush();
    const review = view.render(target)('ReceiptPasteReview');
    assert.equal(review.initialScannedText, teaScan.text);
    assert.equal(review.sourcePicture, sourcePicture);
    assert.deepEqual(reads, [image]);
    assert.deepEqual(applied, []);
    review.onCancel();
    view.render(target)('Button', 'Discard review').onPress();
    view.render(target);
    await flush();
    view.render(target)('Button', 'Read item prices on this device').onPress();
    await flush();
    const edits = [{ name: 'Edited item', price: '8.00' }];
    view.render(target)('ReceiptPasteReview').onApply(edits);
    assert.deepEqual(applied, [edits]);
    assert.deepEqual(view.calls, [['download', savedReceipt.id]]);
  }
});

test('a web PDF stays inside the signed-in receipt view and never opens or saves a second copy automatically', async () => {
  const receipt = { ...savedReceipt, content_type: 'application/pdf' };
  const pdfFile = new Blob(['%PDF-1.4']);
  const view = gallery({ platform: 'web', items: [receipt], prepare: async () => ({ pdfFile }) });
  const screen = await openSavedPreview(view, undefined, receipt);
  assert.equal(screen('PdfReceiptPreview').file, pdfFile);
  assert.equal(screen('PdfReceiptPreview').label, 'Parking');
  assert.equal(screen('Button', 'Open PDF in new tab'), undefined);
  assert.equal(screen.entryControl(), 'Download');
  assert.match(screen.textContent(), /^Downloaded copies stay on this device after you sign out\.$/m);
  assert.deepEqual(view.calls, [['download', receipt.id]]);
  view.changeAccess({ status: 'checking' });
  assert.equal(view.render()('PdfReceiptPreview'), undefined);
  view.suspend();
  view.changeAccess({ status: 'ready', revision: 1 });
  assert.equal(view.render()('PdfReceiptPreview'), undefined);
  assert.deepEqual(view.calls, [['download', receipt.id]]);
});

test('native opens a PDF inside its receipt and shares only on explicit request', async () => {
  for (const [platform, label] of [['ios', 'Save or share PDF'], ['android', 'Share PDF']]) {
    const receipt = { ...savedReceipt, content_type: 'application/pdf' };
    const pdfFile = new Blob(['%PDF-1.4']);
    const view = gallery({ platform, items: [receipt], download: async () => pdfFile, prepare: async (file) => ({ pdfFile: file }) });
    const screen = await openSavedPreview(view, undefined, receipt);
    assert.equal(screen('PdfReceiptPreview').file, pdfFile);
    assert.equal(screen('PdfReceiptPreview').isCurrent(), true);
    assert.equal(screen('Button', 'Read item prices on this device'), undefined);
    assert.match(screen.textContent(), /system share sheet.*complete original PDF, including every page.*copies stay outside Mintea/);
    assert.equal(screen('Button', label).accessibilityLabel, `${label}, all pages`);
    assert.deepEqual(view.calls, [['download', receipt.id]]);
    await screen('Button', label).onPress();
    await flush();
    assert.deepEqual(view.calls, [['download', receipt.id], ['download', receipt.id], ['save', receipt.id + '.jpg', 'application/pdf']]);
    screen('Button', 'Back to receipts').onPress();
    assert.equal(screen('PdfReceiptPreview').isCurrent(), false);
    assert.equal(view.render()('PdfReceiptPreview'), undefined);
  }
});

test('a native PDF is retired when the device locks, access changes or the receipt disappears', async () => {
  const receipt = { ...savedReceipt, content_type: 'application/pdf' };
  const transitions = [
    [(view) => view.changeAppState('inactive'), (view) => view.changeAppState('active')],
    [(view) => view.changeAccess({ status: 'checking' }), (view) => view.changeAccess({ status: 'ready' })],
    [(view) => view.replaceSession(), () => {}],
    [(view) => view.changeFocus(false), (view) => view.changeFocus(true)],
    [(view) => view.changeReceipts([]), (view) => view.changeReceipts([receipt])],
    [(view) => view.suspend(), () => {}],
  ];
  for (const [revoke, returnToGallery] of transitions) {
    const view = gallery({ platform: 'android', items: [receipt], prepare: async (file) => ({ pdfFile: file }) });
    const before = await openSavedPreview(view, undefined, receipt);
    const isCurrent = before('PdfReceiptPreview').isCurrent;
    assert.equal(isCurrent(), true);
    revoke(view);
    assert.equal(view.render()('PdfReceiptPreview'), undefined);
    assert.equal(isCurrent(), false);
    returnToGallery(view);
    assert.equal(view.render()('PdfReceiptPreview'), undefined);
    before('Button', 'Share PDF').onPress();
    await flush();
    assert.deepEqual(view.calls, [['download', receipt.id]]);
  }
});

test('an explicit PDF share cannot finish after the attachment leaves the verified gallery', async () => {
  const receipt = { ...savedReceipt, content_type: 'application/pdf' };
  const pdfFile = new Blob(['%PDF-1.4']);
  const pendingShare = Promise.withResolvers();
  let downloads = 0;
  const view = gallery({ platform: 'android', items: [receipt], prepare: async (file) => ({ pdfFile: file }),
    download: () => ++downloads === 1 ? Promise.resolve(pdfFile) : pendingShare.promise });
  const active = await openSavedPreview(view, undefined, receipt);
  active('Button', 'Share PDF').onPress();
  assert.equal(downloads, 2);
  view.changeReceipts([]);
  assert.equal(view.render()('PdfReceiptPreview'), undefined);
  pendingShare.resolve(pdfFile);
  await flush();
  assert.deepEqual(view.calls, [['download', receipt.id], ['download', receipt.id]]);
});

function nativePdfView({ available = true } = {}) {
  const values = [];
  const requests = [];
  const file = new Blob(['%PDF-1.4']);
  let next;
  let effects;
  let current = true;
  const isCurrent = () => current;
  const PdfReceiptPreview = loadComponent('PdfReceiptPreview', {
    react: {
      useState(initial) {
        const slot = next++;
        if (!(slot in values)) values[slot] = initial;
        return [values[slot], (value) => { values[slot] = typeof value === 'function' ? value(values[slot]) : value; }];
      },
      useRef(value) { return values[next++] ??= { current: value }; },
      useEffect(effect, deps) {
        const slot = next++;
        const previous = values[slot];
        if (previous && deps.every((value, index) => Object.is(value, previous.deps[index]))) return;
        effects.push(() => {
          previous?.cleanup();
          values[slot] = { deps, cleanup: effect() };
        });
      },
    },
    'react/jsx-runtime': jsxRuntime,
    'react-native': { Image: 'Image', ScrollView: 'ScrollView', Text: 'Text', View: 'View', Platform: { OS: 'android' } },
    '../lib/receiptPdf': { receiptPdfRenderer: { available, render: (incoming, number, valid) => {
      assert.equal(incoming, file);
      const request = Promise.withResolvers();
      requests.push({ ...request, number, valid });
      return request.promise;
    } } },
    './ui': { Button: 'Button', IconButton: 'IconButton', ErrorNotice: 'ErrorNotice' },
  });
  return {
    requests,
    withdraw() { current = false; },
    render() {
      next = 0;
      effects = [];
      const nodes = renderedElements(PdfReceiptPreview({ file, label: 'Parking receipt', isCurrent }));
      effects.forEach((effect) => effect());
      return (type, label) => nodes.find((node) => node.type === type &&
        (label === undefined || node.props.label === label))?.props;
    },
  };
}

test('the native reader shows one exact page and fits or zooms it in a narrow dialog', async () => {
  const view = nativePdfView();
  view.render()('View').onLayout({ nativeEvent: { layout: { width: 280 } } });
  assert.equal(view.requests[0].number, 1);
  assert.equal(view.render()('Image'), undefined);
  view.requests[0].resolve({ ...sourcePicture, pageCount: 2 });
  await flush();
  let get = view.render();
  assert.equal(get('IconButton', 'Previous page').disabled, true);
  assert.deepEqual(get('Image').style, { width: 280, height: 560 });
  assert.equal(get('Image').accessibilityLabel, 'Preview of Parking receipt, page 1 of 2');
  assert.equal(get('Image').screenReaderFocusable, true);
  get('Button', 'Zoom in').onPress();
  get = view.render();
  assert.deepEqual(get('Image').style, { width: 560, height: 1120 });
  assert.equal(get('ScrollView').horizontal, true);
  assert.equal(view.requests.length, 1);
  get('Button', 'Fit width').onPress();
  view.render()('IconButton', 'Next page').onPress();
  get = view.render();
  assert.equal(get('Image'), undefined);
  assert.equal(get('IconButton', 'Next page').disabled, true);
  assert.equal(view.requests[1].number, 2);

  get('IconButton', 'Previous page').onPress();
  view.render();
  assert.equal(view.requests[1].valid(), false);
  assert.equal(view.requests[2].number, 1);
  view.requests[1].resolve({ uri: 'data:image/jpeg;base64,page2', width: 1, height: 1800, pageCount: 2 });
  await flush();
  assert.equal(view.render()('Image'), undefined);
  view.requests[2].resolve({ ...sourcePicture, width: 1, height: 1800, pageCount: 2 });
  await flush();
  assert.deepEqual(view.render()('Image').style, { width: 1, height: 1800 });
});

test('native render failure and an unavailable renderer fall back without opening a receipt', async () => {
  const unavailable = nativePdfView({ available: false });
  assert.match(unavailable.render()('ErrorNotice').message, /share the original file/);
  assert.deepEqual(unavailable.requests, []);
  for (const retired of [false, true]) {
    const view = nativePdfView();
    view.render();
    if (retired) view.withdraw();
    view.requests[0].reject(new Error('Private document parser message'));
    await flush();
    const get = view.render();
    assert.equal(get('Image'), undefined);
    const error = get('ErrorNotice')?.message;
    if (retired) assert.equal(error, undefined);
    else {
      assert.match(error, /share the original file/);
      assert.doesNotMatch(error, /Private document parser/);
    }
  }
});

test('native PDF retry rerenders a failed first page or decoded page and ignores retired retries', async () => {
  const view = nativePdfView();
  view.render()('View').onLayout({ nativeEvent: { layout: { width: 280 } } });
  view.requests[0].reject(new Error('Native render failed'));
  await flush();
  const retryFirst = view.render()('ErrorNotice').onRetry;
  assert.equal(typeof retryFirst, 'function');
  retryFirst();
  retryFirst();
  assert.equal(view.render()('ErrorNotice'), undefined);
  assert.deepEqual(view.requests.map(({ number }) => number), [1, 1]);
  view.requests[1].resolve({ ...sourcePicture, pageCount: 2 });
  await flush();
  view.render()('IconButton', 'Next page').onPress();
  view.render();
  view.requests[2].resolve({ ...sourcePicture, pageCount: 2 });
  await flush();
  const failingImage = view.render()('Image');
  failingImage.onError();
  const failed = view.render();
  assert.equal(failed('Image'), undefined);
  const retrySecond = failed('ErrorNotice').onRetry;
  retrySecond();
  view.render();
  assert.deepEqual(view.requests.map(({ number }) => number), [1, 1, 2, 2]);
  view.requests[3].resolve({ ...sourcePicture, pageCount: 2 });
  await flush();
  failingImage.onError();
  assert.match(view.render()('Image').accessibilityLabel, /page 2 of 2/);

  view.render()('Image').onError();
  const retiredPage = view.render();
  const retiredRetry = retiredPage('ErrorNotice').onRetry;
  retiredPage('IconButton', 'Previous page').onPress();
  view.render()('IconButton', 'Next page').onPress();
  view.render();
  retiredRetry();
  view.render();
  assert.equal(view.requests.length, 6);
  view.requests[5].reject(new Error('Native render failed'));
  await flush();
  const accessRetired = view.render()('ErrorNotice').onRetry;
  view.withdraw();
  accessRetired();
  assert.equal(view.render()('Image'), undefined);
  assert.equal(view.requests.length, 6);
});

test('a preview URL prepared after a session ends is immediately released', async () => {
  const prepared = Promise.withResolvers();
  let disposed = 0;
  const view = gallery({ platform: 'web', items: [savedReceipt], prepare: () => prepared.promise });
  await openSavedPreview(view, undefined, savedReceipt);
  view.suspend();
  prepared.resolve({ imageUri: 'blob:receipt', dispose: () => { disposed++; } });
  await flush();
  assert.equal(disposed, 1);
});

test('saved previews only offer reading for a usable image, an available reader and an eligible transaction', async () => {
  const target = { ...purchase, onApply: () => assert.fail('cannot apply') };
  const loadScanImage = async () => assert.fail('cannot read');
  for (const [platform, receipt, scanTarget, available, preview] of [
    ['android', savedReceipt, target, false, { loadScanImage }],
    ['android', savedReceipt, undefined, true, { loadScanImage }],
    ['android', { ...savedReceipt, content_type: 'application/pdf' }, target, true, {}],
    ['web', savedReceipt, target, true, { imageUri: 'blob:test' }],
    ['ios', savedReceipt, target, true, null],
  ]) {
    const view = gallery({ platform, items: [receipt], read: available ? async () => assert.fail('cannot read') : undefined,
      prepare: async () => { if (!preview) throw new Error('Cannot preview'); return preview; } });
    const screen = await openSavedPreview(view, scanTarget, receipt);
    assert.equal(screen('Button', 'Read item prices on this device'), undefined);
    assert.ok(screen('Button', 'Back to receipts'));
  }
});

test('cancel, lock, and account changes invalidate saved reads before recognition or applying items', async () => {
  const target = { ...purchase, onApply: () => assert.fail('stale review applied') };
  const image = { file: new Uint8Array([1, 2, 3]).buffer, contentType: 'image/jpeg' };
  for (const invalidate of [
    (view) => { view.render(target)('Button', 'Cancel reading').onPress(); view.render(target)('LedgerActionDialog').onClose(); },
    (view) => { view.changeAccess({ status: 'checking' }); view.changeAccess({ status: 'ready', revision: 1 }); },
    (view) => { view.render({ ...target, key: 'purchase-v2' }); },
    (view) => { view.changeAppState('background'); view.suspend(); view.changeAppState('active'); view.render(target); },
  ]) {
    const bytes = Promise.withResolvers();
    const view = gallery({ platform: 'android', items: [savedReceipt],
      prepare: async () => ({ imageUri: 'data:image/jpeg;base64,fixture', loadScanImage: () => bytes.promise }),
      read: async () => assert.fail('stale bytes reached the reader') });
    (await openSavedPreview(view, target))('Button', 'Read item prices on this device').onPress();
    invalidate(view);
    bytes.resolve(image);
    await flush();
    assert.equal(view.render(target)('ReceiptPasteReview'), undefined);
  }

  const view = gallery({ items: [savedReceipt], prepare: async () => ({ loadScanImage: async () => image }), read: async () => teaScan });
  (await openSavedPreview(view, target))('Button', 'Read item prices on this device').onPress();
  await flush();
  const review = view.render(target)('ReceiptPasteReview');
  view.changeAccess({ revision: 1 });
  review.onApply([{ name: 'Tea', price: '8.00' }]);
  assert.equal(view.render(target)('ReceiptPasteReview'), undefined);
  assert.deepEqual(view.calls, [['download', savedReceipt.id]]);
});

test('saved image recognition errors keep the preview available to retry', async () => {
  const target = { ...purchase, onApply: () => assert.fail('cannot apply') };
  const view = gallery({ platform: 'android', items: [savedReceipt],
    prepare: async () => ({ loadScanImage: async () => ({ file: new ArrayBuffer(5), contentType: 'image/jpeg' }) }),
    read: async () => { throw new Error('Could not read item prices.'); } });
  (await openSavedPreview(view, target))('Button', 'Read item prices on this device').onPress();
  await flush();
  const screen = view.render(target);
  assert.equal(screen('ErrorNotice').message, 'Could not read item prices.');
  assert.equal(screen('Button', 'Read item prices on this device').disabled, false);
  assert.ok(screen('Button', 'Back to receipts'));
  assert.deepEqual(view.calls, [['download', savedReceipt.id]]);
});

test('a category check can retry for a staged or saved image without choosing it again', async () => {
  const target = { ...purchase, onApply: () => {} };
  const image = { file: new ArrayBuffer(5), contentType: 'image/jpeg' };
  const local = gallery({ platform: 'android', initiallyAdding: true, read: async () => teaScan });
  local.connect();
  await local.render()('Button', 'Choose a photo').onPress();
  const saved = gallery({ platform: 'android', items: [savedReceipt],
    prepare: async () => ({ loadScanImage: async () => image }), read: async () => teaScan });
  await openSavedPreview(saved, undefined);
  for (const view of [local, saved]) {
    let retries = 0;
    const issue = { message: 'Could not check categories for receipt items.', onRetry: () => { retries++; } };
    const paused = view.render(undefined, issue);
    assert.equal(paused('Button', 'Read item prices on this device'), undefined);
    paused('ErrorNotice').onRetry();
    assert.equal(retries, 1);
    const ready = view.render(target);
    assert.equal(ready('ErrorNotice'), undefined);
    ready('Button', 'Read item prices on this device').onPress();
    await flush();
    assert.equal(view.render(target)('ReceiptPasteReview').initialScannedText, teaScan.text);
  }
  assert.deepEqual(local.calls, []);
  assert.deepEqual(saved.calls, [['download', savedReceipt.id]]);
});

test('a saved receipt removed during recognition cannot open item review', async () => {
  const target = { ...purchase, onApply: () => assert.fail('removed receipt applied') };
  const items = [savedReceipt];
  const result = Promise.withResolvers();
  const view = gallery({ items,
    prepare: async () => ({ loadScanImage: async () => ({ file: new ArrayBuffer(5), contentType: 'image/jpeg' }) }),
    read: () => result.promise });
  (await openSavedPreview(view, target))('Button', 'Read item prices on this device').onPress();
  await flush();
  items.splice(0, 1);
  view.render(target);
  result.resolve(teaScan);
  await flush();
  const screen = view.render(target);
  assert.equal(screen('ReceiptPasteReview'), undefined);
  assert.equal(screen('ErrorNotice').message, 'This receipt is no longer available.');
  assert.deepEqual(view.calls, [['download', savedReceipt.id]]);
});

test('a missing saved preview never traps the user in an unfinished scan', async () => {
  for (const platform of ['android', 'ios']) {
    for (const reason of ['removed', 'offline', 'access']) {
      const target = { ...purchase, onApply: () => assert.fail('cancelled review applied') };
      const items = [savedReceipt];
      const result = Promise.withResolvers();
      const view = gallery({ platform, items,
        prepare: async () => ({ loadScanImage: async () => ({ file: new ArrayBuffer(5), contentType: 'image/jpeg' }) }),
        read: () => result.promise });
      (await openSavedPreview(view, target))('Button', 'Read item prices on this device').onPress();
      await flush();
      if (reason === 'removed') items.pop();
      if (reason === 'offline') view.disconnect();
      if (reason === 'access') view.changeAccess({ status: 'checking' });
      view.render(target);
      const missing = view.render(target);
      assert.equal(missing('Image'), undefined);
      assert.equal(missing('Button', 'Cancel reading'), undefined);
      if (reason === 'removed') missing('Button', 'Back to receipts').onPress();
      view.render(target)('LedgerActionDialog').onClose();
      assert.equal(view.closed, 1);
      result.resolve(teaScan);
      await flush();
      assert.equal(view.render(target)('ReceiptPasteReview'), undefined);
      assert.deepEqual(view.calls, [['download', savedReceipt.id]]);
    }
  }
});

test('a saved image returning after an outage requires a fresh scan', async () => {
  const target = { ...purchase, onApply: () => assert.fail('stale review applied') };
  const result = Promise.withResolvers();
  const view = gallery({ platform: 'android', items: [savedReceipt],
    prepare: async () => ({ loadScanImage: async () => ({ file: new ArrayBuffer(5), contentType: 'image/jpeg' }) }),
    read: () => result.promise });
  (await openSavedPreview(view, target))('Button', 'Read item prices on this device').onPress();
  await flush();
  view.disconnect();
  view.render(target);
  view.connect();
  view.render(target);
  result.resolve(teaScan);
  await flush();
  assert.equal(view.render(target)('ReceiptPasteReview'), undefined);
  assert.equal(view.render(target)('Button', 'Read item prices on this device').disabled, false);
});

test('a receipt request from before suspension cannot open a preview or share after resume', async () => {
  const receipt = { id: 'fixture', description: null, content_type: 'application/pdf', state: 'available', size_bytes: 3,
    created_at: '2026-12-21' };
  for (const request of ['open', 'share']) {
    const download = Promise.withResolvers();
    let reads = 0;
    const view = gallery({ items: [receipt], prepare: async (pdfFile) => ({ pdfFile }), download: () => request === 'share' && reads++ === 0
      ? Promise.resolve(new Blob(['receipt'])) : download.promise });
    if (request === 'share') await openSavedPreview(view, undefined, receipt);
    else view.connect();
    view.render()('Button', request === 'open' ? 'Open' : 'Save or share PDF').onPress();
    view.changeAppState('background');
    view.suspend();
    view.changeAppState('active');
    view.render();
    download.resolve(new Blob(['receipt']));
    await flush();
    const resumed = view.render();
    assert.ok(resumed('Button', 'Open'));
    assert.equal(resumed('Button', 'Save or share PDF'), undefined);
    assert.deepEqual(view.calls, Array.from({ length: request === 'share' ? 2 : 1 }, () => ['download', receipt.id]));
  }
});

test('a downloaded receipt cannot be shared after account access or sign-in changes', async () => {
  for (const change of [(view) => view.access.revision++, (view) => view.replaceSession()]) {
    const receipt = { ...savedReceipt, id: 'fixture' };
    const download = Promise.withResolvers();
    let reads = 0;
    const view = gallery({ items: [receipt], download: () => reads++ === 0 ? Promise.resolve(new Blob(['receipt'])) : download.promise });
    (await openSavedPreview(view, undefined, receipt))('Button', 'Save or share receipt').onPress();
    change(view);
    download.resolve(new Blob(['receipt']));
    await flush();
    assert.deepEqual(view.calls, [['download', receipt.id], ['download', receipt.id]]);
  }
});

test('only the most recent open request can choose the receipt preview', async () => {
  const items = ['first', 'second'].map((id) => ({ id, description: 'Parking', content_type: 'image/jpeg',
    state: 'available', size_bytes: 6, created_at: '2026-12-21' }));
  const downloads = { first: Promise.withResolvers(), second: Promise.withResolvers() };
  const previews = [];
  const view = gallery({ items, download: (id) => downloads[id].promise, prepare: async (file) => { previews.push(file); return {}; } });
  view.connect();
  const get = view.render();
  get('Button', 'Open', 0).onPress();
  get('Button', 'Open', 1).onPress();
  const second = new Blob(['second']);
  downloads.second.resolve(second);
  await downloads.second.promise;
  view.render();
  downloads.first.resolve(new Blob(['first']));
  await downloads.first.promise;
  view.render();
  assert.deepEqual(previews, [second]);
});

test('a paused receipt gallery shows reconnect feedback instead of indefinite loading', () => {
  const view = gallery();
  const get = view.render();
  assert.equal(get('ErrorNotice').message, 'Reconnect to check your receipts.');
  assert.equal(get.textContent(), '');
  assert.ok(get('Button', 'Choose a receipt'));
});

test('reading prices is an explicit offline action and only the reviewed draft items leave the dialog', async () => {
  const reads = [];
  const applied = [];
  const target = { key: 'purchase-v1', currency: 'USD', postedCents: -800, onApply: (items) => applied.push(items) };
  const view = gallery({ initiallyAdding: true, read: async (image) => { reads.push(image); return teaScan; } });
  await view.render(target)('Button', 'Choose a photo').onPress();
  assert.deepEqual(reads, []);
  assert.equal(view.render()('Button', 'Read item prices on this device'), undefined);
  view.render(target)('Button', 'Read item prices on this device').onPress();
  await Promise.resolve();
  const reviewing = view.render(target);
  assert.equal(reviewing('Button', 'Save receipt').disabled, true);
  assert.match(reviewing.textContent(), /Adding items clears the selected file/);
  const review = reviewing('ReceiptPasteReview');
  assert.equal(review.initialScannedText, 'Tea 8.00');
  assert.equal(review.sourcePicture, sourcePicture);
  assert.equal(reads[0].file, view.chosen.file);
  assert.deepEqual(applied, []);
  const edits = [{ name: 'Iced tea', price: '7.25' }];
  review.onApply(edits);
  assert.deepEqual(applied, [edits]);
  assert.deepEqual(view.calls, []);
  assert.equal(view.render(target)('ReceiptPasteReview'), undefined);
});

function failedReceiptUpload(error) {
  return invokeFunction({ functions: { invoke: async () => ({ data: null, error }) } }, 'transaction-receipt');
}

test('saving and retrying the selected file are explicit and keep the current OCR review', async () => {
  const saving = Promise.withResolvers();
  const applied = [];
  let attempts = 0;
  const target = { ...purchase, onApply: (items) => applied.push(items) };
  const view = gallery({ platform: 'android', initiallyAdding: true, read: async () => teaScan, uploadFile: async () => {
    if (attempts++ === 0) return failedReceiptUpload(new FunctionsHttpError(Response.json({}, { status: 500 })));
    return saving.promise;
  } });
  view.connect();
  await view.render(target)('Button', 'Choose a photo').onPress();
  view.render(target)('Button', 'Read item prices on this device').onPress();
  await flush();
  const reviewing = view.render(target);
  const edited = [{ name: 'Iced tea', price: '7.25' }];
  assert.deepEqual(view.calls, []);
  const save = reviewing('Button', 'Save receipt');
  assert.equal(save.disabled, false);
  save.onPress();
  save.onPress();
  reviewing('ReceiptPasteReview').onApply(edited);
  assert.deepEqual(applied, []);
  await flush();
  const failed = view.render(target);
  assert.equal(failed('ErrorNotice').message,
    'We couldn’t confirm the upload. Choose Save receipt to try again. Your selected file and item edits are still here.');
  assert.equal(failed('ReceiptPasteReview').initialScannedText, teaScan.text);
  const retry = failed('Button', 'Save receipt');
  assert.equal(retry.disabled, false);
  retry.onPress();

  const uploading = view.render(target);
  assert.equal(uploading('ReceiptPasteReview').disabled, true);
  reviewing('ReceiptPasteReview').onCancel();
  assert.ok(view.render(target)('ReceiptPasteReview'), 'cannot discard edits during an upload');
  assert.deepEqual(applied, []);
  assert.deepEqual(view.calls[1], ['fixture', 'synthetic-request', view.chosen.file, 'image/jpeg']);
  assert.deepEqual(view.calls[3], view.calls[1]);
  assert.equal(view.calls.length, 4);

  saving.resolve();
  await flush();
  const saved = view.render(target);
  assert.equal(saved('Button', 'Save receipt'), undefined);
  assert.equal(saved('ReceiptPasteReview').initialScannedText, teaScan.text);
  retry.onPress();
  await flush();
  assert.equal(view.calls.length, 4, 'a retired upload button cannot resend the file');
  saved('ReceiptPasteReview').onCancel();
  const confirm = view.render(target);
  assert.match(confirm('Text').children, /read the saved receipt again/);
  confirm('Button', 'Keep reviewing').onPress();
  view.render(target)('ReceiptPasteReview').onApply(edited);
  assert.deepEqual(applied, [edited]);
  assert.equal(view.calls.length, 4);
});

test('a stalled Save releases the review and an explicit retry reuses the request while the first transport finishes', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const replies = [first, second];
  const view = gallery({ platform: 'android', initiallyAdding: true, read: async () => teaScan,
    uploadFile: () => replies.shift().promise });
  view.connect();
  await view.render(purchase)('Button', 'Choose a photo').onPress();
  view.render(purchase)('Button', 'Read item prices on this device').onPress();
  await flush();
  view.render(purchase)('Button', 'Save receipt').onPress();

  t.mock.timers.tick(59_999);
  assert.equal(view.uploadRequests[0].aborted, false);
  assert.equal(view.render(purchase)('ReceiptPasteReview').disabled, true);

  t.mock.timers.tick(1);
  await flush();
  const timedOut = view.render(purchase);
  assert.equal(view.uploadRequests[0].aborted, true);
  assert.equal(view.calls.length, 2, 'timeout never sends a new upload');
  assert.equal(timedOut('ErrorNotice').message,
    'We couldn’t confirm the upload. Choose Save receipt to try again. Your selected file and item edits are still here.');
  assert.equal(timedOut('ReceiptPasteReview').sourcePicture, sourcePicture);
  assert.equal(timedOut('ReceiptPasteReview').disabled, false);
  timedOut('LedgerActionDialog').onClose();
  view.render(purchase)('Button', 'Keep reviewing').onPress();
  const retry = view.render(purchase)('Button', 'Save receipt');
  assert.equal(retry.disabled, false);
  retry.onPress();
  assert.deepEqual(view.calls[3], view.calls[1]);
  assert.equal(view.uploadRequests[1].aborted, false);

  first.resolve({ receiptId: 'late-fixture' });
  await flush();
  assert.equal(view.render(purchase)('Button', 'Save receipt').loading, true);
  assert.deepEqual(view.refreshes, []);

  second.resolve({ receiptId: 'confirmed-fixture' });
  await flush();
  const saved = view.render(purchase);
  assert.equal(saved('Button', 'Save receipt'), undefined);
  assert.equal(saved('ReceiptPasteReview').sourcePicture, sourcePicture);
  assert.deepEqual(view.refreshes, ['refresh']);
});

test('switching readers aborts the old upload and its late reply cannot clear the new selection', async () => {
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  const replies = [first, second];
  const view = gallery({ platform: 'android', initiallyAdding: true, uploadFile: () => replies.shift().promise });
  view.connect();
  await view.render()('Button', 'Choose a photo').onPress();
  const oldSave = view.render()('Button', 'Save receipt');
  oldSave.onPress();

  view.replaceSession();
  const switched = view.render();
  assert.equal(switched('Button', 'Save receipt'), undefined);
  assert.equal(view.uploadRequests[0].aborted, true);
  oldSave.onPress();
  assert.equal(view.calls.length, 2);
  await switched('Button', 'Choose a photo').onPress();
  view.render()('Button', 'Save receipt').onPress();
  assert.equal(view.uploadRequests[1].aborted, false);
  assert.notEqual(view.calls[3][1], view.calls[1][1]);

  first.resolve({ receiptId: 'old-receipt' });
  await flush();
  assert.equal(view.render()('Button', 'Save receipt').loading, true);
  assert.deepEqual(view.refreshes, []);

  second.resolve({ receiptId: 'new-receipt' });
  await flush();
  assert.equal(view.render()('Button', 'Save receipt'), undefined);
  assert.deepEqual(view.refreshes, ['refresh']);
});

test('an upload reply before the reader switch renders cannot publish success', async () => {
  const first = Promise.withResolvers();
  const view = gallery({ platform: 'android', initiallyAdding: true, uploadFile: () => first.promise });
  view.connect();
  await view.render()('Button', 'Choose a photo').onPress();
  view.render()('Button', 'Save receipt').onPress();

  view.replaceSession();
  first.resolve({ receiptId: 'late-fixture' });
  await flush();
  const switched = view.render();
  assert.ok(switched('Button', 'Choose a photo'));
  assert.equal(switched('Text')?.children === 'Receipt added.', false);
  assert.deepEqual(view.refreshes, []);
});

const retiredUploadResponse = () => Response.json({
  code: 'receipt_upload_retired',
  error: 'The upload was cleared. Choose Save receipt to start a new upload.',
}, { status: 409 });

const pausedUploadResponse = () => Response.json({
  code: 'receipt_upload_paused',
  error: 'Private fixture detail',
}, { status: 503 });

test('a held build ignores an add-receipt deep link and keeps owner read and removal', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    const view = gallery({ platform, initiallyAdding: true, items: [savedReceipt], canEnterReceiptItems: true,
      receiptUploadsEnabled: false, prepare: async () => ({ loadScanImage: async () => view.chosen }),
    });
    view.connect();
    const held = view.render(purchase);
    assert.match(held.textContent(), /Adding new receipt attachments is paused.*Calculate from receipt under Actions/s);
    for (const label of ['Add a receipt', 'Choose a file', 'Choose a photo', 'Take a photo', 'Save receipt']) {
      assert.equal(held('Button', label), undefined, label);
    }
    assert.ok(held('Button', 'Remove'));
    held('Button', 'Open').onPress();
    await flush();
    assert.deepEqual(view.calls, [['download', savedReceipt.id]]);
    assert.equal(view.render(purchase)('Button', 'Read item prices on this device'), undefined);
  }
});

test('paused uploads keep the file and manual price entry available, and the reader can open existing receipts', async () => {
  const view = gallery({ platform: 'web', initiallyAdding: true, items: [savedReceipt], canEnterReceiptItems: true,
    uploadFile: () => failedReceiptUpload(new FunctionsHttpError(pausedUploadResponse())) });
  view.connect();
  await view.render()('Button', 'Choose a file').onPress();
  const firstSave = view.render()('Button', 'Save receipt');
  firstSave.onPress();
  await flush();

  const paused = view.render();
  assert.equal(paused('ErrorNotice').message,
    'Adding new receipt attachments is paused. You can still open existing receipts. Your selected file is still here.');
  assert.match(paused.textContent(), /fixture.jpg/);
  assert.match(paused.textContent(), /Calculate from receipt under Actions to enter prices by hand/);
  assert.equal(paused('Button', 'Save receipt'), undefined);
  assert.equal(paused('Button', 'Try saving again').disabled, false);
  assert.equal(view.uploadRequests.length, 1);

  paused('Button', 'Back to receipts').onPress();
  view.render()('Button', 'Discard selection').onPress();
  view.render()('Button', 'Open').onPress();
  await flush();
  firstSave.onPress();
  assert.equal(view.uploadRequests.length, 1);
  assert.deepEqual(view.calls.at(-1), ['download', savedReceipt.id]);
});

test('a paused file can be scanned and explicitly retried with the same request or used without attachment', async () => {
  const applied = [];
  const target = { ...purchase, onApply: (items) => applied.push(items) };
  const view = gallery({ platform: 'android', initiallyAdding: true, read: async () => teaScan,
    uploadFile: () => failedReceiptUpload(new FunctionsHttpError(pausedUploadResponse())) });
  view.connect();
  await view.render(target)('Button', 'Choose a photo').onPress();
  view.render(target)('Button', 'Save receipt').onPress();
  await flush();
  const paused = view.render(target);
  assert.match(paused.textContent(), /read item prices on this device and review them without attaching the file/);
  paused('Button', 'Read item prices on this device').onPress();
  await flush();

  const reviewing = view.render(target);
  assert.equal(reviewing('ReceiptPasteReview').sourcePicture, sourcePicture);
  assert.match(reviewing('ErrorNotice').message, /paused.*Your selected file and item edits are still here/);
  assert.equal(view.uploadRequests.length, 1, 'reading and reviewing a file stays local');
  reviewing('Button', 'Try saving again').onPress();
  await flush();
  assert.equal(view.uploadRequests.length, 2);
  assert.deepEqual(view.calls[3], view.calls[1], 'a pause does not retire the upload request');
  const edited = [{ name: 'Iced tea', price: '7.25' }];
  view.render(target)('ReceiptPasteReview').onApply(edited);
  assert.deepEqual(applied, [edited]);
  assert.equal(view.uploadRequests.length, 2, 'applying item prices does not upload an attachment');
});

test('a confirmed retired request starts a fresh upload only on Save and keeps the price review', async () => {
  const applied = [];
  const target = { ...purchase, onApply: (items) => applied.push(items) };
  const queued = [
    new FunctionsHttpError(retiredUploadResponse()),
    new FunctionsFetchError(new Error('Synthetic connection failure after retry')),
    null,
  ];
  const view = gallery({ platform: 'android', initiallyAdding: true, read: async () => teaScan, uploadFile: async () => {
    const error = queued.shift();
    return error ? failedReceiptUpload(error) : { receiptId: 'receipt-fixture' };
  } });
  view.connect();
  await view.render(target)('Button', 'Choose a photo').onPress();
  view.render(target)('Button', 'Read item prices on this device').onPress();
  await flush();
  const reviewing = view.render(target);
  const previousSave = reviewing('Button', 'Save receipt');
  const edited = [{ name: 'Iced tea', price: '7.25' }];
  previousSave.onPress();
  await flush();

  const retired = view.render(target);
  assert.equal(retired('ErrorNotice').message,
    'The upload was cleared. Choose Save receipt to start a new upload. Your selected file and item edits are still here.');
  assert.equal(retired('ReceiptPasteReview').sourcePicture, sourcePicture);
  previousSave.onPress();
  assert.equal(view.calls.length, 2, 'only the current Save action can start the fresh upload');
  const retry = retired('Button', 'Save receipt');
  retry.onPress();
  retry.onPress();
  await flush();
  assert.deepEqual(view.calls[1], ['fixture', 'synthetic-request', view.chosen.file, 'image/jpeg']);
  assert.deepEqual(view.calls[3], ['fixture', 'synthetic-request-2', view.chosen.file, 'image/jpeg']);

  view.render(target)('Button', 'Save receipt').onPress();
  await flush();
  assert.deepEqual(view.calls[5], view.calls[3], 'a subsequent ambiguous failure keeps the new request ID');
  const saved = view.render(target);
  assert.equal(saved('Button', 'Save receipt'), undefined);
  assert.equal(saved('ReceiptPasteReview').sourcePicture, sourcePicture);
  saved('ReceiptPasteReview').onApply(edited);
  assert.deepEqual(applied, [edited]);
});

test('starting a price review after retirement still lets Save use a fresh request', async () => {
  let attempts = 0;
  const view = gallery({ platform: 'android', initiallyAdding: true, read: async () => teaScan, uploadFile: () =>
    attempts++ === 0 ? failedReceiptUpload(new FunctionsHttpError(retiredUploadResponse())) :
      Promise.resolve({ receiptId: 'receipt-fixture' }) });
  view.connect();
  await view.render(purchase)('Button', 'Choose a photo').onPress();
  view.render(purchase)('Button', 'Save receipt').onPress();
  await flush();
  view.render(purchase)('Button', 'Read item prices on this device').onPress();
  await flush();
  const reviewing = view.render(purchase);
  assert.equal(reviewing('ReceiptPasteReview').sourcePicture, sourcePicture);
  reviewing('Button', 'Save receipt').onPress();
  await flush();
  assert.deepEqual(view.calls[3], ['fixture', 'synthetic-request-2', view.chosen.file, 'image/jpeg']);
  assert.equal(view.render(purchase)('ReceiptPasteReview').sourcePicture, sourcePicture);
});

test('a retired upload retry cannot restart from a stale transaction, session, or access revision', async () => {
  for (const changeScope of [
    (view) => view.replaceTransaction(),
    (view) => view.replaceSession(),
    (view) => view.changeAccess({ revision: 1 }),
  ]) {
    const view = gallery({ platform: 'android', initiallyAdding: true,
      uploadFile: () => failedReceiptUpload(new FunctionsHttpError(retiredUploadResponse())) });
    view.connect();
    await view.render()('Button', 'Choose a photo').onPress();
    view.render()('Button', 'Save receipt').onPress();
    await flush();
    const retry = view.render()('Button', 'Save receipt');
    changeScope(view);
    view.render();
    retry.onPress();
    assert.equal(view.calls.length, 2);
  }
});

test('receipt review shows known recovery instructions and replaces private or unreadable error bodies', async () => {
  const fallback = 'We couldn’t confirm the upload. Choose Save receipt to try again.';
  const conflict = 'This upload is still unfinished. Refresh or remove the unfinished receipt before retrying.';
  const responses = [
    [new Response('Private fixture path /account/photos/123', { status: 500 }), fallback],
    [Response.json({ error: 'Private fixture account name and row details' }, { status: 500 }), fallback],
    [Response.json({ error: conflict }, { status: 409 }), conflict],

    [Response.json({ error: 'Choose the receipt again before uploading.' }, { status: 409 }),
      'Choose the receipt again before uploading.'],

    [Response.json({ code: 'receipt_upload_retired', error: 'Private fixture detail' }, { status: 403 }), fallback],
    [Response.json({ code: 'receipt_upload_paused', error: 'Private fixture detail' }, { status: 409 }), fallback],
    [Response.json({ error: 'Receipt files can be up to 5 MB.' }, { status: 413 }), 'Receipt files can be up to 5 MB.'],
  ];
  for (const [response, message] of responses) {
    const view = gallery({ platform: 'android', initiallyAdding: true, read: async () => teaScan,
      uploadFile: () => failedReceiptUpload(new FunctionsHttpError(response.clone())) });
    view.connect();
    await view.render(purchase)('Button', 'Choose a photo').onPress();
    view.render(purchase)('Button', 'Read item prices on this device').onPress();
    await flush();
    view.render(purchase)('Button', 'Save receipt').onPress();
    await flush();
    const failed = view.render(purchase);
    assert.equal(failed('ErrorNotice').message, `${message} Your selected file and item edits are still here.`);
    assert.equal(failed('ReceiptPasteReview').sourcePicture, sourcePicture);
    const retry = failed('Button', 'Save receipt');
    assert.equal(retry.disabled, false);
    retry.onPress();
    await flush();
    assert.deepEqual(view.calls[3], view.calls[1]);
  }
});

test('a receipt upload interrupted by a network failure can be retried with the same file after reconnecting', async () => {
  let attempts = 0;
  const view = gallery({ platform: 'android', initiallyAdding: true, read: async () => teaScan, uploadFile: async () => {
    if (attempts++ === 0) return failedReceiptUpload(new FunctionsFetchError(new Error('Private fixture request details')));
    return { receiptId: 'receipt-fixture' };
  } });
  view.connect();
  await view.render(purchase)('Button', 'Choose a photo').onPress();
  view.render(purchase)('Button', 'Read item prices on this device').onPress();
  await flush();
  view.render(purchase)('Button', 'Save receipt').onPress();
  view.disconnect();
  await flush();

  const offline = view.render(purchase);
  assert.equal(offline('ErrorNotice').message,
    'We couldn’t confirm the upload. Reconnect and choose Save receipt again. Your selected file and item edits are still here.');
  assert.equal(offline('ReceiptPasteReview').sourcePicture, sourcePicture);
  assert.equal(offline('Button', 'Save receipt').disabled, true);

  view.connect();
  const connected = view.render(purchase);
  assert.equal(connected('ErrorNotice').message,
    'We couldn’t reach Mintea. Check your connection and choose Save receipt again. Your selected file and item edits are still here.');
  assert.equal(connected('Button', 'Save receipt').disabled, false);
  connected('Button', 'Save receipt').onPress();
  await flush();
  assert.deepEqual(view.calls[3], view.calls[1]);
  assert.equal(view.render(purchase)('Button', 'Save receipt'), undefined);
});

test('finishing a receipt scan during suspension keeps the picked file and allows a new scan', async () => {
  const first = Promise.withResolvers();
  let reads = 0;
  const view = gallery({ initiallyAdding: true, read: () => reads++ === 0 ? first.promise : Promise.resolve(teaScan) });
  const target = { key: 'purchase-v1', currency: 'USD', postedCents: -800, onApply: () => {} };
  await view.render(target)('Button', 'Choose a photo').onPress();
  view.render(target)('Button', 'Read item prices on this device').onPress();

  view.changeAppState('background');
  view.suspend();
  first.resolve({ ...teaScan, text: 'Stale scan 8.00' });
  await first.promise;
  view.changeAppState('active');

  const resumed = view.render(target);
  assert.equal(resumed('ReceiptPasteReview'), undefined);
  assert.equal(resumed('Button', 'Read item prices on this device').loading, false);
  resumed('Button', 'Read item prices on this device').onPress();
  await Promise.resolve();
  assert.equal(view.render(target)('ReceiptPasteReview').sourcePicture, sourcePicture);
});

test('an interrupted native receipt read releases the staged file for retry before the old read finishes', async () => {
  for (const platform of ['android', 'ios']) {
    for (const interruption of ['background', 'access check', 'navigation']) {
      const first = Promise.withResolvers();
      const second = Promise.withResolvers();
      const scans = [];
      const target = { key: 'purchase-v1', currency: 'USD', postedCents: -800, onApply: () => {} };
      const view = gallery({ platform, initiallyAdding: true, read: (_image, isCurrent) => {
        scans.push(isCurrent);
        return scans.length === 1 ? first.promise : second.promise;
      } });
      view.connect();
      await view.render(target)('Button', 'Choose a photo').onPress();
      view.render(target)('Button', 'Read item prices on this device').onPress();
      assert.ok(view.render(target)('Button', 'Cancel reading'));

      if (interruption === 'background') {
        view.changeAppState('background');
        view.suspend();
        view.changeAppState('active');
      } else if (interruption === 'access check') {
        view.changeAccess({ status: 'checking' });
        view.changeAccess({ status: 'ready' });
      } else {
        view.changeFocus(false);
        view.render(target);
        view.changeFocus(true);
      }

      const resumed = view.render(target);
      assert.equal(resumed('Button', 'Cancel reading'), undefined, `${platform}: ${interruption}`);
      assert.equal(resumed('Button', 'Save receipt').disabled, false);
      resumed('Button', 'Read item prices on this device').onPress();
      assert.deepEqual(scans.map((isCurrent) => isCurrent()), [false, true]);
      first.resolve({ ...teaScan, text: 'Retired scan 8.00' });
      await first.promise;
      assert.ok(view.render(target)('Button', 'Cancel reading'), 'the late result must not release the newer read');
      assert.equal(view.render(target)('ReceiptPasteReview'), undefined);
      second.resolve(teaScan);
      await second.promise;
      assert.equal(view.render(target)('ReceiptPasteReview').initialScannedText, teaScan.text);
      assert.equal(scans.length, 2);
    }
  }
});

test('while preparing a receipt the only body action cancels without uploading or applying a late result', async () => {
  for (const [platform, label] of [['ios', 'Choose a photo'], ['android', 'Take a photo'], ['web', 'Choose a file']]) {
    const choice = Promise.withResolvers();
    let signal;
    const view = gallery({ platform, initiallyAdding: true, chooseFile: (_source, _cameraState, cancelSignal) => {
      signal = cancelSignal;
      return choice.promise;
    } });
    view.connect();
    const choosing = view.render();
    const status = (scene) => scene('Activity').children[1];
    const emptyStatus = status(choosing);
    assert.equal(emptyStatus.type, 'Text');
    assert.equal(emptyStatus.props.role, 'status');
    assert.equal(emptyStatus.props['aria-live'], 'polite');
    assert.equal(emptyStatus.props['aria-atomic'], true);
    assert.equal(emptyStatus.props.accessibilityLiveRegion, 'polite');
    assert.equal(emptyStatus.props.children, '');
    choosing('Button', label).onPress();
    const preparing = view.render();
    const body = renderedElements(preparing('ReceiptDialogContent').children);
    assert.equal(preparing.entryControl(), 'Cancel selection');
    assert.deepEqual(body.filter(({ type }) => type === 'Button').map(({ props }) => props.label), ['Cancel selection']);
    assert.equal(preparing('ReceiptDialogContent').primaryAction, undefined);
    assert.equal(preparing('ActivityIndicator').accessible, false);
    assert.equal(status(preparing).type, emptyStatus.type);
    assert.equal(status(preparing).key, emptyStatus.key);
    assert.equal(status(preparing).props.children, 'Preparing your selection…');
    assert.ok(body.some(({ props }) => !props.accessibilityLiveRegion && props.children === 'Preparing your selection…'));
    assert.ok(body.some(({ props }) => String(props.children).includes('only when you choose Save receipt')));
    assert.equal(signal.aborted, false);
    preparing('Button', 'Cancel selection').onPress();
    assert.equal(signal.aborted, true);
    choice.resolve(view.chosen);
    await flush();
    const restored = view.render();
    assert.equal(status(restored).key, emptyStatus.key);
    assert.equal(status(restored).props.children, '');
    assert.equal(restored('Button', label).disabled, false);
    assert.equal(restored('Button', 'Save receipt'), undefined);
    assert.equal(view.calls.some(([action]) => action === 'upload'), false);
  }
});

test('receipt dialog teardown cancels picker resources and ignores late results after remount', async () => {
  for (const [platform, label] of [['web', 'Choose a file'], ['ios', 'Take a photo'], ['android', 'Choose a photo']]) {
    const first = Promise.withResolvers();
    const second = Promise.withResolvers();
    let initialSignal;
    const cleanup = [];
    const view = gallery({ platform, initiallyAdding: true, chooseFile: (_source, cameraState, signal) => {
      if (initialSignal) return second.promise;
      initialSignal = signal;
      signal.addEventListener('abort', () => cleanup.push(cameraState()), { once: true });
      return first.promise;
    } });
    view.connect();
    view.render()('Button', label).onPress();
    assert.ok(view.render()('Button', 'Cancel selection'));
    assert.equal(initialSignal.aborted, false);

    view.unmount();
    assert.equal(initialSignal.aborted, true, platform);
    assert.deepEqual(cleanup, ['canceled'], platform);
    const resumed = view.render();
    assert.equal(resumed('Button', 'Cancel selection'), undefined);
    assert.equal(resumed('Button', 'Save receipt'), undefined);
    resumed('Button', label).onPress();
    if (platform === 'ios') first.reject(new Error('Old picker callback'));
    else first.resolve(view.chosen);
    await flush();

    const preparing = view.render();
    assert.equal(preparing('ErrorNotice'), undefined);
    assert.ok(preparing('Button', 'Cancel selection'));
    assert.equal(preparing('Button', 'Save receipt'), undefined);
    second.resolve(view.chosen);
    await flush();
    assert.equal(view.render()('Button', 'Save receipt').disabled, false);
    assert.deepEqual(view.calls, []);
  }
});

test('web receipt preparation and cancellation recover focus only when it was lost', async () => {
  for (const outcome of ['cancel', 'selected', 'moved']) {
    const { document, Control } = keyboardFocus();
    const choice = Promise.withResolvers();
    const view = gallery({ platform: 'web', initiallyAdding: true, document, chooseFile: () => choice.promise });
    view.connect();
    const controls = view.render();
    const picker = controls('Button', 'Choose a file');
    const heading = new Control();
    controls('LedgerActionDialog').titleRef.current = heading;
    picker.ref.current = new Control();
    picker.ref.current.focus();
    picker.onPress();

    const preparing = view.render();
    picker.ref.current = null;
    const cancel = preparing('Button', 'Cancel selection');
    const cancelControl = new Control();
    cancel.ref.current = cancelControl;
    const elsewhere = new Control();
    document.activeElement = outcome === 'moved' ? elsewhere : document.body;
    view.paint();
    assert.equal(document.activeElement, outcome === 'moved' ? elsewhere : cancelControl);

    if (outcome !== 'selected') cancel.onPress();
    choice.resolve(view.chosen);
    await flush();
    const resumed = view.render();
    cancel.ref.current = null;
    const newPicker = new Control();
    const resumedPicker = resumed('Button', 'Choose a file');
    if (resumedPicker) resumedPicker.ref.current = newPicker;
    if (outcome !== 'moved') document.activeElement = document.body;
    view.paint();
    assert.equal(document.activeElement, outcome === 'cancel' ? newPicker : outcome === 'selected' ? heading : elsewhere);
  }
});

test('a native receipt file returned under an access cover is staged only on the original transaction and login', async () => {
  for (const change of ['same', 'replaceSession', 'replaceTransaction']) {
    const choice = Promise.withResolvers();
    const view = gallery({ platform: 'android', initiallyAdding: true, chooseFile: () => choice.promise });
    view.connect();
    view.render()('Button', 'Choose a file').onPress();
    view.changeAppState('background');
    view.changeAccess({ status: 'checking' });
    view.suspend();
    choice.resolve(view.chosen);
    await flush();
    if (change !== 'same') view[change]();
    view.changeAppState('active');
    view.changeAccess({ status: 'ready' });
    const resumed = view.render();
    if (change === 'same') assert.equal(resumed('Button', 'Save receipt').disabled, false);
    else assert.equal(resumed('Button', 'Save receipt'), undefined);
    assert.deepEqual(view.calls, []);
  }
});

test('Android Back cannot lose a pending selection during resume, and cancel retires only that picker result', async () => {
  const first = Promise.withResolvers();
  const second = Promise.withResolvers();
  let attempts = 0;
  const view = gallery({ platform: 'android', initiallyAdding: true,
    chooseFile: () => attempts++ === 0 ? first.promise : second.promise });
  view.connect();
  view.render()('Button', 'Choose a file').onPress();
  view.changeAppState('background');
  view.changeAppState('active');
  const resumed = view.render();
  assert.equal(resumed('LedgerActionDialog').dismissOnBackdrop, false);
  resumed('LedgerActionDialog').onClose();
  assert.equal(view.closed, 0);
  resumed('Button', 'Cancel selection').onPress();
  view.render()('Button', 'Choose a file').onPress();
  first.resolve(view.chosen);
  await first.promise;
  const choosingAgain = view.render();
  assert.ok(choosingAgain('Button', 'Cancel selection'));
  assert.equal(choosingAgain('Button', 'Save receipt'), undefined);
  second.resolve(view.chosen);
  await second.promise;
  assert.equal(view.render()('Button', 'Save receipt').disabled, false);
});

test('Close or Back asks before discarding a staged receipt, and explicit Cancel can still clear it', async () => {
  for (const platform of ['android', 'ios', 'web']) {
    const view = gallery({ platform, initiallyAdding: true });
    view.connect();
    await view.render()('Button', 'Choose a file').onPress();
    const staged = view.render();
    assert.equal(staged('LedgerActionDialog').dismissOnBackdrop, false);
    staged('LedgerActionDialog').onClose();
    const confirmation = view.render();
    assert.equal(confirmation('LedgerActionDialog').title, 'Discard selected receipt?');
    assert.equal(confirmation('Button', 'Save receipt'), undefined);
    assert.equal(view.closed, 0);
    confirmation('LedgerActionDialog').onClose();
    assert.equal(view.render()('Button', 'Save receipt').disabled, false);
    view.render()('Button', 'Cancel').onPress();
    view.render()('Button', 'Keep receipt').onPress();
    assert.ok(view.render()('Button', 'Save receipt'));
    view.render()('Button', 'Cancel').onPress();
    view.render()('Button', 'Discard selection').onPress();
    assert.equal(view.closed, 0);
    const galleryView = view.render();
    assert.equal(galleryView('LedgerActionDialog').dismissOnBackdrop, true);
    galleryView('Button', 'Add a receipt').onPress();
    assert.ok(view.render()('Button', 'Choose a file'));
    assert.equal(view.render()('Button', 'Save receipt'), undefined);
    await view.render()('Button', 'Choose a file').onPress();
    view.render()('LedgerActionDialog').onClose();
    view.render()('Button', 'Discard selection').onPress();
    assert.equal(view.closed, 1);
  }
});

test('a cancelled scan cannot replace a newer result, and Back protects the review', async () => {
  const first = Promise.withResolvers();
  let attempts = 0;
  const view = gallery({ platform: 'android', initiallyAdding: true,
    read: () => attempts++ === 0 ? first.promise : Promise.resolve(teaScan) });
  const target = { key: 'purchase-v1', currency: 'USD', postedCents: -800, onApply: () => {} };
  await view.render(target)('Button', 'Choose a photo').onPress();
  view.render(target)('Button', 'Read item prices on this device').onPress();
  const reading = view.render(target);
  reading('LedgerActionDialog').onClose();
  assert.equal(view.closed, 0);
  reading('Button', 'Cancel reading').onPress();
  view.render(target)('Button', 'Read item prices on this device').onPress();
  await Promise.resolve();
  first.resolve({ ...teaScan, text: 'Earlier result 8.00' });
  await first.promise;
  const review = view.render(target);
  assert.equal(review('ReceiptPasteReview').initialScannedText, teaScan.text);
  review('LedgerActionDialog').onClose();
  const confirmation = view.render(target);
  assert.equal(confirmation('LedgerActionDialog').title, 'Discard receipt review?');
  assert.equal(confirmation('ReceiptPasteReview'), undefined);
  confirmation('Button', 'Keep reviewing').onPress();
  assert.equal(view.render(target)('ReceiptPasteReview').initialScannedText, teaScan.text);
  view.render(target)('ReceiptPasteReview').onCancel();
  view.render(target)('Button', 'Discard review').onPress();
  assert.equal(view.render(target)('ReceiptPasteReview'), undefined);
  assert.ok(view.render(target)('Button', 'Save receipt'));
});

function scannedPriceReview(initialScannedText) {
  const screens = { review: [], picture: [], viewport: [] };
  let state;
  let index = 0;
  let windowHeight = 800;
  const applied = [];
  function useState(initial) {
    const values = state;
    const slot = index++;
    if (!(slot in values)) values[slot] = typeof initial === 'function' ? initial() : initial;
    return [values[slot], (next) => { values[slot] = typeof next === 'function' ? next(values[slot]) : next; }];
  }

  const ReceiptReviewPicture = loadComponent('ReceiptReviewPicture', {
    react: { useState },
    'react/jsx-runtime': jsxRuntime,
    'react-native': { Image: 'Image', ScrollView: 'ScrollView', View: 'View', useWindowDimensions: () => ({ height: windowHeight }) },
    './ui': { Button: 'Button', ErrorNotice: 'ErrorNotice' },
    './ReceiptDialogContent': { ReceiptEntryControl: 'ReceiptEntryControl' },
  });
  const ReceiptPasteReview = loadComponent('ReceiptPasteReview', {
    react: { useEffect: () => {}, useRef: () => ({ current: null }), useState },
    'react/jsx-runtime': jsxRuntime,
    'react-native': { Keyboard: { dismiss: () => {} }, Pressable: 'Pressable', Text: 'Text', View: 'View' },
    '@mintea/core': receiptCalculations,
    '@expo/vector-icons/Ionicons': { __esModule: true, default: 'Icon' },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    './ReceiptReviewPicture': { ReceiptReviewPicture },
    './ReceiptDialogContent': { ReceiptEntryControl: 'ReceiptEntryControl' },
    './transactionPresentation': { formatTransactionAmount: (cents) => String(cents) },
    './ui': { Button: 'Button', ErrorNotice: 'ErrorNotice', Field: 'Field' },
  });

  function render() {
    index = 0;
    state = screens.review;
    const elements = renderedElements(ReceiptPasteReview({
      currency: 'USD', postedCents: -900, initialScannedText,
      sourcePicture,
      existingCount: 0, existingSubtotal: 0n, incompleteDraft: false, onApply: (items) => applied.push(items),
      layout: (children, primaryAction, phase) => node('ReceiptDialogContent', { children, primaryAction, phase }),
    }));
    const picture = elements.find(({ type }) => type === ReceiptReviewPicture);
    index = 0;
    state = screens.picture;
    const pictureElements = renderedElements(picture.type(picture.props));
    const viewport = pictureElements.find(({ type }) => type.name === 'PictureViewport');
    if (viewport) {
      index = 0;
      state = screens.viewport;
      pictureElements.push(...renderedElements(viewport.type(viewport.props)));
    } else screens.viewport.length = 0;
    elements.push(...pictureElements);
    const get = (type, label) => elements.find((element) => element.type === type && (label === undefined ||
      [element.props.label, element.props.accessibilityLabel, element.props.children].includes(label)))?.props;
    get.entryControl = () => entryControl(elements);
    get.measurePicture = (width) => pictureElements.find(({ props }) => props.onLayout).props.onLayout({ nativeEvent: { layout: { width } } });
    return get;
  }

  return { render, applied, setWindowHeight: (height) => { windowHeight = height; } };
}

test('adding scanned prices waits until every included result has been revealed', () => {
  const text = Array.from({ length: 10 }, (_, index) => `Product ${String.fromCharCode(65 + index)} 1.00`).join('\n');
  const { render, applied } = scannedPriceReview(text);
  let get = render();
  let add = get('ReceiptDialogContent').primaryAction.props;
  assert.equal(add.label, 'Add 10 items to draft');
  assert.equal(add.disabled, true);
  assert.equal(get('Pressable', 'Include line 9, Product I, 100'), undefined);
  add.onPress();
  assert.deepEqual(applied, []);

  get('Button', 'Show more prices').onPress();
  get = render();
  assert.ok(get('Pressable', 'Include line 9, Product I, 100'));
  get('Pressable', 'Include line 10, Product J, 100').onPress();
  add = render()('ReceiptDialogContent').primaryAction.props;
  assert.equal(add.label, 'Add 9 items to draft');
  assert.equal(add.disabled, false);
  add.onPress();
  assert.equal(applied[0].length, 9);
  assert.equal(applied[0].at(-1).name, 'Product I');

  const fresh = scannedPriceReview(text);
  fresh.render()('Button', 'Clear price selection').onPress();
  fresh.render()('Pressable', 'Include line 1, Product A, 100').onPress();
  const onlyOne = fresh.render()('ReceiptDialogContent').primaryAction.props;
  assert.equal(onlyOne.disabled, false);
  onlyOne.onPress();
  assert.deepEqual(fresh.applied, [[{ name: 'Product A', price: '1.00' }]]);
});

test('showing and zooming the source picture preserves edited prices and selections', () => {
  const { render, applied, setWindowHeight } = scannedPriceReview('Tea 4.00\nCookie 5.00\nTOTAL 9.00');
  let get = render();
  assert.ok(get('Text', 'Review scanned prices'));
  assert.equal(get.entryControl(), 'Show source picture');
  assert.equal(get('ReceiptDialogContent').primaryAction.props.label, 'Add 2 items to draft');
  get('Button', 'Edit scanned text').onPress();
  get = render();
  assert.equal(get('ReceiptDialogContent').phase, 'text');
  assert.equal(get.entryControl(), 'Show source picture');
  assert.equal(get('ReceiptDialogContent').primaryAction.props.label, 'Review receipt lines');
  get('ReceiptDialogContent').primaryAction.props.onPress();
  get = render();
  assert.equal(get('ReceiptDialogContent').phase, 'prices');
  assert.equal(get('Button', 'Show source picture').expanded, false);
  assert.equal(get('Image'), undefined);
  get('Pressable', 'Edit line 1').onPress();
  get = render();
  get('Field', 'Item name').onChangeText('Iced tea');
  get('Field', 'Price (USD)').onChangeText('4.75');
  get('Pressable', 'Include line 2, Cookie, 500').onPress();
  get('Button', 'Show source picture').onPress();
  get = render();
  assert.equal(get('Button', 'Hide source picture').expanded, true);
  assert.ok(get('Button', 'Zoom out').disabled);
  get.measurePicture(280);
  get = render();
  assert.equal(get('Image', 'Source receipt picture').source.uri, sourcePicture.uri);
  assert.deepEqual(get('Image').style, { width: 280, height: 560 });
  assert.equal(get('Image').fadeDuration, 0);
  get('Button', 'Zoom in').onPress();
  get = render();
  assert.deepEqual(get('Image').style, { width: 560, height: 1120 });
  setWindowHeight(400);
  get.measurePicture(390);
  get = render();
  assert.equal(get('ScrollView').style.height, 152);
  assert.deepEqual(get('Image').style, { width: 780, height: 1560 });
  get('Button', 'Fit width').onPress();
  get = render();
  assert.deepEqual(get('Image').style, { width: 390, height: 780 });
  get('Button', 'Hide source picture').onPress();
  get = render();
  assert.equal(get('Image'), undefined);
  assert.equal(get('Field', 'Item name').value, 'Iced tea');
  assert.equal(get('Field', 'Price (USD)').value, '4.75');
  assert.deepEqual(applied, []);
  assert.equal(get('ReceiptDialogContent').primaryAction.props.label, 'Add 1 item to draft');
  get('ReceiptDialogContent').primaryAction.props.onPress();
  assert.deepEqual(applied, [[{ name: 'Iced tea', price: '4.75' }]]);
});

test('backgrounding or changing scope discards pending reads and invalidates review actions', async () => {
  let finish;
  const view = gallery({ initiallyAdding: true, read: () => new Promise((resolve) => { finish = resolve; }) });
  const old = { key: 'purchase-v1', currency: 'USD', postedCents: -800, onApply: () => assert.fail('stale review applied') };
  const latest = { ...old, key: 'purchase-v2' };
  await view.render(old)('Button', 'Choose a photo').onPress();
  for (const invalidate of [() => {
    view.changeAppState('background');
    view.changeAppState('active');
  }, () => { view.render(latest); view.render(old); }, () => {
    view.changeAccess({ status: 'checking' });
    view.changeAccess({ status: 'ready' });
  }]) {
    view.render(old)('Button', 'Read item prices on this device').onPress();
    invalidate();
    finish(teaScan);
    await Promise.resolve();
    assert.equal(view.render(old)('ReceiptPasteReview'), undefined);
  }
  for (const invalidate of [() => {
    view.changeAppState('background');
    view.changeAppState('active');
  }, () => { view.changeAccess({ revision: 1 }); }, () => { view.render(latest); }]) {
    view.render(old)('Button', 'Read item prices on this device').onPress();
    finish(teaScan);
    await Promise.resolve();
    const review = view.render(old)('ReceiptPasteReview');
    assert.equal(review.sourcePicture, sourcePicture);
    invalidate();
    review.onApply([{ name: 'Tea', price: '8.00' }]);
    assert.equal(view.render(old)('ReceiptPasteReview'), undefined);
  }
  assert.deepEqual(view.calls, []);
});

test('receipt handoff can stage a photo offline and only uploads after an explicit connected tap', async () => {
  const reads = [];
  const target = { key: 'purchase-v1', currency: 'USD', postedCents: -800, onApply: () => {} };
  const view = gallery({ platform: 'android', initiallyAdding: true, read: async (image) => { reads.push(image); return teaScan; } });
  let get = view.render(target);
  assert.equal(get('LedgerActionDialog').title, 'Add a receipt');
  assert.equal(get('ErrorNotice').message, 'You can choose a receipt now. Reconnect to save it.');
  await get('Button', 'Choose a photo').onPress();
  get = view.render(target);
  assert.ok(get('Button', 'Read item prices on this device'));
  assert.equal(get('Button', 'Save receipt').disabled, true);
  get('Button', 'Save receipt').onPress();
  assert.deepEqual(view.calls, []);
  view.connect();
  get = view.render(target);
  assert.equal(get('Button', 'Save receipt').disabled, false);
  assert.ok(view.mutations.every(({ networkMode }) => networkMode === 'always'));
  get('Button', 'Save receipt').onPress();
  assert.deepEqual(view.calls[1], ['fixture', 'synthetic-request', view.chosen.file, 'image/jpeg']);
  assert.deepEqual(reads, []);
});

test('receipt dialog pins the primary action when space allows and keeps it after the Android body when squeezed', () => {
  const primaryAction = node('Button', { label: 'Add 12 items to draft' });
  const priceList = node('View', { testID: 'price-list' });
  for (const [platform, dismissMode] of [['ios', 'interactive'], ['android', 'on-drag'], ['web', 'none']]) {
    const android = platform === 'android';
    const heights = [];
    let index = 0;
    const ReceiptDialogContent = loadComponent('ReceiptDialogContent', {
      react: {
        useState(initial) {
          const slot = index++;
          heights[slot] ??= initial;
          return [heights[slot], (value) => { heights[slot] = value; }];
        },
      },
      'react/jsx-runtime': jsxRuntime,
      'react-native': { Platform: { OS: platform }, ScrollView: 'ScrollView', View: 'View' },
      '../lib/formKeyboard': { formKeyboardDismissMode },
      './LedgerActionDialog': {},
    });
    function render(action = primaryAction) {
      index = 0;
      const layout = ReceiptDialogContent({ children: priceList, primaryAction: action });
      const [scroll, footer] = layout.props.children;
      const [before, content, after] = scroll.props.children;
      const inlineAction = android ? after : before;
      assert.equal(android ? before : after, null);
      assert.equal(content.props.children, priceList);
      assert.equal(scroll.props.keyboardShouldPersistTaps, 'handled');
      assert.equal(scroll.props.keyboardDismissMode, dismissMode);
      assert.equal(Number(Boolean(footer)) + Number(Boolean(inlineAction)), Number(Boolean(action)));
      assert.equal(scroll.props.ref, undefined);
      return { layout, footer, inlineAction };
    }
    function measure(element, height) {
      element.props.onLayout({ nativeEvent: { layout: { height } } });
    }

    let { layout, inlineAction } = render();
    measure(layout, 240);
    measure(inlineAction, 64);
    let result = render();
    assert.equal(result.footer.props.children, primaryAction);
    measure(result.layout, 138); // Available height above the keyboard.
    result = render();
    assert.equal(result.inlineAction.props.children, primaryAction);
    measure(result.layout, 240);
    measure(result.inlineAction, 174); // The same action after large text reflows.
    result = render();
    assert.equal(result.inlineAction.props.children, primaryAction);
    measure(result.layout, 290);
    assert.equal(render().footer.props.children, primaryAction);
    assert.equal(render(null).footer, null);
  }
});

test('receipt entry registration uses the live native control and skips disabled, busy, or read-only controls', () => {
  let tag;
  let register = (next) => {
    tag = next;
    return () => { tag = undefined; };
  };
  const ReceiptEntryControl = loadComponent('ReceiptDialogContent', {
    react: { cloneElement: (element, props) => node(element.type, { ...element.props, ...props }), useCallback: (fn) => fn },
    'react/jsx-runtime': jsxRuntime,
    'react-native': { findNodeHandle: (control) => control.tag },
    '../lib/formKeyboard': { formKeyboardDismissMode },
    './LedgerActionDialog': { useDialogEntryFocus: () => register },
  }, 'ReceiptEntryControl');
  const control = node('Button', { label: 'Open' });
  const target = ReceiptEntryControl({ children: control });
  assert.equal(target.type, control.type);
  assert.notEqual(target, control);
  const detach = target.props.ref({ tag: 47 });
  assert.equal(tag, 47);
  detach();
  assert.equal(tag, undefined);
  for (const props of [{ disabled: true }, { loading: true }, { editable: false }]) {
    const unavailable = node('Button', props);
    assert.equal(ReceiptEntryControl({ children: unavailable }), unavailable);
  }
  assert.equal(ReceiptEntryControl({ children: control, first: false }), control);
  register = null;
  assert.equal(ReceiptEntryControl({ children: control }), control);
});

test('receipt gallery and staged file expose their primary actions apart from the scrollable content', async () => {
  const view = gallery();
  view.connect();
  let get = view.render();
  const addAction = get('ReceiptDialogContent').primaryAction.props;
  assert.equal(addAction.label, 'Add a receipt');
  addAction.onPress();
  await view.render()('Button', 'Take a photo').onPress();
  get = view.render();
  assert.equal(get('ReceiptDialogContent').primaryAction.props.label, 'Save receipt');
  assert.deepEqual(view.calls, []);
  get('LedgerActionDialog').onClose();
  assert.equal(view.render()('ReceiptDialogContent').primaryAction, undefined);
});

function receiptCalculator({ platform = 'web', ...initialProps } = {}) {
  const state = [];
  let index = 0;
  const saved = [];
  const ReceiptItemCalculator = loadComponent('ReceiptItemCalculator', {
    react: {
      useEffect() {},
      useRef(current) {
        const slot = index++;
        return state[slot] ??= { current };
      },
      useState(initial) {
        const slot = index++;
        if (!(slot in state)) state[slot] = typeof initial === 'function' ? initial() : initial;
        return [state[slot], (next) => { state[slot] = typeof next === 'function' ? next(state[slot]) : next; }];
      },
    },
    'react/jsx-runtime': jsxRuntime,
    'react-native': { Platform: { OS: platform }, Keyboard: { dismiss() {} }, Pressable: 'Pressable', Text: 'Text', View: 'View' },
    '@mintea/core': receiptCalculations,
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    './CategoryPicker': { CategoryPicker: 'CategoryPicker' },
    './LedgerActionDialog': { LedgerActionDialog: 'LedgerActionDialog' },
    './ReceiptDialogContent': { ReceiptDialogContent: 'ReceiptDialogContent', ReceiptEntryControl: 'ReceiptEntryControl' },
    './ReceiptPasteReview': { ReceiptPasteReview: 'ReceiptPasteReview' },
    './transactionPresentation': { formatTransactionAmount: (cents, currency, signed = true) => formatExactMoney(cents, currency, signed) },
    './ui': { Button: 'Button', Card: 'Card', DecorativeIcon: 'DecorativeIcon', ErrorNotice: 'ErrorNotice', Field: 'Field', IconBadge: 'IconBadge' },
  });
  function render(overrides = {}) {
    index = 0;
    return renderedElements(ReceiptItemCalculator({
      postedCents: -1200, currency: 'USD', revision: 'latest',
      categoryById: new Map([['food', { name: 'Food' }]]), categoryAllowed: () => true, initialCategoryId: 'food',
      initialItems: Array.from({ length: 12 }, (_, i) => ({ name: `Item ${i + 1}`, price: '1.00' })),
      shared: false, saving: false, stale: false, error: null,
      onSave: (parts) => saved.push(parts), ...initialProps, ...overrides,
    }));
  }
  return { render, saved };
}

test('both ends of the exact receipt draft can open allocation and the review exposes Save split separately', () => {
  const { render, saved } = receiptCalculator();
  const elements = render();
  const actions = elements.filter(({ props }) => props.label === 'Review allocation');
  const fields = elements.filter(({ type }) => type === 'Field');
  assert.equal(actions.length, 2);
  assert.ok(elements.indexOf(actions[0]) < elements.indexOf(fields[0]));
  assert.ok(elements.indexOf(actions[1]) > elements.indexOf(fields.at(-1)));
  for (const action of actions) {
    action.props.onPress();
    const review = render();
    const entry = review.find(({ type }) => type === 'ReceiptEntryControl').props.children;
    assert.equal(entry.props.children.props.children, 'Show item adjustments');
    assert.equal(review.some(({ props }) => props.accessibilityRole === 'checkbox'), false);
    const save = review.find(({ type }) => type === 'ReceiptDialogContent').props.primaryAction.props;
    assert.equal(save.label, 'Save split');
    assert.equal(save.disabled, false);
    assert.equal(render({ stale: true }).find(({ props }) => props.label === 'Save split').props.disabled, true);
    save.onPress();
    review.find(({ props }) => props.label === 'Back to items').props.onPress();
  }
  const parts = [{ categoryId: 'food', amountCents: -100 }, { categoryId: null, amountCents: -1100 }];
  assert.deepEqual(saved, [parts, parts]);

  render().find(({ props }) => props.accessibilityLabel === 'Clear category for item 1').props.onPress();
  const same = render();
  assert.equal(same.filter(({ props }) => props.label === 'Review allocation' && props.disabled).length, 2);
  assert.ok(same.some(({ props }) => typeof props.children === 'string' && props.children.includes('set it under Details')));
  assert.deepEqual(saved, [parts, parts]);
});

test('mixed receipt categories stay tied to their prices and a changed difference requires a fresh acknowledgement', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const household = { id: 'household', name: 'Household' };
    const { render, saved } = receiptCalculator({
      platform, postedCents: -3600, initialCategoryId: 'groceries',
      categoryById: new Map([['groceries', { name: 'Groceries' }], ['household', household]]),
      initialItems: [{ name: 'Apples', price: '9.00' }, { name: 'Detergent', price: '12.00' }],
    });
    const button = (elements, label) => elements.find(({ type, props }) => type === 'Button' && props.label === label).props;
    const checkbox = (elements) => elements.find(({ props }) => props.accessibilityLabel === 'Apply proportional adjustment').props;
    const picker = () => render().find(({ type }) => type === 'CategoryPicker').props;
    const draft = render();
    for (const amount of ['$21.00', '$36.00', '+$15.00']) {
      assert.ok(draft.some(({ type, props }) => type === 'Text' && props.children === amount), amount);
    }
    const difference = draft.find(({ props }) => props['aria-live'] === 'polite').props;
    assert.equal(difference.accessibilityLiveRegion, 'polite');
    assert.ok(difference.children.includes('Difference to allocate '));
    const detergent = draft.find(({ props }) => props.accessibilityLabel === 'Category for item 2, Detergent, $12.00, Uncategorized');
    assert.equal(picker().targetSummary, undefined);
    detergent.props.onPress();
    assert.deepEqual(picker().targetSummary, { name: 'Detergent', amount: '$12.00' });
    picker().onSelect(household);
    picker().onClose();
    assert.equal(picker().targetSummary, undefined);

    button(render(), 'Review allocation').onPress();
    let review = render();
    assert.equal(checkbox(review)['aria-checked'], false);
    assert.equal(button(review, 'Save split').disabled, true);
    button(review, 'Save split').onPress();
    assert.deepEqual(saved, []);
    checkbox(review).onPress();
    review = render();
    assert.equal(checkbox(review)['aria-checked'], true);
    assert.equal(button(review, 'Save split').disabled, false);
    button(review, 'Save split').onPress();
    assert.deepEqual(saved, [[{ categoryId: 'groceries', amountCents: -1543 }, { categoryId: 'household', amountCents: -2057 }]]);

    button(review, 'Back to items').onPress();
    render().find(({ props }) => props.accessibilityLabel === 'Price for item 2, Detergent in USD').props.onChangeText('30.00');
    assert.ok(render().some(({ props }) => props.children === '-$3.00'));
    button(render(), 'Review allocation').onPress();
    review = render();
    assert.equal(checkbox(review)['aria-checked'], false);
    assert.equal(button(review, 'Save split').disabled, true);
    checkbox(review).onPress();
    assert.equal(button(render({ postedCents: -3700 }), 'Save split').disabled, true);
  }
});
