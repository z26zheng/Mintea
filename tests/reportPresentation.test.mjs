import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { dismissalHarness } from './support/iosDismissal.mjs';
import { formatCompactDate } from '../packages/core/src/domain/dates.ts';
import { formatMoney, formatSignedChange } from '../packages/core/src/domain/money.ts';
import * as savingsRates from '../apps/mintea/components/reports/savingsRatePresentation.ts';
import * as reportImage from '../apps/mintea/components/reports/reportImage.ts';
import { focusReturnedControl } from '../apps/mintea/lib/modalRouteFocus.ts';

function cashFlowPresentation(initialScale = 1, { platform = 'web', dark = false, motion = false, onRevealEvidence } = {}) {
  const fileName = 'ReportCashFlow.tsx';
  const source = readFileSync(new URL(`../apps/mintea/components/reports/${fileName}`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { fileName, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } });
  const state = [];
  const actions = new Map();
  const endpoints = [];
  let index = 0;
  let fontScale = initialScale;
  const graphics = [];
  const markerStyles = [];
  const animations = [];
  const effects = [];
  let layout;
  const pass = ({ children }) => children;
  const empty = () => null;
  const NativePath = () => null;
  const NativeRect = () => null;
  function svgShapes(children) {
    return [children].flat(Infinity).filter(Boolean).flatMap((child) => [child, ...svgShapes(child.props?.children)]);
  }
  const modules = {
    react: {
      useEffect(run) { if (platform !== 'web') effects.push(run); },
      useId: () => 'flow-evidence',
      useRef(initial) { const slot = index++; return state[slot] ??= { current: initial }; },
      useState(initial) { const slot = index++; if (!(slot in state)) state[slot] = typeof initial === 'function' ? initial() : initial;
        return [state[slot], (next) => { state[slot] = typeof next === 'function' ? next(state[slot]) : next; }]; },
    },
    'react-native': {
      Platform: { OS: platform },
      Animated: {
        View: pass,
        Value: class { constructor(value) { this.value = value; } setValue(value) { this.value = value; } },
        timing: (_opacity, options) => ({ start: () => animations.push(options), stop() {} }),
      },
      Easing: { quad: 'quad', out: (value) => value },
      useWindowDimensions: () => ({ fontScale }),
      View: ({ children, onLayout, nativeID, pointerEvents, style, className, ref, 'aria-hidden': hidden }) => {
        if (onLayout) layout = onLayout;
        if (ref) ref.current = { nativeID };
        if (pointerEvents === 'none') endpoints.push(style);
        if (hidden && style?.borderColor) markerStyles.push(style);
        return createElement('div', { id: nativeID, style, className, 'aria-hidden': hidden }, children);
      },
      Text: ({ children, numberOfLines, 'aria-hidden': hidden }) =>
        createElement('span', { 'data-direct-label': numberOfLines, 'aria-hidden': hidden }, children),
      Pressable: (props) => {
        actions.set(props.accessibilityLabel, props.onPress);
        return createElement('button', {
          className: props.className, style: props.style,
          'aria-label': props.accessibilityLabel, 'aria-expanded': props['aria-expanded'], 'aria-controls': props['aria-controls'],
        }, props.children);
      },
    },
    'react-native-svg': {
      __esModule: true,
      default: ({ width, height, children }) => {
        const shapes = svgShapes(children);
        graphics.push({ width, height,
          ribbons: shapes.filter(({ type, props }) => (type === 'path' || type === NativePath) && props.d?.endsWith(' Z')),
          markerTargets: shapes.filter(({ type, props }) => (type === 'rect' || type === NativeRect) && props.fill === 'transparent'),
        });
        return null;
      },
      G: pass,
      Path: NativePath,
      Rect: NativeRect,
    },
    '@mintea/core': { formatMoney },
    '../../lib/theme': { useTheme: () => ({ colors: {}, isDark: dark }) },
    '../../lib/useMotionAllowed': { useMotionAllowed: (enabled) => enabled && motion },
    '../SpendingTransactions': { SpendingTransactions: ({ transactions, currency }) => `${transactions.map(({ id }) => id).join(", ")} in ${currency}` },
    '../ui': { Card: pass, DecorativeIcon: empty, Money: ({ cents, currency }) => formatMoney(cents, { currency }) },
  };
  const require = createRequire(import.meta.url);
  const exports = {};
  new Function('require', 'exports', outputText)((module) => modules[module] ?? require(module), exports);
  return {
    render(flow, webTextScale = 1) {
      index = 0;
      endpoints.length = 0;
      graphics.length = 0;
      markerStyles.length = 0;
      animations.length = 0;
      actions.clear();
      const markup = renderToStaticMarkup(createElement(exports.ReportCashFlow, { flow, currency: 'USD', onRevealEvidence, webTextScale }));
      effects.splice(0).forEach((run) => run());
      return markup;
    },
    measure: (width) => layout({ nativeEvent: { layout: { width } } }),
    fontScale: (next) => { fontScale = next; },
    graphic: () => graphics[0],
    graphics, markerStyles, animations, actions, endpoints,
  };
}

