import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import * as core from '../packages/core/src/domain/holdings.ts';
import { formatBudgetAmount, parseBudgetAmount } from '../packages/core/src/domain/budget.ts';
import { isValidIsoDate } from '../packages/core/src/domain/dates.ts';
import { recordedBalanceChartSeries } from '../packages/core/src/domain/balanceChanges.ts';
import * as keyboard from '../apps/mintea/lib/formKeyboard.ts';

function screen(file, component, platform = 'web', locale = 'en-US', query = {}) {
  const source = readFileSync(new URL(`../apps/mintea/components/holdings/${file}.tsx`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: file + '.tsx', compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const jsx = (type, props) => ({ type: typeof type === 'function' ? type.name : type, props });
  const slots = [];
  let index = 0;
  const modules = {
    react: {
      useState(initial) {
        const slot = index++;
        if (!(slot in slots)) slots[slot] = initial;
        return [slots[slot], (value) => { slots[slot] = typeof value === 'function' ? value(slots[slot]) : value; }];
      },
      useEffect() {},
      useMemo: (read) => read(),
      useRef: () => ({ current: null }),
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': { Text: 'Text', View: 'View', Pressable: 'Pressable', Platform: { OS: platform }, Keyboard: { dismiss() {} } },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: 'Ionicons' },
    'expo-router': { Link: 'Link' },
    '@tanstack/react-query': { useQuery: () => query },
    '@mintea/core': { ...core, parseBudgetAmount, formatBudgetAmount, isValidIsoDate, formatFullDate: (date) => date,
      accountBalanceHistoryQuery: () => ({}), recordedBalanceChartSeries },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/choiceKeyboard': { moveInlineRadio() {} },
    '../../lib/formKeyboard': {
      decimalFormAmount: (value) => keyboard.decimalFormAmount(value, locale),
      decimalFormUnits: (value) => keyboard.decimalFormUnits(value, locale),
    },
    '../DateInput': { DateInput: 'DateInput' },
    '../SceneModal': { SceneModal: 'SceneModal' },
    '../ui': { Button: 'Button', Card: 'Card', Field: 'Field', ErrorNotice: 'ErrorNotice', Skeleton: 'Skeleton' },
    '../FinancialChart': { FinancialChart: 'FinancialChart' },
    '../overview/MonthlyCards': { LeafContours: 'LeafContours' },
    '../budget/BudgetDialog': { BudgetDialog: 'BudgetDialog' },
    '../DialogFocusReturn': { DialogFocusReturn: 'DialogFocusReturn' },
    './PortfolioInsights': { ratioLabel: (value) => `${value * 100}%` },
    './HoldingAllocationPlanner': { HoldingAllocationPlanner: 'HoldingAllocationPlanner' },
  };
  const inputs = readFileSync(new URL('../apps/mintea/components/holdings/holdingInputs.ts', import.meta.url), 'utf8');
  modules['./holdingInputs'] = {};
  new Function('require', 'exports', ts.transpileModule(inputs, {
    compilerOptions: { module: ts.ModuleKind.CommonJS },
  }).outputText)((module) => modules[module], modules['./holdingInputs']);
  const exports = {};
  new Function('require', 'exports', outputText)((module) => modules[module], exports);
  return (props) => {
    index = 0;
    const nodes = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      nodes.push(node);
      visit(node.props.children);
    }
    visit(exports[component](props));
    return {
      find(type, label) {
        return nodes.find((node) => {
          if (node.type !== type) return false;
          const children = [node.props.children].flat();
          return label === undefined || node.props.label === label || node.props.accessibilityLabel === label ||
            children.some((child) => child?.props?.children === label);
        })?.props;
      },
      text: nodes.flatMap(({ props }) => [props.children].flat(Infinity).filter((value) => typeof value === 'string'))
        .join(' ').replace(/\s+/g, ' '),
    };
  };
}

const fixture = () => {
  const accounts = ['Checking investment', 'Brokerage'].map((id) => ({ id, name: id, type: 'investment', currency: 'USD' }));
  const date = '2026-12-21';
  const entered = [
    { id: 'first', account_id: accounts[0].id, asset_class: 'stock', unit_price_micros: 450_000_000 },
    { id: 'second', account_id: accounts[1].id, asset_class: 'stock', unit_price_micros: 150_000_000 },
    { id: 'bond', account_id: accounts[1].id, asset_class: 'bond', unit_price_micros: 300_000_000 },
    { id: 'cash', account_id: accounts[1].id, asset_class: 'cash', unit_price_micros: 100_000_000 },
  ].map((entry) => ({ name: 'Example investment', ticker: 'EX', quantity_micros: 1_000_000, currency: 'USD', price_as_of: date,
    cost_basis_cents: null, ...entry }));
  return core.summarizeHoldingExposure(accounts, core.summarizeInvestmentHoldings(accounts, entered, 'USD', date).positions,
    entered, 'USD', date);
};

test('an empty portfolio shows recorded balance and exposes each available action', () => {
  const render = screen('PortfolioStart', 'PortfolioStart');
  const opened = [];
  const props = {
    accounts: [{ name: 'Brokerage', currency: 'USD', current_balance_cents: 108_850 }],
    currency: 'USD', otherPositionCurrencies: [], readOnly: false, ready: true,
    add: { run: () => opened.push('add') },
    importCsv: { run: () => opened.push('import') },
    accountReturn: { run: () => opened.push('return') }, sales: { run: () => opened.push('sales') },
  };
  const start = render(props);
  assert.match(start.text, /Recorded account balance · USD \$1,088\.50 Brokerage/);
  assert.match(start.text, /No positions entered in USD/);
  assert.match(start.text, /Account return uses recorded balances and reviewed cash flows/);
  assert.doesNotMatch(start.text, /\$0\.00|Portfolio exposure/);

  for (const label of ['Add a holding', 'Import CSV', 'Account return', 'Recorded sales']) {
    assert.equal(start.find('Button', label).disabled, false);
    start.find('Button', label).onPress();
    assert.equal(render({ ...props, ready: false }).find('Button', label).disabled, true);
  }
  assert.deepEqual(opened, ['add', 'import', 'return', 'sales']);
});

test('first-visit account history compares only recorded dates and withholds stale values', () => {
  const data = [
    { date: '2026-12-22', balanceCents: 100, currency: 'USD' },
    { date: '2026-12-20', balanceCents: 120_050, currency: 'USD' },
    { date: '2026-12-15', balanceCents: 115_000, currency: 'USD' },
    { date: '2026-12-01', balanceCents: 100_000, currency: 'USD' },
  ];
  const query = { data };
  const render = screen('PortfolioBalanceTrend', 'PortfolioBalanceTrend', 'web', 'en-US', query);
  const props = { account: { id: 'brokerage', name: 'Brokerage', currency: 'USD' }, viewer: 'reader',
    today: '2026-12-21', ready: true };
  const history = render(props);
  const chart = history.find('FinancialChart');
  assert.equal(chart.recordedOnly, true);
  assert.equal(chart.valuesHeadingLevel, 3);
  assert.deepEqual(chart.series.map(({ date }) => date), ['2026-12-01', '2026-12-15', '2026-12-20']);
  assert.match(history.text, /\+\$200\.50 change in account value/);
  assert.deepEqual(history.find('Link').href, { pathname: '/account/history', params: { id: 'brokerage' } });
  chart.pointControl.onSelect('2026-12-15');
  assert.match(render(props).text, /\+\$150\.00 change in account value/);
  query.data = [...data.slice(0, 2), { date: '2026-12-17', balanceCents: 125_000, currency: 'CAD' }, ...data.slice(2)];
  chart.pointControl.onSelect('2026-12-20');
  const mixed = render(props);
  assert.match(mixed.text, /different or unverified currency/);
  assert.doesNotMatch(mixed.text, /change in account value/);
  assert.equal(mixed.find('FinancialChart').series.at(-1).breakBefore, true);

  assert.equal(render({ ...props, ready: false }).find('FinancialChart'), undefined);
  query.isFetching = true;
  assert.equal(render(props).find('FinancialChart'), undefined);
  query.isFetching = false;
  query.isError = true;
  assert.equal(render(props).find('FinancialChart'), undefined);
  assert.ok(render(props).find('ErrorNotice'));
  query.isError = false;
  query.data = [data[1]];
  assert.match(render(props).text, /A second recorded balance is needed/);
  query.data = [];
  assert.match(render(props).text, /No balance snapshots with a confirmed USD currency yet/);
});

test('the empty summary keeps account currencies and distinguishes unavailable balances from zero', () => {
  const render = screen('PortfolioStart', 'PortfolioStart', 'ios');
  const canadian = { name: 'Retirement', currency: 'CAD', current_balance_cents: 127_800 };
  const props = { accounts: [canadian], currency: 'USD', otherPositionCurrencies: ['CAD'], readOnly: true, ready: true,
    accountReturn: { run() {} } };
  const shared = render(props);
  assert.match(shared.text, /Recorded account balance · CAD CA\$1,278\.00/);
  assert.match(shared.text, /No positions entered in USD/);
  assert.match(shared.text, /Switch currency to see positions entered in CAD/);
  assert.match(shared.text, /Only account owners can enter positions/);
  assert.ok(shared.find('Button', 'Account return'));
  assert.equal(shared.find('Button', 'Add a holding'), undefined);
  assert.equal(shared.find('Button', 'Import CSV'), undefined);

  const us = { name: 'Brokerage', currency: 'USD', current_balance_cents: 21_200 };
  const mixed = render({ ...props, accounts: [canadian, us] });
  assert.match(mixed.text, /Recorded account balance · USD \$212\.00/);
  assert.doesNotMatch(mixed.text, /\$1,490|1,278/);
  const unavailable = render({ ...props, accounts: [us, { ...us, current_balance_cents: NaN }] });
  assert.match(unavailable.text, /Balance unavailable/);
  assert.doesNotMatch(unavailable.text, /\$212\.00|\$0\.00/);
  assert.match(render({ ...props, accounts: [{ ...us, current_balance_cents: 0 }] }).text, /\$0\.00/);
});

test('overlap expands to exact account values with a drilldown scoped to the selected account', () => {
  const render = screen('HoldingExposure', 'HoldingExposure');
  const opened = [];
  const exposure = fixture();
  const props = { exposure, currency: 'USD', scopeLabel: 'All investment accounts', ready: true, onOpen: (...args) => opened.push(args) };
  assert.match(render(props).text, /60% of entered value is in investments held across multiple accounts/);
  render(props).find('Pressable', 'Overlap').onPress();
  const overlap = render(props).find('ExposureRow');
  assert.equal(overlap.expanded, false);
  overlap.open();
  assert.equal(render(props).find('ExposureRow').expanded, true);
  assert.match(render(props).text, /Checking investment.*\$450\.00.*Brokerage.*\$150\.00/);
  const brokerage = exposure.overlapAccounts.get(exposure.overlaps[0].key)[1];
  render(props).find('Pressable', 'Brokerage').onPress();
  render(props).find('Button', 'View all matching positions').onPress();
  assert.deepEqual(opened, [[brokerage.key, 'Example investment · Brokerage'], [exposure.overlaps[0].key, 'Example investment']]);
  assert.deepEqual(exposure.contributors.get(brokerage.key), ['second']);
  render(props).find('Button', 'Compare allocation targets').onPress();
  assert.equal(render(props).find('HoldingAllocationPlanner').currency, 'USD');
  assert.equal(render({ ...props, ready: false }).find('HoldingAllocationPlanner').visible, false);
});

test('the planner requires a complete target mix and asks for comparison again when entered values change', () => {
  const render = screen('HoldingAllocationPlanner', 'HoldingAllocationPlanner');
  const exposure = fixture();
  const props = { exposure, currency: 'USD', scopeLabel: 'All investment accounts', visible: true, close() {} };
  assert.equal(render(props).find('Button', 'Compare targets').disabled, true);
  render(props).find('Button', 'Use entered weights').onPress();
  assert.equal(render(props).find('Field', 'Stocks (%)').value, '60');
  render(props).find('Field', 'Stocks (%)').onChangeText('50');
  assert.equal(render(props).find('Button', 'Compare targets').disabled, true);
  render(props).find('Field', 'Cash (%)').onChangeText('20');
  render(props).find('Field', 'Hypothetical cash to add (USD)').onChangeText('200');
  render(props).find('Button', 'Compare targets').onPress();
  assert.equal(render(props).find('AllocationComparison').comparison.modeledCents, 120_000);
  const updated = { ...exposure, total: exposure.total + 3,
    allocation: exposure.allocation.map((row) => ({ ...row, cents: row.cents + 1 })) };
  const refreshed = { ...props, exposure: updated };
  assert.equal(render(refreshed).find('AllocationComparison'), undefined);
  assert.match(render(refreshed).text, /Entered values changed/);
  render(refreshed).find('Button', 'Edit targets').onPress();
  assert.equal(render(refreshed).find('Field', 'Stocks (%)').value, '50');
  render(refreshed).find('Button', 'Compare targets').onPress();
  assert.equal(render(refreshed).find('AllocationComparison').comparison.modeledCents, 120_003);
});

for (const platform of ['web', 'ios', 'android']) {
  test(`the ${platform} holding editor previews and saves fractional quantities, rejecting invalid optional cost`, () => {
    const render = screen('HoldingEditor', 'HoldingEditor', platform, 'fr-FR');
    const saves = [];
    const props = { accounts: [{ id: 'brokerage', currency: 'USD' }], startingAccountId: 'brokerage',
      visible: true, today: '2026-12-21', busy: false, onSave: (...values) => saves.push(values) };
    const input = (label, value) => render(props).find('Field', label).onChangeText(value);
    assert.equal(render(props).find('SceneModal').visible, true);
    input('Name', 'Index fund');
    input('Quantity', '1,234');
    input('Unit price (USD)', '10,000001');
    render(props).find('DateInput').onChange('2026-12-21');
    assert.equal(render(props).find('Field', 'Quantity').value, '1,234');
    assert.match(render(props).text, /Estimated value \$12\.34/);
    input('Total cost basis (USD, optional)', '1,234');
    render(props).find('Button', 'Save holding').onPress();
    assert.match(render(props).text, /cost basis with up to two decimal places/);
    assert.equal(saves.length, 0);
    input('Total cost basis (USD, optional)', '8,76');
    render(props).find('Button', 'Save holding').onPress();
    assert.deepEqual(saves, [['brokerage', 'USD', { name: 'Index fund', ticker: null, asset_class: 'stock',
      price_as_of: '2026-12-21', quantity_micros: 1_234_000, unit_price_micros: 10_000_001, cost_basis_cents: 876 }]]);
  });
}

test('holding amounts stay in their drafted currency when the available account changes', () => {
  const render = screen('HoldingEditor', 'HoldingEditor');
  const saves = [];
  const usd = { id: 'usd', name: 'US brokerage', currency: 'USD' };
  const secondUsd = { id: 'second', name: 'Second brokerage', currency: 'USD' };
  const props = { accounts: [usd, secondUsd], startingAccountId: usd.id, visible: true, today: '2026-12-21',
    busy: false, onSave: (...values) => saves.push(values) };
  const input = (label, value) => render(props).find('Field', label).onChangeText(value);
  input('Name', 'Index fund');
  input('Quantity', '2');
  input('Unit price (USD)', '10.25');
  input('Total cost basis (USD, optional)', '15');
  render(props).find('DateInput').onChange(props.today);
  render(props).find('Pressable', 'Choose investment account').onPress();
  render(props).find('Pressable', secondUsd.name).onPress();
  assert.equal(render(props).find('Field', 'Unit price (USD)').value, '10.25');
  assert.equal(render(props).find('Field', 'Total cost basis (USD, optional)').value, '15');

  const changed = { ...props, accounts: [usd, { ...secondUsd, currency: 'CAD' }] };
  assert.equal(render(changed).find('Button', 'Save holding').disabled, true);
  assert.equal(render(changed).find('Field', 'Unit price (CAD)').value, '');
  assert.doesNotMatch(render(changed).text, /Estimated value/);
  render(changed).find('Pressable', 'Choose investment account').onPress();
  render(changed).find('Pressable', secondUsd.name).onPress();
  assert.match(render(changed).text, /Enter the price, price date, and any cost basis for this CAD account/);
  assert.equal(render(changed).find('Field', 'Name').value, 'Index fund');
  assert.equal(render(changed).find('Field', 'Quantity').value, '2');
  assert.equal(render(changed).find('Field', 'Total cost basis (CAD, optional)').value, '');
  assert.equal(render(changed).find('DateInput').value, '');
  render(changed).find('Field', 'Unit price (CAD)').onChangeText('11');
  render(changed).find('DateInput').onChange(props.today);
  render(changed).find('Button', 'Save holding').onPress();
  assert.deepEqual(saves, [['second', 'CAD', { name: 'Index fund', ticker: null, asset_class: 'stock', price_as_of: props.today,
    quantity_micros: 2_000_000, unit_price_micros: 11_000_000, cost_basis_cents: null }]]);
});

test('the holdings estimate flags older prices that it still includes', () => {
  const render = screen('PortfolioInsights', 'PortfolioInsights');
  const accounts = [{ id: 'brokerage', type: 'investment', currency: 'USD' }];
  const today = '2026-12-21';
  const holdings = ['2026-11-20', '2026-11-21', '2026-12-22'].map((price_as_of, index) => ({
    id: index, account_id: 'brokerage', name: `Holding ${index}`, currency: 'USD', asset_class: 'stock', ticker: null,
    quantity_micros: 1_000_000, unit_price_micros: 10_000_000, cost_basis_cents: null, price_as_of,
  }));
  const portfolio = core.summarizeInvestmentHoldings(accounts, holdings, 'USD', today);
  const view = render({ portfolio, currency: 'USD', onFilter() {} });
  assert.match(view.text, /Estimated holdings value · USD \$20\.00 2 of 3 positions included Includes 1 price older than 30 days/);

  const refreshed = core.summarizeInvestmentHoldings(accounts, [
    { ...holdings[0], price_as_of: today, unit_price_micros: 15_000_000 }, ...holdings.slice(1),
  ], 'USD', today);
  const updated = render({ portfolio: refreshed, currency: 'USD', onFilter() {} });
  assert.match(updated.text, /Estimated holdings value · USD \$25\.00/);
  assert.doesNotMatch(updated.text, /older than 30 days/);
});

test('unrealized gain identifies the position value included when some basis is unknown', () => {
  const render = screen('PortfolioInsights', 'PortfolioInsights');
  const accounts = [{ id: 'brokerage', type: 'investment', currency: 'USD' }];
  const entered = {
    account_id: 'brokerage', name: 'Holding', currency: 'USD', asset_class: 'stock', ticker: null,
    quantity_micros: 1_000_000, price_as_of: '2026-12-21',
  };
  const portfolio = core.summarizeInvestmentHoldings(accounts, [
    { ...entered, id: 'known', unit_price_micros: 10_000_000, cost_basis_cents: 800 },
    { ...entered, id: 'unknown', unit_price_micros: 90_000_000, cost_basis_cents: null },
  ], 'USD', entered.price_as_of);
  const view = render({ portfolio, currency: 'USD', onFilter() {} });
  assert.match(view.text, /Estimated holdings value · USD \$100\.00/);
  assert.match(view.text, /Unrealized gain \/ loss \+\$2\.00/);
  assert.match(view.text, /\$10\.00 estimated value for positions with known basis minus \$8\.00 in entered purchase costs/);
});
