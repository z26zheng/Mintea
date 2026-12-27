import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as familyMoney from '../apps/mintea/lib/familyMoney.ts';

test('Family shows the refund explanation and opens only the selected total’s contributing activity', () => {
  const source = readFileSync(new URL('../apps/mintea/components/family/FamilyMoney.tsx', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { fileName: 'FamilyMoney.tsx',
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } });
  const account = (id, visibility = 'family') => ({
    id, name: 'Shared checking', visibility, household_id: 'family', owner_user_id: 'reader',
    currency: 'USD', current_balance_cents: 5679_64, deleted_at: null, merged_into_account_id: null,
  });
  const movement = (id, account_id, amount_cents, categoryName, adjustment = null) => ({
    id, account_id, amount_cents, categoryName, adjustment,
    currency: 'USD', date: '2026-12-12', description: id, parent_id: null,
  });
  const transactions = [
    movement('paycheck', 'shared', 8501_36, 'Salary'),
    movement('grocery-purchase', 'shared', -2843_72, 'Groceries'),
    movement('grocery-return', 'shared', 22_00, 'Groceries', 'spendingCredit'),
    movement('private-return', 'private', 20_00, 'Groceries', 'spendingCredit'),
  ];
  const actions = new Map();
  const refs = [];
  const rowTargets = new Map();
  let returnTarget;
  let refSlot;
  const state = [];
  let slot = 0;
  let width = 320;
  const pass = ({ children }) => children;
  const empty = () => null;
  const mocks = {
    react: {
      useId: () => 'family-cash-flow',
      useRef: (initial) => refs[refSlot++] ??= { current: initial },
      useState(initial) {
        const index = slot++;
        if (!(index in state)) state[index] = initial;
        return [state[index], (value) => { state[index] = value; }];
      },
    },
    'react-native': {
      View: ({ children, nativeID, className }) => createElement('div', { id: nativeID, className }, children),
      Text: pass,
      useWindowDimensions: () => ({ width, fontScale: 1 }),
      Pressable: ({ accessibilityLabel, className, onPress, children, ref, 'aria-controls': controls }) => {
        actions.set(accessibilityLabel, onPress);
        if (typeof ref === 'function') {
          const target = { label: accessibilityLabel };
          rowTargets.set(accessibilityLabel, { target, detach: () => ref(null) });
          ref(target);
        }
        return createElement('div', { className, 'aria-label': accessibilityLabel, 'aria-controls': controls }, children);
      },
    },
    'expo-router': { Link: ({ href, children }) => createElement('a', { href: `/transaction/${href.params.id}` }, children) },
    '@mintea/core': {
      accountDisplayBalance: () => ({ cents: 5679_64 }), formatFullDate: (date) => date, formatShortDate: (date) => date,
      reportPeriodBounds: () => ({ current: { start: '2026-12-01', end: '2026-12-21' } }),
    },
    '../../lib/useReportingDate': { useReportingDate: () => '2026-12-21' },
    '../../lib/familyMoney': familyMoney,
    '../../lib/routeModal': { useRememberRouteModal: () => (href, opener, fallback) => { returnTarget = { href, opener, fallback }; } },
    '../../lib/useFamilyMoney': { useFamilyActivity: () => ({ data: { kind: 'ready', transactions } }) },
    '../overview/MonthlyCards': { LeafContours: empty },
    '../ui': { Badge: empty, Button: empty, Card: pass, ErrorNotice: empty, IconBadge: empty, SegmentedControl: empty, Skeleton: empty },
    './useFamilyReveal': { useFamilyReveal: () => ({ rowRef() {} }) },
  };
  const exports = {};
  const require = createRequire(import.meta.url);
  new Function('require', 'exports', outputText)((module) => mocks[module] ?? require(module), exports);
  function render(accessPending = false) {
    slot = refSlot = 0;
    actions.clear();
    for (const { detach } of rowTargets.values()) detach();
    rowTargets.clear();
    return renderToStaticMarkup(createElement(exports.FamilyMoney, {
      readerId: 'reader', accessPending, accounts: [account('shared'), account('private', 'private')],
      workspace: { household: { id: 'family', default_currency: 'USD' }, members: [] },
    }));
  }
  const closed = render();
  assert.match(closed, /min-h-14 flex-row[^"]*" aria-label="Gross money in, \$8,523\.36, 2 entries".*max-w-full shrink-0">\$8,523\.36/);
  assert.match(closed, /Gross money in includes \$22\.00 in spending credits/);
  assert.match(closed, /Reports subtracts spending credits/);
  assert.doesNotMatch(closed, /href="\/transaction\//);
  actions.get('Gross money in, $8,523.36, 2 entries')();
  const inflow = render();
  assert.match(inflow, /aria-controls="family-cash-flow".*id="family-cash-flow"/);
  assert.match(inflow, /href="\/transaction\/grocery-return".*Groceries · Spending credit.*\+\$22\.00/);
  assert.doesNotMatch(inflow, /href="\/transaction\/(?:grocery-purchase|private-return)"/);
  const refund = [...actions.keys()].find((key) => key?.startsWith('grocery-return,'));
  actions.get(refund)({ currentTarget: rowTargets.get(refund).target });
  assert.equal(returnTarget.href.params.id, 'grocery-return');
  assert.equal(returnTarget.fallback(), returnTarget.opener);
  assert.doesNotMatch(render(true), /grocery-return/);
  assert.equal(returnTarget.fallback(), undefined);
  render();
  assert.notEqual(returnTarget.fallback(), returnTarget.opener);
  assert.equal(returnTarget.fallback(), rowTargets.get(refund).target);
  actions.get('Net flow, $5,679.64, 3 entries')();
  const net = render();
  assert.match(net, /href="\/transaction\/grocery-purchase"/);
  assert.doesNotMatch(net, /href="\/transaction\/private-return"/);
  width = 1024;
  assert.match(render(), /min-h-\[100px\] min-w-\[105px\] flex-1[^"]*" aria-label="Gross money in/);
});