test('cash-flow rows disclose inline evidence and chart ribbons disclose evidence beside the diagram', () => {
  const { render, measure, actions, graphic } = cashFlowPresentation(1.6);
  const flow = { grossInCents: 0, grossOutCents: 3050, volumeCents: 3050, netCents: -3050,
    inflows: [{ id: 'deficit', kind: 'deficit', label: 'Cash flow deficit', amountCents: 3050, transactions: [] }],
    outflows: [{ id: 'expense', kind: 'expense', label: 'Groceries', amountCents: 3050, transactions: [{ id: 'grocery-receipt' }] }],
  };
  const closed = render(flow);
  assert.match(closed, /Gross inflow.*\$0\.00.*The shortfall band shows how much posted outflows exceeded inflows/);
  assert.match(closed, /Cash flow shortfall.*Outflows above posted inflows.*\$30\.50/);
  assert.match(closed, /No posted inflows/);
  assert.doesNotMatch(closed, /aria-label="Cash flow shortfall/);
  actions.get('Groceries, $30.50 out, 1 posted entry')();
  assert.match(render(flow), /Posted outflows.*aria-expanded="true" aria-controls="flow-evidence".*id="flow-evidence">grocery-receipt in USD/);

  measure(322);
  render(flow);
  const { ribbons, markerTargets } = graphic();
  assert.equal(ribbons[0].props.onClick, undefined);
  assert.equal(markerTargets.length, 1);
  markerTargets[0].props.onClick();
  const chartEvidence = render(flow);
  assert.match(chartEvidence, /id="flow-evidence".*Groceries.*Money out.*grocery-receipt in USD.*Posted inflows/);
  assert.equal(chartEvidence.match(/grocery-receipt/g).length, 1);
  actions.get('Groceries, $30.50 out, 1 posted entry')();
  assert.doesNotMatch(render(flow), /grocery-receipt/);
});

function selectableFlow() {
  const lane = (id, kind, label, amountCents, transactions) => ({ id, kind, label, amountCents, transactions });
  return {
    grossInCents: 10_000, grossOutCents: 8_900, volumeCents: 10_000, netCents: 1_100,
    inflows: [lane('pay', 'income', 'Pay', 10_000, [{ id: 'paycheck' }])],
    outflows: [lane('rent', 'expense', 'Rent', 8_900, [{ id: 'rent-receipt' }]),
      lane('surplus', 'surplus', 'Cash flow surplus', 1_100, [])],
  };
}

test('selected cash-flow bands and breakdown markers share one color and preserve the quantitative paths', () => {
  for (const dark of [false, true]) {
    for (const motion of [false, true]) {
      const chart = cashFlowPresentation(1, { dark, motion });
      const flow = selectableFlow();
      chart.render(flow);
      chart.measure(252);
      chart.render(flow);
      const original = chart.graphic().ribbons.map(({ props }) => props);
      assert.ok(original.every(({ fillOpacity }) => fillOpacity >= 0.72));
      assert.equal(chart.graphic().markerTargets.length, 2);
      chart.actions.get('Rent, $89.00 out, 1 posted entry')();
      const selected = chart.render(flow);
      const updated = chart.graphic().ribbons.map(({ props }) => props);
      assert.deepEqual(updated.map(({ d }) => d), original.map(({ d }) => d));
      assert.ok(updated[1].fillOpacity > original[1].fillOpacity);
      assert.ok(updated[0].fillOpacity < original[0].fillOpacity);
      assert.equal(updated[1].style.transition, motion ? 'fill-opacity 160ms ease-out' : undefined);
      assert.deepEqual(chart.markerStyles.filter(({ backgroundColor }) => backgroundColor === updated[1].fill),
        [{ borderColor: updated[1].fill, backgroundColor: updated[1].fill },
          { borderColor: updated[1].fill, backgroundColor: updated[1].fill }]);
      assert.match(selected, new RegExp('border-left-color:' + updated[1].fill));
      assert.match(selected, /aria-expanded="true".*rent-receipt in USD/);
      assert.match(selected, /Cash flow surplus.*\$11\.00/);
    }
  }
});

test('native cash flow fades a fixed-path highlight with one native driver and honors reduced motion', () => {
  for (const motion of [false, true]) {
    const chart = cashFlowPresentation(1, { platform: 'ios', motion });
    const flow = selectableFlow();
    chart.render(flow);
    chart.measure(252);
    chart.render(flow);
    const path = chart.graphic().ribbons[1].props.d;
    chart.actions.get('Rent, $89.00 out, 1 posted entry')();
    chart.render(flow);
    assert.equal(chart.graphic().ribbons[1].props.d, path);
    assert.equal(chart.graphics[1].ribbons[0].props.d, path);
    assert.deepEqual(chart.animations, motion ? [{ toValue: 1, duration: 160, easing: 'quad', useNativeDriver: true }] : []);
  }
});

test('a native chart tap reveals the evidence that belongs to the selected band', () => {
  for (const platform of ['ios', 'android']) {
    const revealed = [];
    const chart = cashFlowPresentation(1.5, { platform, onRevealEvidence: ({ nativeID }) => revealed.push(nativeID) });
    const flow = selectableFlow();
    const rent = 'Rent, $89.00 out, 1 posted entry';
    chart.render(flow);
    chart.measure(326);
    chart.render(flow);

    chart.actions.get(rent)();
    assert.match(chart.render(flow), /Posted outflows.*rent-receipt/);
    assert.deepEqual(revealed, []);

    chart.graphic().ribbons[0].props.onPress();
    const selected = chart.render(flow);
    assert.match(selected, /id="flow-evidence-heading".*Pay.*Money in.*paycheck in USD.*Cash flow surplus/);
    assert.doesNotMatch(selected, /rent-receipt/);
    assert.deepEqual(revealed, ['flow-evidence-heading']);

    chart.graphic().ribbons[0].props.onPress();
    assert.doesNotMatch(chart.render(flow), /paycheck/);
    assert.deepEqual(revealed, ['flow-evidence-heading']);
  }
});

test('phone-width cash flow matches every band to an exact, wrapping breakdown row', () => {
  const chart = cashFlowPresentation(1.6);
  const label = 'A merchant with a long descriptive name';
  function lanes(side, kind, amounts) {
    return amounts.map((amountCents, i) => ({
      id: `${side}-${i}`, kind, label: i === 0 ? `${label} ${side}` : `${side} item ${i}`,
      amountCents, transactions: [{ id: `${side}-txn-${i}` }],
    }));
  }
  const inflows = lanes('in', 'income', [9800, 100, 99, 1]);
  const outflows = [
    ...lanes('out', 'expense', [8900, 95, 4, 1]),
    { id: 'surplus', kind: 'surplus', label: 'Cash flow surplus', amountCents: 1000, transactions: [] },
  ];
  const flow = { grossInCents: 10_000, grossOutCents: 9_000, volumeCents: 10_000, netCents: 1000, inflows, outflows };
  chart.render(flow);
  for (const width of [252, 322]) {
    chart.measure(width);
    const phone = chart.render(flow);
    assert.equal(chart.graphic().width, width);
    assert.equal(chart.graphic().ribbons.length, 9);
    assert.equal(chart.endpoints.length, 9);
    assert.match(phone, /Select a posted band or its matching breakdown row/);
    assert.doesNotMatch(phone, /data-direct-label/);
    assert.doesNotMatch(phone, /class="gap-4 flex-row items-start"/);
    assert.match(phone, /aria-label="A merchant with a long descriptive name out, \$89\.00 out, 1 posted entry"/);
    assert.match(phone, /aria-label="out item 3, \$0\.01 out, 1 posted entry"/);
    assert.match(phone, /Cash flow surplus.*Money left after posted outflows.*\$10\.00.*Posted inflows/);
    assert.doesNotMatch(phone, /aria-label="Cash flow surplus/);
    const numbers = [...phone.matchAll(/aria-hidden="true"><span>(\d+)<\/span>/g)].map(([, number]) => Number(number));
    assert.deepEqual(numbers.slice(0, 9), [1, 2, 3, 4, 5, 6, 7, 8, 9]);
    assert.deepEqual(numbers.slice(9), [9, 1, 2, 3, 4, 5, 6, 7, 8]);
    for (const side of ['left', 'right']) {
      const markers = chart.endpoints.filter((position) => side in position);
      assert.ok(markers.every(({ top, height }, i) => i === 0 || markers[i - 1].top + height <= top));
      assert.ok(markers.every(({ top, height }) => top >= 0 && top + height <= chart.graphic().height));
    }
  }

  chart.measure(710);
  chart.fontScale(1);
  const wide = chart.render(flow);
  assert.match(wide, /data-direct-label="1">A merchant with a long descriptive name in/);
  assert.match(wide, /class="gap-4 flex-row items-start"/);
  assert.doesNotMatch(chart.render(flow, 2), /data-direct-label|class="gap-4 flex-row items-start"/,
    'browser text size changes the layout even if the device still reports a scale of one');
  chart.fontScale(1.6);
  assert.doesNotMatch(chart.render(flow), /data-direct-label|class="gap-4 flex-row items-start"/);
});

test('stacked cash-flow lists take their content height when a taller outflow list expands', () => {
  const chart = cashFlowPresentation();
  const lane = (label, kind, amountCents, ids = [label]) => ({
    id: label, label, kind, amountCents, transactions: ids.map((id) => ({ id })),
  });
  const flow = {
    grossInCents: 84_000, grossOutCents: 84_000, volumeCents: 84_000, netCents: 0,
    inflows: [lane('Salary', 'income', 82_500), lane('Expense credits', 'expense-credit', 1_500)],
    outflows: [
      lane('Rent', 'expense', 68_000, ['rent-a', 'rent-b', 'rent-c']), lane('Food', 'expense', 7_000),
      lane('Transport', 'expense', 2_500), lane('Electric', 'expense', 4_000),
      lane('Income reversals', 'income-reversal', 2_500),
    ],
  };
  const laneStyles = (markup) => [...markup.matchAll(/<div class="([^"]+)"><span>Posted (?:inflows|outflows)<\/span>/g)]
    .map(([, style]) => style);
  const rent = 'Rent, $680.00 out, 3 posted entries';
  chart.render(flow);
  for (const width of [252, 322]) {
    chart.measure(width);
    const collapsed = chart.render(flow);
    assert.deepEqual(laneStyles(collapsed), ['min-w-0', 'min-w-0']);
    assert.match(collapsed, /Gross inflow.*Gross outflow.*Gross inflow includes expense credits.*Gross outflow includes income reversals.*Electric.*Income reversals/);
    const totals = collapsed.match(/class="([^"]+)"><div class="[^"]+"><span>Gross inflow<\/span>/);
    assert.ok(totals);
    assert.equal(totals[1].split(' ').includes('flex-row'), width !== 252);
    assert.match(collapsed, /Gross inflow<\/span>\$840\.00.*Gross outflow<\/span>\$840\.00/);

    chart.actions.get(rent)();
    const expanded = chart.render(flow);
    assert.deepEqual(laneStyles(expanded), ['min-w-0', 'min-w-0']);
    assert.match(expanded, /id="flow-evidence">rent-a, rent-b, rent-c in USD<\/div>.*Electric.*Income reversals/);
    chart.actions.get(rent)();
  }

  chart.measure(710);
  assert.deepEqual(laneStyles(chart.render(flow)), ['min-w-0 flex-1', 'min-w-0 flex-1']);
  chart.fontScale(1.6);
  assert.deepEqual(laneStyles(chart.render(flow)), ['min-w-0', 'min-w-0']);
});

function reportComponent(file, exportName, provided = {}, options = {}) {
  const dismissal = dismissalHarness(options.platform ?? 'web');
  const require = createRequire(import.meta.url);
  const virtual = (type, props) => ({ type, props });
  const slots = [];
  const frames = [];
  const layout = [];
  const layoutSlots = new Set();
  let cursor = 0;
  const sameDeps = (previous, next) => previous && next && previous.length === next.length &&
    previous.every((dep, index) => Object.is(dep, next[index]));
  const react = {
    createContext: (value) => ({ value }),
    useContext: ({ value }) => value,
    useCallback: (callback) => callback,
    useSyncExternalStore: (_subscribe, read) => read(),
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], (next) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }];
    },
    useMemo(read, deps) {
      const index = cursor++;
      if (!sameDeps(slots[index]?.deps, deps)) slots[index] = { deps, value: read() };
      return slots[index].value;
    },
    useEffect() {},
    useLayoutEffect(run, deps) {
      if (!options.runLayoutEffects) return;
      const index = cursor++;
      layoutSlots.add(index);
      const previous = slots[index];
      if (!sameDeps(previous?.deps, deps)) layout.push(() => {
        previous?.cleanup?.();
        slots[index] = { deps, cleanup: run() };
      });
    },
    useRef(initial) {
      const index = cursor++;
      return slots[index] ??= { current: initial };
    },
    useId: () => `chart-test-${cursor++}`,
  };
  const controls = { ReportChoice: 'ReportChoice', reportRangeLabel: ({ start, end }) => start === end ? start : `${start} to ${end}` };
  const base = {
    react,
    '../../lib/useIosDismissalRecovery': dismissal.hook,
    '../../lib/theme': { useTheme: () => ({ colors: { textMuted: 'muted' } }) },
    'react/jsx-runtime': { jsx: virtual, jsxs: virtual, Fragment: 'Fragment' },
    'react-native': {
      Platform: { OS: options.platform ?? 'web' }, useWindowDimensions: () => ({ fontScale: options.fontScale ?? 1 }),
      View: 'View', Text: 'Text', Pressable: 'Pressable',
      AccessibilityInfo: { sendAccessibilityEvent: ({ role }) => options.focusEvents?.push(role) },
      Keyboard: { dismiss() {} },
      Animated: options.animated,
      Easing: { cubic: 'cubic', out: (value) => value },
    },
    '../ui': Object.fromEntries(['Button', 'Card', 'DecorativeIcon', 'Divider', 'IconButton', 'Money', 'SegmentedControl'].map((name) => [name, name])),
    '../SpendingTransactions': { SpendingTransactions: 'SpendingTransactions' },
    './ReportControls': controls,
  };
  function load(relative, imports) {
    const filename = new URL(relative, import.meta.url);
    const { outputText } = ts.transpileModule(readFileSync(filename, 'utf8'), {
      fileName: filename.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
    });
    const exports = {};
    new Function('require', 'exports', 'requestAnimationFrame', 'document', outputText)(
      (specifier) => imports[specifier] ?? require(specifier), exports, (callback) => frames.push(callback), options.document ?? globalThis.document,
    );
    return exports;
  }
  const spending = load('../apps/mintea/components/reports/spendingDisplay.ts', { '@mintea/core': { formatMoney } });
  const metrics = load('../apps/mintea/components/reports/reportMetrics.ts', {});
  const savingsRateDetails = file.endsWith('/ReportSummary.tsx') ? load('../apps/mintea/components/reports/SavingsRateDetails.tsx', {
    ...base, './savingsRatePresentation': savingsRates, '@mintea/core': { formatMoney, formatFullDate: String },
  }) : {};
  const entry = load(file, { ...base, './spendingDisplay': spending, './reportMetrics': metrics, './SavingsRateDetails': savingsRateDetails,
    './savingsRatePresentation': savingsRates, './reports/savingsRatePresentation': savingsRates, ...provided })[exportName];
  function render(props) {
    cursor = 0;
    const nodes = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      nodes.push(node);
      if (options.focusEvents && node.props.ref && 'current' in node.props.ref) {
        const role = node.props.accessibilityRole;
        node.props.ref.current = { role, focus: () => options.focusEvents.push(role) };
      }
      if (node.type === 'ReportList') node.props.items.forEach((item) => visit(node.props.children(item)));
      else if (options.expand?.includes(node.type?.name)) visit(node.type(node.props));
      else visit(node.props.children);
    }
    visit(entry(props));
    layout.splice(0).forEach((run) => run());
    frames.splice(0).forEach((callback) => callback());
    return {
      headings: nodes.filter(({ props }) => props.accessibilityRole === 'header').map(({ props }) => (
        [props['aria-level'], [props.children].flat(Infinity).join('')]
      )),
      find(type, label, accepts = () => true) {
        return nodes.find((node) => (node.type === type || node.type?.name === type) && accepts(node.props) && (label === undefined ||
          (String(node.props.label ?? node.props.accessibilityLabel ?? '').includes(label) ||
            node.props.options?.some((option) => option.label === label))))?.props;
      },
      text: nodes.flatMap(({ props }) => [props.label, ...[props.children].flat(Infinity)].filter((part) => typeof part === 'string')).join(' ').replace(/\s+/g, ' ').trim(),
    };
  }
  return {
    render,
    dismissal,
    suspendLayout() {
      dismissal.suspend();
      for (const index of layoutSlots) {
        slots[index]?.cleanup?.();
        delete slots[index];
      }
    },
  };
}

