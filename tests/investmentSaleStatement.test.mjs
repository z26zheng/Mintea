import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import ts from 'typescript';

import { parseCsv } from '../packages/core/src/domain/csvImport.ts';

const location = new URL('../packages/core/src/domain/investmentSaleStatement.ts', import.meta.url).href;
const hook = registerHooks({ resolve(specifier, context, nextResolve) {
  return nextResolve(context.parentURL === location && specifier.startsWith('.') ? `${specifier}.ts` : specifier, context);
} });
const model = await import(location);
hook.deregister();

const { buildInvestmentSaleStatement, investmentSaleStatementCsv, investmentSaleStatementYears } = model;
const scope = { ownerId: 'owner', accountId: null, year: '2026' };
const sale = (id, changes = {}) => ({
  id, owner_user_id: scope.ownerId, account_id: 'brokerage', account_name: 'Retained brokerage',
  trade_date: '2026-06-12', currency: 'USD', security_name: 'Index fund', ticker: 'IDX', quantity_micros: 1_234_567,
  gross_proceeds_cents: 15500, selling_fees_cents: 225, cost_basis_cents: 10000,
  revision: 1, voided_at: null, lot_reconciliation: null, ...changes,
});
const receipt = (row, changes = {}) => ({
  status: 'applied', trade_date: row.trade_date, currency: row.currency, security_name: row.security_name, ticker: row.ticker,
  quantity_micros: String(row.quantity_micros), statement_basis_cents: row.cost_basis_cents === null ? null : String(row.cost_basis_cents),
  selected_basis_cents: '1234', ...changes,
});
const csvRows = (statement) => {
  const [header, ...values] = parseCsv(investmentSaleStatementCsv(statement));
  return values.map((row) => Object.fromEntries(header.map((key, index) => [key, row[index]])));
};

test('annual totals separate currencies and account IDs, omit voids, and keep unknown basis apart', () => {
  const rows = [
    sale('older', { trade_date: '2025-12-31' }), sale('new-year', { trade_date: '2027-01-01' }),
    sale('latest-correction', { trade_date: '2026-01-01', revision: 3, selling_fees_cents: 255 }),
    sale('unknown', { cost_basis_cents: null, gross_proceeds_cents: 100, selling_fees_cents: 200 }),
    sale('same-name-account', { account_id: 'other-brokerage', cost_basis_cents: 0 }),
    sale('prior-account-currency', { currency: 'CAD', trade_date: '2026-12-31' }),
    sale('void', { gross_proceeds_cents: 99999, voided_at: '2026-12-15T00:00:00Z' }),
    sale('void-only-year', { trade_date: '2024-07-01', voided_at: '2026-12-15T00:00:00Z' }),
  ];
  assert.deepEqual(investmentSaleStatementYears(rows), ['2027', '2026', '2025']);
  const result = buildInvestmentSaleStatement(rows, scope);
  assert.equal(result.saleCount, 4);
  assert.deepEqual(result.groups.map(({ currency, accountId, netProceeds, knownGain, knownCount, unknownCount, unknownBasisProceeds }) =>
    [currency, accountId, netProceeds, knownGain, knownCount, unknownCount, unknownBasisProceeds]), [
    ['CAD', 'brokerage', 15275n, 5275n, 1, 0, 0n],
    ['USD', 'brokerage', 15145n, 5245n, 1, 1, -100n],
    ['USD', 'other-brokerage', 15275n, 15275n, 1, 0, 0n],
  ]);
  assert.deepEqual(csvRows(result).map((row) => row['Sale ID']), ['prior-account-currency', 'unknown', 'latest-correction', 'same-name-account']);
  assert.equal(investmentSaleStatementCsv(buildInvestmentSaleStatement([...rows].reverse(), scope)), investmentSaleStatementCsv(result));
  assert.equal(buildInvestmentSaleStatement(rows, { ...scope, year: '2024' }).saleCount, 0);
});

test('CSV preserves exact decimals, escapes spreadsheet text, and keeps applied lot basis separate', () => {
  const unknown = sale('applied', { cost_basis_cents: null, security_name: '=External("formula")', account_name: 'Brokerage, formerly "Personal"' });
  const extreme = sale('extreme', { gross_proceeds_cents: 0, selling_fees_cents: Number.MAX_SAFE_INTEGER, cost_basis_cents: Number.MAX_SAFE_INTEGER });
  const old = sale('old-lots', { cost_basis_cents: null });
  const rows = [
    { ...unknown, lot_reconciliation: receipt(unknown) }, extreme,
    { ...old, lot_reconciliation: receipt(old, { status: 'released', trade_date: '2025-01-01' }) },
    sale('undone', { lot_reconciliation: receipt(old, { status: 'undone' }) }),
  ];
  const result = buildInvestmentSaleStatement(rows, scope);
  const byId = new Map(csvRows(result).map((row) => [row['Sale ID'], row]));
  assert.equal(byId.get('applied').Security, "'=External(\"formula\")");
  assert.equal(byId.get('applied').Account, 'Brokerage, formerly "Personal"');
  assert.equal(byId.get('applied')['Quantity sold'], '1.234567');
  assert.equal(byId.get('applied')['Applied lot basis (reference)'], '12.34');
  assert.equal(byId.get('applied')['Statement cost basis'], '');
  assert.equal(byId.get('applied')['Realized gain or loss'], '');
  assert.equal(byId.get('applied')['Statement basis status'], 'Unknown');
  assert.equal(byId.get('extreme')['Realized gain or loss'], '-180143985094819.82');
  assert.equal(byId.get('old-lots')['Purchase lot status'], 'released');
  assert.equal(byId.get('old-lots')['Applied lot basis (reference)'], '');
  assert.equal(byId.get('undone')['Applied lot basis (reference)'], '');
});