for (const platform of ['web', 'ios', 'android']) {
  test(`${platform} report preview hides totals and cancels handoff across account checks`, async () => {
    const data = { rows: [] };
    const source = { status: 'success', fetchStatus: 'idle', isInvalidated: false, data };
    const saves = [];
    const { render, suspendLayout } = reportComponent('../apps/mintea/components/reports/ReportImageAction.tsx', 'ReportImageAction', {
      '@mintea/core': { formatMoney },
      '@tanstack/react-query': {
        useQueryClient: () => ({ getQueryState: () => source }),
        onlineManager: { isOnline: () => true },
      },
      'react-native-svg': { SvgXml: 'SvgXml' },
      '../../lib/auth': { useAuth: () => ({ isCurrentSession: () => true }) },
      '../../lib/saveReportImage': {
        saveReportImage: (xml, _preview, canSend) => new Promise((resolve) => saves.push({ xml, canSend, resolve })),
      },
      '../LedgerActionDialog': { LedgerActionDialog: 'Dialog' },
      '../PickerModal': { usePickerReturnFocus: () => () => {} },
      '../Switch': { Switch: 'Switch' },
      './reportFocus': { focusReportControl() {} },
      './reportImage': reportImage,
    }, { platform, runLayoutEffects: true });
    const props = {
      range: { start: '2026-11-01', end: '2026-11-30' }, currency: 'USD',
      summary: { incomeCents: 90000, spendingCents: 25000, netCents: 65000, countedTransactions: 2 },
      sources: [{ queryKey: ['accounts'], data }], hasIncome: true, hasSpending: true,
    };
    const view = () => render(props);
    const preview = (tree) => tree.find('SvgXml');
    const save = (tree) => tree.find('Button', platform === 'web' ? 'Download PNG' : 'Share PNG');
    view().find('Button', 'Share image').onPress();
    const masked = view();
    assert.equal(masked.find('Dialog').concealBackground, true);
    assert.match(preview(masked).xml, /Amounts hidden/);
    assert.equal(preview(masked).override['aria-hidden'], true);
    assert.ok(masked.find('View', 'Amounts hidden'));
    masked.find('Switch').onValueChange(true);
    const visible = view();
    assert.match(preview(visible).xml, /\$650\.00/);
    assert.ok(visible.find('View', 'Net cash flow $650.00'));
    preview(visible).override.ref.current = {};
    save(visible).onPress();
    assert.equal(saves[0].xml, preview(visible).xml);
    assert.equal(saves[0].canSend(), true);
    assert.equal(view().find('Switch')['aria-disabled'], true);
    source.fetchStatus = 'fetching';
    const paused = view();
    assert.equal(paused.find('Dialog').visible, true);
    assert.equal(preview(paused), undefined);
    assert.equal(paused.find('View', 'Net cash flow'), undefined);
    assert.equal(paused.find('Switch').value, false);
    assert.equal(paused.find('Switch')['aria-disabled'], true);
    assert.equal(paused.find('Switch').disabled, platform !== 'web');
    assert.equal(save(paused).disabled, true);
    paused.find('Switch').onValueChange(true);
    save(paused).onPress();
    assert.equal(saves.length, 1);
    assert.equal(saves[0].canSend(), false);
    source.fetchStatus = 'idle';
    const verified = view();
    assert.match(preview(verified).xml, /Amounts hidden/);
    assert.equal(verified.find('Switch').value, false);
    assert.equal(save(verified).disabled, false);
    assert.equal(saves[0].canSend(), false, 'a delayed export cannot re-enable itself');
    saves[0].resolve();
    await Promise.resolve();
    verified.find('Switch').onValueChange(true);
    save(view()).onPress();
    assert.match(saves[1].xml, /\$650\.00/);
    suspendLayout();
    const restored = view();
    assert.equal(saves[1].canSend(), false, 'detaching the screen cancels an unfinished handoff');
    assert.match(preview(restored).xml, /Amounts hidden/);
    assert.equal(save(restored).loading, false);
    save(restored).onPress();
    assert.equal(saves[2].canSend(), true);
    saves[1].resolve();
    await Promise.resolve();
    assert.equal(save(view()).loading, true, 'the first handoff cannot clear a newer save');
    source.isInvalidated = true;
    assert.equal(view().find('Dialog').visible, false);
    assert.equal(saves[2].canSend(), false);
    saves[2].resolve();
    await Promise.resolve();
    source.isInvalidated = false;
    assert.equal(view().find('Dialog').visible, false, 'a new review must be opened explicitly');
  });
}

test('an interrupted iOS report choice can be repeated without applying the interrupted selection', () => {
  const selected = [];
  const choice = reportComponent('../apps/mintea/components/reports/ReportControls.tsx', 'ReportChoice', {
    '@expo/vector-icons/Ionicons': { default: 'Ionicons' },
    '@mintea/core': {}, 'react-native-safe-area-context': {}, '../SceneModal': {}, '../DateInput': {},
    '../../lib/formKeyboard': {},
    '../../lib/breakpoints': { useBreakpoint: () => ({ width: 390 }) },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../DesktopFilterDropdown': {}, '../FilterSheet': { ChoiceSheet: 'ChoiceSheet' },
  }, { platform: 'ios', runLayoutEffects: true });
  const options = [
    { value: 'thisMonth', label: 'This month' },
    { value: 'lastMonth', label: 'Last month' },
    { value: 'custom', label: 'Custom dates' },
  ];
  const props = { title: 'Report period', value: 'thisMonth', options, icon: 'calendar-outline',
    onChange: (value) => selected.push(value) };
  const control = choice.render(props).find('Pressable');
  assert.match(control.className, /ios:min-h-\[44px\] android:min-h-\[48px\]/);
  control.onPress();
  let panel = choice.render(props).find('ChoiceSheet');
  panel.onChange('custom');
  panel.onClose();
  const interrupted = choice.render(props).find('ChoiceSheet');
  assert.equal(interrupted.visible, false);
  choice.suspendLayout();
  interrupted.onDismiss();
  panel = choice.render(props).find('ChoiceSheet');
  assert.equal(panel.visible, true);
  assert.equal(panel.value, 'thisMonth');
  assert.deepEqual(selected, []);
  panel.onChange('custom');
  panel.onClose();
  const stalled = choice.render(props).find('ChoiceSheet');
  choice.dismissal.expire();
  panel = choice.render(props).find('ChoiceSheet');
  assert.equal(panel.visible, true);
  assert.equal(panel.value, 'thisMonth');
  panel.onChange('lastMonth');
  panel.onClose();
  stalled.onDismiss();
  interrupted.onDismiss();
  assert.deepEqual(selected, []);
  choice.render(props).find('ChoiceSheet').onDismiss();
  assert.deepEqual(selected, ['lastMonth']);
});

test('an interrupted iOS Ask evidence handoff keeps the question without opening stale evidence', () => {
  const routes = [];
  const ask = reportComponent('../apps/mintea/components/reports/AskMintea.tsx', 'AskMintea', {
    '@expo/vector-icons/Ionicons': { default: 'Ionicons' }, '@mintea/core': {},
    '@tanstack/react-query': { useQueryClient: () => ({ getQueryData: () => data, getQueryState: () => ({}) }) },
    '../../lib/routeModal': { useRouteModal: () => (route) => routes.push(route) },
    '../../lib/breakpoints': { useBreakpoint: () => ({ width: 390 }) },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    './askMinteaEngine': { askSourceState: () => 'current' },
  }, { platform: 'ios', runLayoutEffects: true, expand: ['AskEntry'] });
  const data = {};
  const props = { accessSources: [], current: { queryKey: ['current'], data } };
  ask.render(props).find('Pressable', 'Ask Mintea').onPress();
  ask.render(props).find('AskPanel').setQuestion('Where did I spend more?');
  ask.render(props).find('AskPanel').openEvidence('old-transaction');
  const interrupted = ask.render(props).find('AskPanel');
  assert.equal(interrupted.visible, false);

  ask.suspendLayout();
  interrupted.onDismiss();
  const panel = ask.render(props).find('AskPanel');
  assert.equal(panel.visible, true);
  assert.equal(panel.question, 'Where did I spend more?');
  panel.openEvidence('missing-dismissal');
  const stalled = ask.render(props).find('AskPanel');
  ask.dismissal.expire();
  const recovered = ask.render(props).find('AskPanel');
  assert.equal(recovered.visible, true);
  assert.equal(recovered.question, 'Where did I spend more?');
  recovered.openEvidence('new-transaction');
  stalled.onDismiss();
  interrupted.onDismiss();
  assert.deepEqual(routes, []);
  ask.render(props).find('AskPanel').onDismiss();
  assert.deepEqual(routes, [{ pathname: '/transaction/[id]', params: { id: 'new-transaction' } }]);
});

test('Ask discovers purchase comparisons and opens scoped evidence for both periods', async () => {
  const core = await import('../packages/core/src/domain/reports.ts');
  const askUrl = new URL('../apps/mintea/components/reports/askMinteaEngine.ts', import.meta.url).href;
  const hook = registerHooks({ resolve(specifier, context, nextResolve) {
    return nextResolve(context.parentURL === askUrl && specifier === './askMinteaDates' ? './askMinteaDates.ts' : specifier, context);
  } });
  let engine;
  try { engine = await import(askUrl); } finally { hook.deregister(); }

  const currentRange = { start: '2026-12-01', end: '2026-12-15' };
  const previousRange = { start: '2026-11-01', end: '2026-11-15' };
  const merchant = { id: 'market', name: 'Corner Market' };
  const entry = (id, date, overrides = {}) => ({ id, date, merchant, merchant_id: merchant.id,
    household_id: 'home', account_id: 'visible', amount_cents: -1200, currency: 'USD', ...overrides });
  const period = (range, key, transactions) => ({ range, queryKey: [key], data: { categories: [], groups: [], transactions } });
  const current = period(currentRange, 'current', [
    entry('recent-a', '2026-12-14'), entry('recent-b', '2026-12-13'),
    entry('hidden', '2026-12-13', { is_hidden: true }), entry('other-account', '2026-12-15', { account_id: 'private' }),
  ]);
  const previous = period(previousRange, 'previous', [entry('earlier-a', '2026-11-07')]);
  const snapshots = new Map([['current', current.data], ['previous', previous.data]]);
  const routes = [];
  const controls = new Map();
  const { render } = reportComponent('../apps/mintea/components/reports/AskMintea.tsx', 'AskMintea', {
    '@expo/vector-icons/Ionicons': { __esModule: true, default: 'Ionicons' },
    '@mintea/core': { ...core, formatMoney, formatSignedChange },
    '@tanstack/react-query': { useQueryClient: () => ({
      getQueryState: () => ({ status: 'success', fetchStatus: 'idle', isInvalidated: false }),
      getQueryData: ([key]) => snapshots.get(key),
    }) },
    '../../lib/routeModal': { useRouteModal: () => (route, opener, fallback, deferredFallback) => routes.push({ route, opener, fallback, deferredFallback }) },
    '../../lib/breakpoints': { useBreakpoint: () => ({ width: 390 }) },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    './askMinteaEngine': engine,
    './ReportControls': { ReportDialog: 'ReportDialog', reportRangeLabel: ({ start, end }) => `${start} to ${end}` },
    '../ui': { Field: 'Field', Button: 'Button', IconButton: 'IconButton' },
    '../SpendingTransactions': { SpendingTransactions: function Evidence({ transactions }) {
      return { type: 'Text', props: { children: transactions.map(({ id }) => id).join(', ') } };
    } },
  }, { document: { getElementById: (id) => controls.get(id) },
    expand: ['AskEntry', 'AskPanel', 'Answer', 'PurchasePatterns', 'ComparisonEvidence', 'Evidence'] });
  const props = { accessSources: [], period: 'thisMonth', today: currentRange.end, currency: 'USD', availableCurrencies: ['USD'],
    householdId: 'home', filters: core.EMPTY_REPORT_FILTERS, visibleIds: new Set(['visible']), filterCount: 0, current, previous };

  const askAction = render(props).find('Pressable', 'Ask Mintea');
  askAction.onPress();
  const prompt = render(props).find('Field', 'Your question');
  assert.equal(prompt.placeholder, 'Money in?');
  prompt.onChangeText(prompt.placeholder);
  render(props).find('Field', 'Your question').accessory.props.onPress();
  assert.ok(render(props).headings.some(([, title]) => title === 'Money in'));
  prompt.onChangeText('');
  assert.doesNotMatch(render(props).find('Pressable', 'What changed my spending?').accessibilityLabel, /\?\./);
  render(props).find('Pressable', 'More purchases by merchant').onPress();
  const answer = render(props);
  assert.match(answer.text, /Merchants with more purchases.*Corner Market.*1 more.*First 2 · Earlier 1/);
  assert.doesNotMatch(answer.text, /recent-a|earlier-a/);
  answer.find('Pressable', 'Corner Market').onPress();
  const expanded = render(props);
  assert.equal(expanded.find('Pressable', 'Corner Market')['aria-expanded'], true);
  assert.match(expanded.text, /First period · 2026-12-01 to 2026-12-15 recent-a, recent-b Earlier period · 2026-11-01 to 2026-11-15 earlier-a/);
  assert.doesNotMatch(expanded.text, /hidden|other-account/);
  const opener = {};
  const earlier = expanded.find('Evidence', undefined, ({ transactions }) => transactions.some(({ id }) => id === 'earlier-a'));
  earlier.openTransaction('earlier-a', undefined, opener);
  assert.deepEqual(routes[0].route, { pathname: '/transaction/[id]', params: { id: 'earlier-a' } });
  assert.equal(routes[0].opener, opener);
  const reports = {};
  controls.set('mintea-content', reports);
  assert.equal(routes[0].fallback(), undefined);
  assert.ok(routes[0].deferredFallback.delayMs > 500);
  assert.equal(routes[0].deferredFallback.fallback(), reports);
  const mountedAsk = {};
  controls.set(askAction.nativeID, mountedAsk);
  assert.equal(routes[0].fallback(), mountedAsk);

  prompt.onChangeText('How many no-spend days did I have?');
  render(props).find('Field', 'Your question').accessory.props.onPress();
  const count = render(props);
  assert.match(count.text, /Days with no recorded purchases.*12.*Days with purchases.*2.*Completed days.*14/);
  count.find('Pressable', 'Longest stretch without purchases').onPress();
  const streak = render(props);
  assert.match(streak.text, /Longest stretch without recorded purchases.*12\s+days.*2026-12-01 to 2026-12-12.*Days with purchases/);
  assert.doesNotMatch(streak.text, /First of|hidden|other-account/);
});

test('Reports explains the spending change inline and verifies both periods before opening evidence', async () => {
  const core = await import('../packages/core/src/domain/reports.ts');
  const askUrl = new URL('../apps/mintea/components/reports/askMinteaEngine.ts', import.meta.url).href;
  const hook = registerHooks({ resolve(specifier, context, nextResolve) {
    return nextResolve(context.parentURL === askUrl && specifier === './askMinteaDates' ? './askMinteaDates.ts' : specifier, context);
  } });
  let engine;
  try { engine = await import(askUrl); } finally { hook.deregister(); }

  const groceries = { id: 'food', name: 'Groceries' };
  const entry = (id, date, amount, extra = {}) => ({ id, date, description: id, amount_cents: amount,
    category_id: groceries.id, category: groceries, account_id: 'visible', household_id: 'home', currency: 'USD', tags: [], ...extra });
  const period = (month, transactions) => ({ range: { start: `2026-${month}-01`, end: `2026-${month}-20` },
    queryKey: [month], data: { categories: [], groups: [], transactions } });
  const current = period('12', [entry('purchase', '2026-12-19', -6800), entry('refund', '2026-12-20', 600),
    entry('other-currency', '2026-12-20', -7000, { currency: 'CAD' }),
    entry('private-account', '2026-12-20', -9000, { account_id: 'private' }),
    entry('other-household', '2026-12-20', -7000, { household_id: 'another-home' }),
    entry('pending', '2026-12-20', -7000, { is_pending: true })]);
  const previous = period('11', [entry('earlier-purchase', '2026-11-15', -4000)]);
  const snapshots = new Map([['12', current.data], ['11', previous.data]]);
  const props = { entry: 'spending-change', accessSources: [], period: 'thisMonth', today: current.range.end,
    currency: 'USD', availableCurrencies: ['USD', 'CAD'], householdId: 'home', filters: core.EMPTY_REPORT_FILTERS,
    visibleIds: new Set(['visible']), filterCount: 0, current, previous };

  for (const platform of ['web', 'ios', 'android']) {
    const routes = [];
    const controls = new Map();
    const document = { body: {}, visibilityState: 'visible', getElementById: (id) => controls.get(id) ?? null, querySelectorAll: () => [] };
    class Control {
      isConnected = true;
      ownerDocument = document;
      closest() { return null; }
      getClientRects() { return [{}]; }
      focus() { document.activeElement = this; }
      scrollIntoView() {}
    }
    document.defaultView = { HTMLElement: Control, getComputedStyle: () => ({ visibility: 'visible' }) };
    const { render } = reportComponent('../apps/mintea/components/reports/AskMintea.tsx', 'AskMintea', {
      '@expo/vector-icons/Ionicons': { __esModule: true, default: 'Ionicons' },
      '@mintea/core': { ...core, formatMoney, formatSignedChange },
      '@tanstack/react-query': { useQueryClient: () => ({
        getQueryState: () => ({ status: 'success', fetchStatus: 'idle', isInvalidated: false }),
        getQueryData: ([key]) => snapshots.get(key),
      }) },
      '../../lib/routeModal': { useRouteModal: () => (route, opener, fallback, deferredFallback) => routes.push({ route, opener, fallback, deferredFallback }) },
      '../../lib/breakpoints': { useBreakpoint: () => ({ width: 360 }) },
      '../../lib/theme': { useTheme: () => ({ colors: {} }) },
      './askMinteaEngine': engine,
    }, { platform, document, fontScale: 1.7, expand: ['SpendingChangeExplanation', 'Answer', 'SpendingDriverSection', 'ComparisonEvidence'] });
    const spendingList = reportComponent('../apps/mintea/components/SpendingTransactions.tsx', 'SpendingTransactions', {
      '@expo/vector-icons/Ionicons': { __esModule: true, default: 'Ionicons' },
      '@mintea/core': { formatMoney, formatFullDate: String, formatShortDate: String },
      '../lib/accountDisambiguation': {}, '../lib/theme': { useTheme: () => ({ colors: {} }) },
      '../lib/routeModal': { useRouteModal: () => () => assert.fail('Ask must guard evidence navigation') },
      './ui': { Money: 'Money' },
    }, { platform });
    snapshots.set('11', previous.data);
    const explanation = () => render(props).find('Pressable', 'Explain spending change');
    assert.equal(explanation()?.['aria-expanded'], false, platform);
    explanation().onPress();
    const opened = render(props);
    assert.equal(explanation()['aria-expanded'], true);
    assert.match(opened.text, /Net spending change by category.*2026-12-01 to 2026-12-20.*2026-11-01 to 2026-11-20.*\+\$22\.00/);
    const driver = opened.find('Pressable', 'Groceries');
    assert.match(driver.accessibilityLabel, /\+\$22\.00 net change/);
    driver.onPress();
    const evidence = render(props).find('SpendingTransactions');
    const earlier = render(props).find('SpendingTransactions', undefined, ({ transactions }) => transactions.some(({ id }) => id === 'earlier-purchase'));
    assert.deepEqual(new Set(evidence.transactions.map(({ id }) => id)), new Set(['purchase', 'refund']));
    assert.equal(earlier.currency, 'USD');
    const action = spendingList.render(earlier).find('Pressable', 'View earlier-purchase');
    const evidenceRow = new Control();
    action.onPress({ currentTarget: evidenceRow });
    assert.equal(routes.length, 1);
    const { route, opener, fallback, deferredFallback } = routes[0];
    assert.deepEqual(route, { pathname: '/transaction/[id]', params: { id: 'earlier-purchase' } });
    assert.equal(opener, evidenceRow);

    if (platform === 'web') {
      document.activeElement = document.body;
      assert.equal(focusReturnedControl({ opener, fallback }, document), 'focused');
      assert.equal(document.activeElement, evidenceRow);

      const triggerId = explanation().nativeID;
      assert.ok(triggerId);
      evidenceRow.isConnected = false;
      assert.equal(render({ ...props, previous: null }).find('Pressable', 'Explain spending change'), undefined);
      const reports = new Control();
      controls.set('mintea-content', reports);
      document.activeElement = document.body;
      assert.equal(focusReturnedControl({ opener, fallback }, document), 'wait');
      assert.equal(document.activeElement, document.body);
      assert.ok(deferredFallback.delayMs > 500);
      assert.equal(deferredFallback.fallback(), reports);

      assert.equal(explanation().nativeID, triggerId);
      const remountedTrigger = new Control();
      controls.set(triggerId, remountedTrigger);
      document.activeElement = document.body;
      assert.equal(focusReturnedControl({ opener, fallback }, document), 'focused');
      assert.equal(document.activeElement, remountedTrigger);
    }

    snapshots.set('11', { ...previous.data });
    action.onPress({ currentTarget: evidenceRow });
    assert.equal(routes.length, 1);
    assert.doesNotMatch(render(props).text, /Net spending change by category|Groceries/);
    assert.equal(render({ ...props, previous: null }).find('Pressable', 'Explain spending change'), undefined);

    const quietPeriod = period('12', []);
    snapshots.set('12', quietPeriod.data);
    snapshots.set('11', previous.data);
    const quiet = () => render({ ...props, current: quietPeriod });
    quiet().find('Pressable', 'Explain spending change').onPress();
    assert.match(quiet().text, /Net spending change by category.*-\$40\.00.*Decreases.*Groceries/);
    snapshots.set('12', current.data);
  }
});