test('unverified rows fail closed and a correction invalidates the reviewed CSV', () => {
  const current = sale('current');
  assert.throws(() => buildInvestmentSaleStatement([sale('shared', { owner_user_id: 'member' })], scope), /verify/);
  assert.throws(() => buildInvestmentSaleStatement([current], { ...scope, accountId: 'different' }), /verify/);
  assert.throws(() => buildInvestmentSaleStatement([current, current], scope), /verify/);
  assert.throws(() => buildInvestmentSaleStatement([sale('bad-date', { trade_date: '2026-02-30' })], scope), /invalid/);
  assert.throws(() => buildInvestmentSaleStatement([sale('unsafe', { gross_proceeds_cents: Number.MAX_SAFE_INTEGER + 1 })], scope), /invalid/);
  assert.throws(() => buildInvestmentSaleStatement([{ ...current, lot_reconciliation: receipt(current) }], scope), /differ/);
  const before = investmentSaleStatementCsv(buildInvestmentSaleStatement([current], scope));
  const newerRevision = investmentSaleStatementCsv(buildInvestmentSaleStatement([{ ...current, revision: 2 }], scope));
  assert.notEqual(before, newerRevision);
  assert.notEqual(before, investmentSaleStatementCsv(buildInvestmentSaleStatement([{ ...current, voided_at: '2026-07-01' }], scope)));
});

function statementPanel(readLatest, beforeSave = async () => {}) {
  const file = new URL('../apps/mintea/components/holdings/AnnualSaleStatement.tsx', import.meta.url);
  const source = ts.transpileModule(readFileSync(file, 'utf8'), { fileName: file.pathname,
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX } }).outputText;
  let records = [sale('reviewed')];
  let currentSession = true;
  let cleanup;
  let slot = 0;
  const state = [];
  const saves = [];
  const jsx = (type, props) => ({ type, props });
  const adapter = new URL('../apps/mintea/components/holdings/saveInvestmentStatement.web.ts', import.meta.url);
  const adapterSource = ts.transpileModule(readFileSync(adapter, 'utf8'), { fileName: adapter.pathname,
    compilerOptions: { module: ts.ModuleKind.CommonJS } }).outputText;
  const webSave = {};
  new Function('require', 'exports', adapterSource)(() => ({ async saveTextFile(file, csv, _mime, current) {
    await beforeSave();
    if (current?.() ?? true) saves.push([file, csv]);
  } }), webSave);
  const modules = {
    react: {
      useState(value) { const i = slot++; state[i] ??= value; return [state[i], (next) => { state[i] = next; }]; },
      useRef(value) { const i = slot++; return state[i] ??= { current: value }; },
      useMemo(compute) { return compute(); },
      useLayoutEffect(effect) { cleanup ??= effect(); },
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': { Pressable: 'Pressable', Text: 'Text', View: 'View' },
    '@tanstack/react-query': { onlineManager: { isOnline: () => true } },
    '@mintea/core': { ...model, fetchInvestmentDisposals: readLatest },
    '../../lib/auth': { useAuth: () => ({ isCurrentSession: () => currentSession }) },
    '../ui': { Button: 'Button', Card: 'Card', ErrorNotice: 'ErrorNotice', Field: 'Field' },
    './saveInvestmentStatement': webSave,
  };
  const exports = {};
  new Function('require', 'exports', source)((name) => modules[name], exports);
  function find(type, label) {
    slot = 0;
    const tree = exports.AnnualSaleStatement({ client: {}, ownerId: 'owner', householdId: 'home', accountId: null,
      records, ready: true, today: '2026-12-21', back() {}, updateRecords: (fresh) => { records = fresh; } });
    function visit(node) {
      if (Array.isArray(node)) return node.map(visit).find(Boolean);
      if (!node?.props) return undefined;
      if (node.type === type && (label === undefined || node.props.label === label)) return node.props;
      return visit(node.props.children);
    }
    return visit(tree);
  }
  return { find, saves, unmount: () => cleanup?.(), endSession() { currentSession = false; } };
}

test('export requires a new review when a sale changes and cancels when the panel closes', async () => {
  const corrected = sale('reviewed', { revision: 2, selling_fees_cents: 250 });
  let complete;
  let signal;
  const panel = statementPanel((_, household, account, requestSignal) => {
    assert.equal(household, 'home');
    assert.equal(account, null);
    signal = requestSignal;
    return new Promise((resolve) => { complete = resolve; });
  });
  const exportButton = () => panel.find('Button', 'Export statement CSV');

  exportButton().onPress();
  complete([corrected]);
  await new Promise(setImmediate);
  assert.equal(panel.saves.length, 0);
  assert.match(panel.find('ErrorNotice').message, /changed/);

  exportButton().onPress();
  complete([corrected]);
  await new Promise(setImmediate);
  assert.equal(panel.saves[0][0], 'mintea-recorded-sales-2026.csv');
  assert.match(panel.saves[0][1], /155\.00,2\.50,152\.50/);

  exportButton().onPress();
  panel.unmount();
  assert.equal(signal.aborted, true);
  complete([corrected]);
  await new Promise(setImmediate);
  assert.equal(panel.saves.length, 1);
});

test('web investment statement checks the sign-in again when the download can start', async () => {
  const prepared = Promise.withResolvers();
  const handoff = Promise.withResolvers();
  const panel = statementPanel(async () => [sale('reviewed')], () => {
    prepared.resolve();
    return handoff.promise;
  });
  panel.find('Button', 'Export statement CSV').onPress();
  await prepared.promise;
  panel.endSession();
  handoff.resolve();
  await new Promise(setImmediate);
  assert.deepEqual(panel.saves, []);
});