test('calendar cross-month navigation moves focus while retaining evidence until the focused date is activated', async () => {
  const coreUrl = new URL('../packages/core/src/domain/dates.ts', import.meta.url).href;
  const hook = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (specifier === '@mintea/core') return nextResolve(coreUrl, context);
      if (specifier === '../dateChooser') return nextResolve('../dateChooser.ts', context);
      return nextResolve(specifier, context);
    },
  });
  let dateChooser, billCalendar, calendarDates;
  try {
    dateChooser = await import('../apps/mintea/components/dateChooser.ts');
    billCalendar = await import('../apps/mintea/components/billCalendarView.ts');
    calendarDates = await import('../apps/mintea/components/reports/spendingCalendarDates.ts');
  } finally {
    hook.deregister();
  }
  const { summarizeReportSpending } = await import('../packages/core/src/domain/reports.ts');
  const { render } = reportComponent('../apps/mintea/components/reports/SpendingCalendar.tsx', 'SpendingCalendar', {
    '@mintea/core': { formatFullDate: (date) => date, formatMonthLabel: (date) => date.slice(0, 7), summarizeReportSpending },
    '../billCalendarView': billCalendar,
    '../dateChooser': dateChooser,
    './spendingCalendarDates': calendarDates,
  }, { fontScale: 1.6 });
  const november = '2026-11-30';
  const december = '2026-12-01';
  const props = {
    days: new Map([[november, { netCents: 500, transactions: [{ id: 'purchase', amount_cents: -500 }] }]]),
    range: { start: november, end: '2026-12-04' }, currency: 'USD', today: december,
  };
  const date = (day) => render(props).find('Pressable', day);
  render(props).find('View').onLayout({ nativeEvent: { layout: { width: 460 } } });
  assert.equal(render(props).find('SegmentedControl', 'Week').compact, false);
  const enlarged = render({ ...props, webTextScale: 2 });
  assert.equal(enlarged.find('SegmentedControl', 'Week').compact, true);
  assert.ok(enlarged.find('IconButton', 'Next spending day'));
  assert.deepEqual(enlarged.find('SpendingTransactions').transactions, props.days.get(november).transactions);
  const grid = enlarged.find('View', 'Spending calendar');
  const dayText = () => render({ ...props, webTextScale: 2 }).find('Text', undefined, ({ children }) => children === 30);
  grid.onLayout({ nativeEvent: { layout: { width: 270 } } });
  assert.ok(dayText().style.fontSize >= 24 && dayText().style.fontSize * 1.4 < 36);
  grid.onLayout({ nativeEvent: { layout: { width: 800 } } });
  assert.equal(dayText().style.fontSize, 28);
  assert.equal(date(november).tabIndex, 0);
  assert.equal(date(november)['aria-pressed'], true);
  date(november).onKeyDown({ key: 'ArrowRight', preventDefault() {} });
  assert.equal(date(december).tabIndex, 0);
  assert.equal(date(december)['aria-pressed'], false);
  assert.equal(render(props).find('SpendingTransactions').transactions[0].id, 'purchase');
  date(december).onPress();
  assert.equal(date(december)['aria-pressed'], true);
  assert.equal(render(props).find('SpendingTransactions'), undefined);
  render(props).find('IconButton', 'Previous calendar month').onPress();
  assert.equal(date(november).tabIndex, 0);
  assert.equal(date(november)['aria-pressed'], false);
  render(props).find('IconButton', 'Previous spending day').onPress();
  assert.equal(date(november)['aria-pressed'], true);
});

test('business monthly totals disclose contributing transactions and count uncategorized entries separately', () => {
  const { render } = reportComponent('../apps/mintea/components/reports/BusinessStatement.tsx', 'BusinessStatement', {
    '@mintea/core': { formatMoney, formatMonthLabel: (date) => date },
    'expo-router': { useNavigation: () => ({}) },
    '../../lib/auth': { useAuth: () => ({ isCurrentSession: () => true }) },
    '../../lib/saveFile': {},
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
  }, { expand: ['CategorySection'] });
  const income = { id: 'income' };
  const adjustment = { id: 'bank-adjustment' };
  const uncategorized = { id: 'uncategorized' };
  const totals = { incomeCents: 2000, expenseCents: 0, netCents: 2000 };
  const zero = { incomeCents: 0, expenseCents: 0, netCents: 0 };
  const screen = render({
    currency: 'USD',
    statement: {
      ...totals, tags: ['Rental'], activity: [income, adjustment, uncategorized].map((transaction) => ({ transaction })),
      incomeCategories: [
        { id: 'rent', name: 'Rent collected', cents: 2500, transactions: [income] },
        { id: 'bank-split-amount-adjustments', name: 'Bank split amount adjustments', cents: -500, transactions: [adjustment] },
      ],
      expenseCategories: [], uncategorized: [uncategorized],
      months: [
        { date: '2026-10-01', ...zero, transactions: [] },
        { date: '2026-11-01', ...totals, transactions: [income, adjustment, uncategorized] },
        { date: '2026-12-01', ...zero, transactions: [uncategorized] },
      ],
    },
  });
  assert.deepEqual(screen.headings, [
    [2, 'Business & rental statement'], [3, 'Income breakdown'],
    [3, 'Expense breakdown'], [3, 'Months with posted activity'],
  ]);
  assert.equal(screen.find('ActivityDisclosure', '2026-10-01'), undefined);
  assert.deepEqual(screen.find('ActivityDisclosure', '2026-11-01').transactions, [income, adjustment]);
  assert.equal(screen.find('ActivityDisclosure', '2026-11-01').outsideTotals, 1);
  assert.deepEqual(screen.find('ActivityDisclosure', '2026-12-01').transactions, []);
  assert.equal(screen.find('ActivityDisclosure', '2026-12-01').outsideTotals, 1);
  assert.deepEqual(screen.find('ActivityDisclosure', 'Needs an income or expense category').transactions, [uncategorized]);
  assert.deepEqual(screen.find('ActivityDisclosure', 'Bank split amount adjustments').transactions, [adjustment]);
});

test('business CSV handoff stops when the Reports visit or sign-in ends', async () => {
  for (const platform of ['ios', 'android', 'web']) {
    let focused = true;
    let currentSession = true;
    let blur;
    const begin = Promise.withResolvers();
    const availability = Promise.withResolvers();
    const completed = Promise.withResolvers();
    const shared = [];
    const { render } = reportComponent('../apps/mintea/components/reports/BusinessStatement.tsx', 'BusinessStatement', {
      '@mintea/core': { businessStatementCsv: () => 'reviewed CSV' },
      'expo-router': { useNavigation: () => ({
        isFocused: () => focused,
        addListener(event, callback) {
          assert.equal(event, 'blur');
          blur = callback;
          return () => { blur = undefined; };
        },
      }) },
      '../../lib/auth': { useAuth: () => ({ isCurrentSession: () => currentSession }) },
      '../../lib/theme': { useTheme: () => ({ colors: {} }) },
      '../../lib/saveFile': {
        async saveTextFile(filename, csv, _mime, isCurrent) {
          begin.resolve();
          await availability.promise;
          if (isCurrent?.() ?? true) shared.push({ filename, csv });
          completed.resolve();
        },
      },
    }, { platform });
    const statement = {
      tags: ['Rental'], activity: [{ transaction: { id: 'income' } }],
      incomeCategories: [], expenseCategories: [], uncategorized: [], months: [],
    };
    const screen = render({
      currency: 'USD', statement, canExport: true,
      filename: 'mintea-business-statement-USD-2026-01-01-to-2026-01-31.csv',
      verifyExport: async () => statement,
    });
    screen.find('Button', 'Export statement CSV').onPress();
    await begin.promise;
    if (platform === 'web') currentSession = false;
    else {
      focused = false;
      blur?.();
      focused = true;
    }
    availability.resolve();
    await completed.promise;
    assert.deepEqual(shared, [], platform);
  }
});

test('summary pairs each exact current and prior amount at phone width and preserves separate expense evidence', () => {
  const { render } = reportComponent('../apps/mintea/components/reports/ReportSummary.tsx', 'ReportSummary',
    { '../overview/MonthlyCards': { LeafContours: 'LeafContours' }, '@mintea/core': { formatMoney, comparePeriods: (current, prior) => ({
      deltaCents: current - prior, deltaRatio: prior ? (current - prior) / Math.abs(prior) : null,
    }) } }, { fontScale: 1.6 });
  const current = { netCents: 12000, incomeCents: 10000, spendingCents: -2000, savingsRate: 1.2, countedTransactions: 3 };
  const previous = { netCents: 5000, incomeCents: 9000, spendingCents: 4000, savingsRate: 5 / 9, countedTransactions: 4 };
  const props = {
    current, previous, currency: 'USD', comparisonStatus: 'ready',
    currentRange: { start: '2026-12-01', end: '2026-12-20' }, previousRange: { start: '2026-11-01', end: '2026-11-20' },
    spendingExplanation: { type: 'Text', props: { children: 'Explain spending change' } },
    activity: {
      income: [{ id: 'paycheck', date: '2026-12-03' }],
      spending: [{ id: 'refund', date: '2026-12-08' }, { id: 'split-purchase', date: '2026-12-02' }],
    },
  };
  assert.match(render(props).text, /\+\$20\.00 credit/);
  assert.match(render(props).text, /Compare periods.*Explain spending change/);
  assert.match(render(props).find('Pressable', 'Net cash flow').accessibilityLabel, /Savings rate 120%/);
  const pendingIncome = render({ ...props, savingsInReview: true });
  assert.doesNotMatch(pendingIncome.find('Pressable', 'Net cash flow').accessibilityLabel, /Savings rate/);
  assert.doesNotMatch(pendingIncome.text, /Savings rate|120%/);
  assert.doesNotMatch(render(props).find('Pressable', 'Net spending').className, /flex-1/);
  render(props).find('View').onLayout({ nativeEvent: { layout: { width: 1024 } } });
  assert.match(render(props).find('Pressable', 'Net spending').className, /flex-1/);
  assert.match(render(props).text, /Savings rate 120%/);
  assert.doesNotMatch(render({ ...props, savingsInReview: true }).text, /Savings rate|120%/);
  render(props).find('View').onLayout({ nativeEvent: { layout: { width: 580 } } });
  assert.match(render(props).find('Pressable', 'Net spending').className, /flex-1/);
  assert.doesNotMatch(render({ ...props, webTextScale: 2 }).find('Pressable', 'Net spending').className, /flex-1/,
    'leave enough room for complete amounts when the browser enlarges text and tile padding');
  render(props).find('View').onLayout({ nativeEvent: { layout: { width: 358 } } });
  render(props).find('Pressable', 'Compare periods').onPress();
  const stacked = render(props);
  assert.match(stacked.text, /Current period 2026-12-01 to 2026-12-20.*Previous period 2026-11-01 to 2026-11-20/);
  assert.match(stacked.text, /Net cash flow Current \$120\.00 Previous \$50\.00 Net income Current \$100\.00 Previous \$90\.00 Net spending Current \+\$20\.00 credit Previous \$40\.00/);
  assert.match(stacked.find('Pressable', 'Compare periods')['aria-controls'], /chart-test/);
  stacked.find('View').onLayout({ nativeEvent: { layout: { width: 464 } } });
  const paired = render(props);
  assert.match(paired.text, /Net cash flow \$120\.00 \$50\.00 Net income \$100\.00 \$90\.00 Net spending \+\$20\.00 credit \$40\.00/);
  assert.equal(paired.find('Text', 'Previous period, Net spending').children, '$40.00');
  render(props).find('Pressable', 'Net spending').onPress();
  const spending = render(props);
  assert.notEqual(spending.find('Pressable', 'Net spending')['aria-controls'], spending.find('Pressable', 'Compare periods')['aria-controls']);
  assert.deepEqual(spending.find('SpendingTransactions').transactions.map(({ id }) => id), ['refund', 'split-purchase']);
  render(props).find('Pressable', 'Net cash flow').onPress();
  assert.deepEqual(render(props).find('SpendingTransactions').transactions.map(({ id }) => id), ['refund', 'paycheck', 'split-purchase']);
  assert.doesNotMatch(render({ ...props, comparisonStatus: 'partial' }).text, /Previous period 2026-11-01|Explain spending change/);
});

test('income disclosure explains the exact denominator and opens only the scoped entries', () => {
  const { render } = reportComponent('../apps/mintea/components/UncategorizedIncomeReview.tsx', 'UncategorizedIncomeReview', {
    '@mintea/core': { formatMoney, formatFullDate: String }, './SpendingTransactions': { SpendingTransactions: 'SpendingTransactions' },
  });
  const evidence = { amountCents: 1, entries: [{ id: 'uncategorized-cent' }] };
  const range = { start: '2026-12-01', end: '2026-12-20' };
  const props = { currency: 'USD', range, evidence,
    period: { netCents: -999, incomeCents: 1, spendingCents: 1000, savingsRate: -999, countedTransactions: 3 } };
  const closed = render(props);
  assert.match(closed.text, /Your savings rate depends on \$0\.01 in uncategorized inflows\. Check for refunds or transfers\./);
  assert.doesNotMatch(closed.text, /-99,900%/);
  assert.equal(closed.find('SpendingTransactions'), undefined);
  const review = closed.find('Pressable', 'Review inflows and savings rate');
  assert.equal(review['aria-expanded'], false);
  review.onPress();
  const opened = render(props);
  assert.equal(opened.find('Pressable', 'Hide inflows and savings rate')['aria-expanded'], true);
  assert.match(opened.text, /Savings rate -99,900% -\$9\.99 net cash flow divided by \$0\.01 net income/);
  assert.match(opened.text, /For a refund, choose the original expense category/);
  assert.match(opened.text, /1 posted entry · 2026-12-01 through 2026-12-20 · USD/);
  assert.deepEqual(opened.find('SpendingTransactions').transactions, evidence.entries);
  assert.equal(render({ ...props, evidence: { entries: [], amountCents: 0 } }).find('Pressable'), undefined);
  assert.doesNotMatch(render({ ...props, period: { ...props.period, incomeCents: 0, savingsRate: null } }).text, /The savings rate divides/);
  assert.match(render({ ...props, period: undefined }).text, /counted toward the recent income average/);
  const mixed = render({ ...props, period: { ...props.period, netCents: -998, incomeCents: 2, savingsRate: -499 } });
  assert.match(mixed.text, /\$0\.01 in uncategorized inflows counted toward net income/);
  assert.doesNotMatch(mixed.text, /divides|49,900%/);
  assert.ok(mixed.find('Pressable', 'Hide uncategorized inflows'));
  const reversal = render({ ...props, evidence: { ...evidence, amountCents: 100 } });
  assert.match(reversal.text, /depends on \$1\.00 in uncategorized inflows.*divided by \$0\.01 net income/);
  const balanced = render({ ...props, period: { ...props.period, netCents: 0, spendingCents: 1, savingsRate: 0 } });
  assert.match(balanced.text, /Savings rate 0%/);
  const overflow = render({ ...props, evidence: { ...evidence, amountCents: Number.NaN } });
  assert.doesNotMatch(overflow.text, /depends on|NaN/);
});

test('a cash outflow above net income keeps the exact rate, date and denominator behind a separate disclosure', () => {
  const { render } = reportComponent('../apps/mintea/components/reports/ReportSummary.tsx', 'ReportSummary', {
    '../overview/MonthlyCards': { LeafContours: 'LeafContours' }, '@mintea/core': { formatMoney },
  }, { fontScale: 1.6, expand: ['SavingsRateDetails'] });
  const current = { incomeCents: 113, spendingCents: 9299, netCents: -9186, savingsRate: -9186 / 113, countedTransactions: 8 };
  const props = { current, currency: 'CAD', comparisonStatus: 'none',
    currentRange: { start: '2026-12-01', end: '2026-12-22' }, activity: { income: [{ id: 'small-pay' }], spending: [{ id: 'groceries' }] } };

  for (const width of [350, 1280]) {
    render(props).find('View').onLayout({ nativeEvent: { layout: { width } } });
    const collapsed = render(props);
    assert.match(collapsed.text, /Net outflow exceeded the net income recorded in this period/);
    assert.doesNotMatch(collapsed.text, /8,129\.2%/);
    assert.doesNotMatch(collapsed.find('Pressable', 'Net cash flow').accessibilityLabel, /Savings rate/);
    const toggle = collapsed.find('Pressable', 'Show savings rate');
    assert.equal(toggle['aria-expanded'], false);
    toggle.onPress();
    const open = render(props);
    assert.match(open.text, /Savings rate -8,129\.2%/);
    assert.ok(open.text.includes(`${formatMoney(-9186, { currency: 'CAD' })} net cash flow divided by ${formatMoney(113, { currency: 'CAD' })} net income.`));
    assert.match(open.text, /2026-12-01 through 2026-12-22 · CAD/);
    const close = open.find('Pressable', 'Hide savings rate');
    assert.equal(close['aria-expanded'], true);
    assert.match(close['aria-controls'], /chart-test/);
    close.onPress();
  }
  assert.equal(render({ ...props, savingsInReview: true }).find('Pressable', 'Show savings rate'), undefined);
  assert.match(render({ ...props, current: { ...current, netCents: -113, spendingCents: 226, savingsRate: -1 } }).text, /Savings rate -100%/);
  const evidence = render(props);
  evidence.find('Pressable', 'Net income').onPress();
  assert.deepEqual(render(props).find('SpendingTransactions').transactions.map(({ id }) => id), ['small-pay']);
});

test('trend chart, date steps and supporting entries share a selected bucket and metric', () => {
  const { render } = reportComponent('../apps/mintea/components/reports/ReportTrends.tsx', 'ReportTrends', {
    '@mintea/core': { formatMoney, reportTrendPointRange: (date) => ({ start: date, end: date }) },
    '../FinancialChart': { FinancialChart: 'FinancialChart' },
  });
  const points = [
    { date: '2026-12-01', netCents: 10000, incomeCents: 10000, spendingCents: 0 },
    { date: '2026-12-02', netCents: 1000, incomeCents: 0, spendingCents: -1000 },
    { date: '2026-12-03', netCents: 0, incomeCents: 0, spendingCents: 0 },
  ];
  const props = {
    currency: 'USD', range: { start: points[0].date, end: points[2].date },
    trend: { granularity: 'daily', points, activity: new Map([
      [points[0].date, { income: [{ id: 'pay', date: points[0].date }], spending: [] }],
      [points[1].date, { income: [], spending: [{ id: 'credit', date: points[1].date }] }],
    ]) },
  };
  assert.equal(render(props).find('IconButton', 'Next day').disabled, true);
  assert.equal(render(props).find('FinancialChart').valuesHeadingLevel, 3);
  render(props).find('FinancialChart').pointControl.onSelect(points[1].date);
  assert.equal(render(props).find('ReportChoice').value, points[1].date);
  render(props).find('Pressable').onPress();
  assert.equal(render(props).find('SpendingTransactions').transactions[0].id, 'credit');
  const enlarged = render({ ...props, webTextScale: 2, stacked: true });
  assert.equal(enlarged.find('FinancialChart').webTextScale, 2);
  assert.equal(enlarged.find('SegmentedControl', 'Net spending').columns, 1);
  assert.equal(enlarged.find('ReportChoice').wrapLabel, true);
  assert.equal(enlarged.find('ReportChoice').value, points[1].date);
  assert.equal(enlarged.find('SpendingTransactions').transactions[0].id, 'credit');
  render(props).find('IconButton', 'Previous day').onPress();
  assert.equal(render(props).find('FinancialChart').pointControl.date, points[0].date);
  assert.equal(render(props).find('SpendingTransactions'), undefined);
  render(props).find('ReportChoice').onChange(points[1].date);
  render(props).find('SegmentedControl', 'Net spending').onChange('spendingCents');
  assert.match(render(props).text, /\+\$10\.00 net credit/);
});

test('breakdown isolates net credits without changing the scoped total or losing their receipts', () => {
  const { render } = reportComponent('../apps/mintea/components/reports/ReportBreakdown.tsx', 'ReportBreakdown',
    { './ReportList': { ReportList: 'ReportList' } });
  const props = { currency: 'USD', breakdown: { totalCents: 4000, rows: [
    { id: 'food', label: 'Groceries', amountCents: 5000, share: 1, transactionCount: 1, transactions: [{ id: 'bought' }] },
    { id: 'store', label: 'Returns', amountCents: -1000, share: 0, transactionCount: 1, transactions: [{ id: 'credited' }] },
  ] } };
  assert.match(render(props).text, /Net spending across all groups \$40\.00.*Groceries.*100% of positive spending/);
  const stacked = render({ ...props, stacked: true });
  assert.equal(stacked.find('SegmentedControl').columns, 1);
  assert.match(stacked.find('Pressable', 'Groceries').className, /flex-wrap/);
  assert.equal(stacked.find('Pressable', 'Groceries').accessibilityLabel, render(props).find('Pressable', 'Groceries').accessibilityLabel);
  render(props).find('SegmentedControl').onChange('credit');
  assert.doesNotMatch(render(props).text, /Groceries/);
  assert.match(render(props).text, /\$40\.00.*Returns.*\+\$10\.00.*Net credit/);
  render(props).find('Pressable', 'Returns').onPress();
  assert.equal(render(props).find('SpendingTransactions').transactions[0].id, 'credited');
});

async function chartImports() {
  const svg = Object.fromEntries(['default', 'Circle', 'ClipPath', 'Defs', 'Line', 'LinearGradient', 'Path', 'Rect', 'Stop'].map((name) => [name, name]));
  const colors = {};
  svg.__esModule = true;
  return {
    '@mintea/core': {
      formatMoney, formatCompactDate, formatMonthLabel: (date) => date, formatShortDate: (date) => date, formatFullDate: (date) => date,
    },
    '../lib/theme': { useTheme: () => ({ colors }) },
    '../lib/plot': await import('../apps/mintea/lib/plot.ts'),
    '../lib/modalRouteFocus': { focusReturnedControl },
    'react-native-svg': svg,
    '@expo/vector-icons/Ionicons': { __esModule: true, default: 'Icon' },
  };
}

function chartControl(screen) {
  return screen.find('View', undefined, ({ accessibilityRole }) => accessibilityRole === 'adjustable');
}

test('a chart disclosure keeps the headline and trigger ahead of the plot and clears inspection for a new range', async () => {
  const chart = reportComponent('../apps/mintea/components/FinancialChart.tsx', 'FinancialChart', await chartImports());
  const series = [
    { date: '2026-12-01', valueCents: 1200 },
    { date: '2026-12-20', valueCents: 4500 },
  ];
  const props = { featured: true, series, chartType: 'line', label: 'Net worth', headlineLabel: 'Closing balance',
    headlineCents: 4500, granularity: 'daily', comparison: 'December change', overviewPreview: true,
    overviewDisclosure: { id: 'details', view: '6M', ranges: 'Chart ranges',
      trigger: { type: 'Pressable', props: { accessibilityLabel: 'Chart disclosure', children: 'Chart disclosure' } } } };
  const render = () => chart.render(props);
  render().find('View').onLayout({ nativeEvent: { layout: { width: 320 } } });
  const collapsed = render();
  assert.match(collapsed.text, /\$45\.00.*December change.*Chart disclosure/);
  assert.doesNotMatch(collapsed.text, /Chart ranges|View values/);
  assert.equal(chartControl(collapsed), undefined);
  const headline = collapsed.find('Text', 'Closing balance');

  props.overviewPreview = false;
  const expanded = render();
  assert.match(expanded.text, /\$45\.00.*December change.*Chart disclosure.*Chart ranges.*View values/);
  assert.deepEqual(expanded.find('Text', 'Closing balance'), headline);
  chartControl(expanded).onKeyDown({ key: 'Home', preventDefault() {} });
  assert.match(render().text, /\$12\.00.*2026-12-01.*Chart disclosure/);
  render().find('Pressable', 'View values').onPress();
  assert.match(render().text, /Hide values/);

  props.overviewDisclosure = { ...props.overviewDisclosure, view: '1M' };
  const next = render();
  assert.deepEqual(next.find('Text', 'Closing balance'), headline);
  assert.match(next.text, /View values/);
  assert.doesNotMatch(next.text, /Hide values/);
});

test('report chart commits a selected period on clicks and keyboard actions while default charts still scrub on hover', async () => {
  const imports = await chartImports();
  const series = [
    { date: '2026-12-01', valueCents: 100 },
    { date: '2026-12-02', valueCents: -200 },
  ];
  const props = {
    series, chartType: 'bar', granularity: 'daily', label: 'Net cash flow',
    headlineLabel: series[1].date, headlineCents: series[1].valueCents, currency: 'USD', includeZero: true,
  };
  const pointer = (clientX) => ({
    nativeEvent: { pointerType: 'mouse', clientX, button: 0 },
    currentTarget: { getBoundingClientRect: () => ({ left: 0 }) },
  });
  const control = chartControl;
  const defaultChart = reportComponent('../apps/mintea/components/FinancialChart.tsx', 'FinancialChart', imports);
  defaultChart.render(props).find('View').onLayout({ nativeEvent: { layout: { width: 450 } } });
  control(defaultChart.render(props)).onPointerMove(pointer(12));
  assert.match(control(defaultChart.render(props)).accessibilityValue.text, /2026-12-01/);
  control(defaultChart.render(props)).onPointerLeave(pointer(12));
  assert.match(control(defaultChart.render(props)).accessibilityValue.text, /2026-12-02/);

  for (const [platform, fontScale] of [['ios', 1], ['android', 1], ['ios', 2.3]]) {
    const native = reportComponent('../apps/mintea/components/FinancialChart.tsx', 'FinancialChart', imports, { platform, fontScale });
    const featured = { ...props, featured: true, headlineCents: 19_737_564 };
    native.render(featured).find('View').onLayout({ nativeEvent: { layout: { width: 350 } } });
    const headline = native.render(featured).find('Text', '$197,375.64');
    assert.equal(headline.children, '$197,375.64');
    assert.equal(headline.numberOfLines, undefined);
    assert.ok(!headline.adjustsFontSizeToFit);
    assert.ok(headline.style.fontSize * fontScale >= 44);
    assert.ok(headline.style.fontSize * fontScale <= 50);
  }

  const reportChart = reportComponent('../apps/mintea/components/FinancialChart.tsx', 'FinancialChart', imports);
  let selected = series[1].date;
  const selectedDates = [];
  function report() {
    return reportChart.render({ ...props, pointControl: { date: selected, label: ({ date }) => `Selected ${date}`, onSelect: (date) => {
      selected = date;
      selectedDates.push(date);
    } } });
  }
  report().find('View').onLayout({ nativeEvent: { layout: { width: 450 } } });
  control(report()).onPointerMove(pointer(12));
  assert.deepEqual(selectedDates, []);
  assert.match(control(report()).accessibilityValue.text, /Selected 2026-12-02/);
  control(report()).onPointerUp(pointer(12));
  assert.equal(selected, '2026-12-01');
  assert.match(control(report()).accessibilityValue.text, /Selected 2026-12-01/);
  control(report()).onKeyDown({ key: 'ArrowRight', preventDefault() {} });
  assert.equal(selected, '2026-12-02');
  report().find('Pressable', 'View values').onPress();
  report().find('Pressable', 'Selected 2026-12-01, $1.00').onPress();
  assert.equal(selected, '2026-12-01');
  assert.equal(report().find('Pressable', 'Selected 2026-12-01, $1.00')['aria-pressed'], true);
});

test('a first-day Overview balance explains how to get a trend and retires a pinned chart after refresh', async () => {
  const imports = await chartImports();
  const first = { date: '2026-12-21', valueCents: 247659, coverage: {
    eligibleAccounts: 1, coveredAccounts: 1, recordedAccounts: 1, lastRecordedDate: '2026-12-21',
  } };
  const second = { ...first, date: '2026-12-22', valueCents: 255000,
    coverage: { ...first.coverage, lastRecordedDate: '2026-12-22' } };
  const props = { chartType: 'line', featured: true, granularity: 'daily', label: 'Net worth',
    headlineLabel: 'Latest net worth', headlineCents: first.valueCents, comparison: 'Through Dec 21' };
  for (const platform of ['web', 'ios', 'android']) {
    const chart = reportComponent('../apps/mintea/components/FinancialChart.tsx', 'FinancialChart', imports, { platform });
    const render = (series) => chart.render({ ...props, series });
    render([first]).find('View').onLayout({ nativeEvent: { layout: { width: 272 } } });
    const start = render([first]);
    assert.match(start.text, /Closing balance.*\$2,476\.59.*Through Dec 21.*One balance date.*two different days/);
    assert.ok(!start.find('View').children.flat(Infinity).some((node) => node?.props?.accessibilityRole === 'adjustable'));
    const carried = { ...second, coverage: { ...first.coverage, recordedAccounts: 0 }, valueCents: first.valueCents };
    assert.match(render([carried]).text, /Balance carried forward/);
    const control = chartControl(render([first, second]));
    control.onAccessibilityAction({ nativeEvent: { actionName: 'decrement' } });
    const inspected = render([first, second]);
    assert.match(inspected.text, /Dec 21, 2026/);
    assert.equal(inspected.find('Text', '2026-12-21').accessibilityLabel, '2026-12-21');
    assert.match(render([first]).text, /Closing balance.*Through Dec 21.*One balance date/);
    assert.match(render([first, second]).text, /Closing balance.*Through Dec 21/);
  }
});

test('Overview puts partial coverage beside the displayed balance at small and large sizes', async () => {
  const imports = await chartImports();
  const balance = (date, coveredAccounts, eligibleAccounts = 5) => ({ date, valueCents: 247659,
    coverage: { eligibleAccounts, coveredAccounts, recordedAccounts: coveredAccounts, lastRecordedDate: date } });
  const first = balance('2026-12-21', 1);
  const last = balance('2026-12-22', 2);
  const props = { chartType: 'line', featured: true, granularity: 'daily', label: 'Net worth',
    headlineLabel: 'Chart closing balance', headlineCents: last.valueCents, secondaryBalanceHeadline: true };
  for (const [platform, width, fontScale] of [['ios', 272, 2], ['web', 720, 1]]) {
    const chart = reportComponent('../apps/mintea/components/FinancialChart.tsx', 'FinancialChart', imports, { platform, fontScale });
    const render = (series = [first, last]) => chart.render({ ...props, series });
    render().find('View').onLayout({ nativeEvent: { layout: { width } } });
    const initial = render();
    assert.match(initial.text, /Chart closing balance · 2 of 5 accounts.*\$2,476\.59/);
    const amount = initial.find('Text', '$2,476.59');
    assert.equal(amount.accessibilityLabel, 'Chart closing balance, 2 of 5 accounts, $2,476.59');
    assert.ok(amount.style.fontSize <= 20);
    assert.equal(initial.text.match(/2 of 5 accounts/g)?.length, 1);
    chartControl(initial).onAccessibilityAction({ nativeEvent: { actionName: 'decrement' } });
    const inspected = render();
    if (width === 272) {
      assert.match(inspected.text, /Dec 21, 2026 · 1 of 5 accounts.*\$2,476\.59/);
      assert.equal(inspected.find('Text', '2026-12-21').accessibilityLabel, '2026-12-21 · 1 of 5 accounts');
    } else {
      assert.match(inspected.text, /2026-12-21 · 1 of 5 accounts.*\$2,476\.59/);
    }
    assert.equal(inspected.text.match(/1 of 5 accounts/g)?.length, 1);
    assert.match(render([balance(last.date, 5)]).text, /Chart closing balance.*\$2,476\.59/);
    assert.doesNotMatch(render([balance(last.date, 5)]).text, /5 of 5 accounts/);
  }
});

test('an Overview cash-flow line restores its period summary when a refresh leaves one point', async () => {
  const chart = reportComponent('../apps/mintea/components/FinancialChart.tsx', 'FinancialChart', await chartImports());
  const series = [{ date: '2026-12-01', valueCents: -550 }, { date: '2026-12-02', valueCents: 3100 }];
  const render = (rows = series) => chart.render({ featured: true, series: rows, chartType: 'line', includeZero: true,
    label: 'Cash flow', headlineLabel: 'Net cash flow this period', headlineCents: rows.reduce((total, row) => total + row.valueCents, 0),
    granularity: 'daily', comparison: 'View this period in Reports' });
  render().find('View').onLayout({ nativeEvent: { layout: { width: 340 } } });
  chartControl(render()).onKeyDown({ key: 'Home', preventDefault() {} });
  render().find('Pressable', 'View values').onPress();
  assert.match(render().text, /Hide values/);
  assert.match(render(series.slice(0, 1)).text, /Period total.*-\$5\.50.*View this period in Reports.*One period recorded/);
  assert.match(render().text, /Period total.*View this period in Reports.*View values/);
});

test('Overview fades only the current marks and finishes immediately when the plot or motion preference changes', async () => {
  const imports = await chartImports();
  const series = [{ date: '2026-12-01', valueCents: 550 }, { date: '2026-12-02', valueCents: 3100 }];
  for (const platform of ['web', 'ios', 'android']) {
    const starts = [];
    let stops = 0;
    const animated = {
      View: 'AnimatedView',
      Value: class {
        constructor(value) { this.value = value; }
        setValue(value) { this.value = value; }
      },
      timing: (_opacity, config) => ({ start: () => starts.push(config), stop: () => { stops++; } }),
    };
    const chart = reportComponent('../apps/mintea/components/FinancialChart.tsx', 'FinancialChart', imports, {
      platform, animated, runLayoutEffects: true, expand: ['OverviewPlotMarks'],
    });
    const requestFade = () => {
      let pending = true;
      return () => {
        const requested = pending;
        pending = false;
        return requested;
      };
    };
    const props = { featured: true, series, chartType: 'line', label: 'Cash flow', headlineLabel: 'Net cash flow',
      headlineCents: 3650, granularity: 'daily', takeTransition: requestFade() };
    const render = () => chart.render(props);
    const measure = (width) => render().find('View').onLayout({ nativeEvent: { layout: { width } } });
    const opacity = () => render().find('AnimatedView').style.opacity.value;
    measure(350);
    assert.equal(opacity(), 0.55);
    assert.equal(starts[0].useNativeDriver, platform !== 'web');
    assert.equal(starts[0].toValue, 1);
    assert.equal(stops, 0);
    measure(420);
    assert.equal(opacity(), 1);
    assert.equal(stops, 1);
    assert.equal(starts.length, 1);

    props.takeTransition = requestFade();
    assert.equal(opacity(), 0.55);
    props.series = [series[0], { ...series[1], valueCents: 3200 }];
    assert.equal(opacity(), 1);
    assert.equal(stops, 2);
    assert.equal(starts.length, 2);

    props.takeTransition = requestFade();
    assert.equal(opacity(), 0.55);
    props.takeTransition = undefined;
    assert.equal(opacity(), 1);
    assert.equal(stops, 3);
    assert.equal(starts.length, 3);
  }
});

test('chart values open at the inspected date and select a row without moving focus', async () => {
  const series = Array.from({ length: 26 }, (_, index) => index + 1).filter((day) => day !== 12).map((day) => ({
    date: `2026-12-${String(day).padStart(2, '0')}`, valueCents: day === 2 ? 100 : day * 100,
    coverage: { eligibleAccounts: 3, coveredAccounts: 2, recordedAccounts: day === 2 ? 0 : 2,
      lastRecordedDate: day === 2 ? '2026-12-01' : `2026-12-${String(day).padStart(2, '0')}` },
  }));
  const props = { series, chartType: 'line', granularity: 'daily', label: 'Recorded account value',
    headlineLabel: 'Recorded December 26', headlineCents: 2600, recordedOnly: false };
  const imports = await chartImports();
  for (const platform of ['web', 'ios', 'android']) {
    const focusEvents = [];
    const chart = reportComponent('../apps/mintea/components/FinancialChart.tsx', 'FinancialChart', imports, { platform, focusEvents });
    const render = () => chart.render(props);
    render().find('View').onLayout({ nativeEvent: { layout: { width: 420 } } });
    assert.equal(chartControl(render()).accessibilityLabel, 'Recorded account value line chart');
    assert.match(chartControl(render()).accessibilityValue.text, /2026-12-26.*\$26\.00/);
    render().find('Pressable', 'View values').onPress();
    assert.deepEqual(render().headings.map(([level]) => level), [2]);
    assert.deepEqual(chart.render({ ...props, valuesHeadingLevel: 4 }).headings.map(([level]) => level), [4]);
    assert.equal(render().find('Pressable', '2026-12-26').accessibilityState.selected, true);
    render().find('Pressable', 'Hide values').onPress();

    if (platform === 'web') {
      chartControl(render()).onKeyDown({ key: 'Home', preventDefault() {} });
      assert.match(chartControl(render())['aria-valuetext'], /2026-12-01.*\$1\.00/);
      chartControl(render()).onKeyDown({ key: 'ArrowRight', preventDefault() {} });
      chartControl(render()).onBlur();
    } else {
      for (let index = 0; index < series.length - 2; index++) {
        chartControl(render()).onAccessibilityAction({ nativeEvent: { actionName: 'decrement' } });
      }
    }
    const selected = chartControl(render());
    assert.equal(selected.accessibilityLabel, 'Recorded account value line chart');
    assert.match(selected.accessibilityValue.text, /2026-12-02 · Carried from 2026-12-01 · 2 of 3 accounts represented, \$1\.00/);
    render().find('Pressable', 'View values').onPress();
    const values = render();
    assert.equal(values.find('Pressable', '2026-12-02').accessibilityState.selected, true);
    assert.equal(values.find('Pressable', '2026-12-26'), undefined);
    assert.equal(values.find('Pressable', '2026-12-12'), undefined);
    assert.deepEqual(focusEvents, ['header', 'header']);
    values.find('Pressable', '2026-12-03').onPress();
    assert.match(chartControl(render()).accessibilityValue.text, /2026-12-03.*\$3\.00/);
    assert.equal(render().find('Pressable', '2026-12-03')['aria-pressed'], true);
    assert.equal(render().find('Pressable', '2026-12-02')['aria-pressed'], false);
    assert.deepEqual(focusEvents, ['header', 'header']);
    render().find('Pressable', 'Show newer values').onPress();
    assert.ok(render().find('Pressable', '2026-12-26'));
    assert.deepEqual(focusEvents, ['header', 'header', 'header']);
  }
});

test('Overview scrolls over the chart without changing its value and can re-scrub a pinned point', async () => {
  const imports = await chartImports();
  const series = [125, -650, 19737564].map((valueCents, index) => ({ date: `2026-12-0${index + 1}`, valueCents }));
  const props = { featured: true, series, chartType: 'bar', granularity: 'daily', label: 'Net cash flow',
    headlineLabel: 'Net cash flow for the period', headlineCents: 19737039, includeZero: true };
  for (const platform of ['web', 'ios', 'android']) {
    const chart = reportComponent('../apps/mintea/components/FinancialChart.tsx', 'FinancialChart', imports, { platform, runLayoutEffects: true });
    const render = () => chart.render(props);
    const control = () => chartControl(render());
    render().find('View').onLayout({ nativeEvent: { layout: { width: 350 } } });
    const move = (kind, x, y) => {
      if (platform === 'web') {
        control()[`onPointer${{ start: 'Down', move: 'Move', end: 'Up', cancel: 'Cancel' }[kind]}`]({
          nativeEvent: { pointerType: 'touch', isPrimary: true, clientX: x, clientY: y },
          currentTarget: { getBoundingClientRect: () => ({ left: 0 }) },
        });
      } else {
        control()[`onTouch${{ start: 'Start', move: 'Move', end: 'End', cancel: 'Cancel' }[kind]}`]({
          nativeEvent: { pageX: x, pageY: y, locationX: x, touches: [{}] },
        });
      }
    };
    const summary = () => render().find('Text', 'Net cash flow for the period, $197,370.39');
    const size = summary().style.fontSize;
    move('start', 35, 20);
    assert.ok(summary());
    move('move', 38, 60);
    move('end', 38, 60);
    assert.ok(summary());

    move('start', 35, 20);
    move('end', 35, 20);
    assert.match(control().accessibilityValue.text, /2026-12-01, \$1\.25/);
    assert.equal(render().find('Text', '$1.25').style.fontSize, size);
    move('start', 35, 20);
    move('move', 175, 26);
    assert.ok(render().find('Text', '-$6.50'));
    assert.match(control().accessibilityValue.text, /2026-12-01, \$1\.25/);
    render().find('Pressable', 'View values').onPress();
    assert.equal(render().find('Pressable', '2026-12-01, $1.25')['aria-pressed'], true);
    assert.equal(render().find('Pressable', '2026-12-02, -$6.50')['aria-pressed'], false);
    render().find('Pressable', 'Hide values').onPress();
    move('cancel', 175, 26);
    assert.ok(render().find('Text', '$1.25'));

    move('start', 35, 20);
    move('move', 175, 26);
    move('end', 175, 26);
    assert.match(control().accessibilityValue.text, /2026-12-02, -\$6\.50/);
    if (platform === 'web') {
      control().onKeyDown({ key: 'ArrowLeft', preventDefault() {} });
      assert.match(control()['aria-valuetext'], /2026-12-01, \$1\.25/);
      control().onKeyDown({ key: 'Escape', preventDefault() {} });
    } else {
      control().onAccessibilityAction({ nativeEvent: { actionName: 'decrement' } });
      assert.match(control().accessibilityValue.text, /2026-12-01, \$1\.25/);
      render().find('Pressable', 'Clear point').onPress();
    }
    assert.ok(summary());

    move('start', 35, 20);
    move('move', 175, 26);
    assert.ok(render().find('Text', '-$6.50'));
    render().find('View').onLayout({ nativeEvent: { layout: { width: 420 } } });
    move('end', 175, 26);
    assert.ok(summary());

    move('start', 35, 20);
    move('move', 175, 26);
    assert.ok(render().find('Text', '-$6.50'));
    props.series = [...series];
    move('end', 175, 26);
    assert.ok(summary());
  }
});
