import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import * as model from '../packages/core/src/domain/investmentReturn.ts';
import * as accountDisambiguation from '../apps/mintea/lib/accountDisambiguation.ts';
import { addBillDays } from '../packages/core/src/domain/recurring.ts';
import { isValidIsoDate } from '../packages/core/src/domain/dates.ts';

const today = '2026-12-21';
const opening = '2026-11-20';
const closing = '2026-12-20';
const account = (id, name, currency = 'USD') => ({
  id, name, currency, household_id: 'household', owner_user_id: 'viewer', type: 'investment', is_manual: true,
});
const accounts = [account('a', 'Brokerage'), account('b', 'Retirement'), account('c', 'College')];
const snapshot = (start, end, flows = []) => ({ snapshots: [
  { date: opening, balanceCents: start, currency: 'USD' }, { date: closing, balanceCents: end, currency: 'USD' },
], flows });

function fixture(t, available = accounts) {
  const { outputText } = ts.transpileModule(readFileSync(new URL('../apps/mintea/components/holdings/InvestmentComparison.tsx', import.meta.url), 'utf8'), {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  let active = true;
  let index;
  let cleanup;
  const slots = [];
  const reads = [];
  const journals = { a: snapshot(100_000, 115_000), b: snapshot(50_000, 55_000) };
  const jsx = (type, props) => ({ type, props });
  const modules = {
    react: {
      useState(value) {
        const key = index++;
        if (!(key in slots)) slots[key] = typeof value === 'function' ? value() : value;
        return [slots[key], next => { slots[key] = typeof next === 'function' ? next(slots[key]) : next; }];
      },
      useRef(current) { return slots[index++] ??= { current }; },
      useMemo: calculate => calculate(),
      useEffect(effect) { cleanup ??= effect(); },
    },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: 'ios' }, Keyboard: { dismiss() {} }, Text: 'Text', View: 'View', Pressable: 'Pressable' },
    '@mintea/core': { ...model, addBillDays, isValidIsoDate, formatFullDate: day => day,
      async fetchInvestmentReturnInputs(_client, selected, day, signal) {
        reads.push({ id: selected.id, today: day, signal });
        if (!journals[selected.id]) throw new Error('Unavailable');
        return journals[selected.id];
      } },
    '../../lib/requestDeadline': { withQueryDeadline: (signal, read) => read(signal) },
    '../../lib/accountDisambiguation': accountDisambiguation,
    '../budget/BudgetDialog': { BudgetDialog: 'Dialog' },
    '../DateInput': { DateInput: 'DateInput' },
    '../../lib/theme': { useTheme: () => ({ colors: { accent: 'accent', textMuted: 'muted' } }) },
    '../ui': { Button: 'Button', DecorativeIcon: 'Icon', Money: 'Money' },
    './InvestmentReturn': { formatReturn: bps => `${(bps / 100).toFixed(2)}%`, timeWeightedUnavailable: result => `${result.kind} ${result.date ?? ''}` },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((name) => modules[name], exports);
  t.after(() => cleanup?.());
  const qualifiers = accountDisambiguation.distinguishAccounts(available, new Map(), { viewerId: 'viewer', householdId: 'household' });
  const props = { accounts: available, qualifiers, client: {}, currency: 'USD', today, close: () => { active = false; }, isCurrentSession: () => active };
  function render() {
    index = 0;
    const nodes = [];
    function walk(node) {
      if (Array.isArray(node)) return node.forEach(walk);
      if (!node?.props) return;
      nodes.push(node);
      walk(node.props.children);
    }
    walk(exports.InvestmentComparison(props));
    const button = label => nodes.find(node => node.type === 'Button' && node.props.label === label)?.props;
    const date = label => nodes.find(node => node.type === 'DateInput' && node.props.label === label)?.props;
    const checkbox = label => nodes.find(node => node.props.accessibilityRole === 'checkbox' &&
      node.props.children.some(child => child.props.children?.startsWith(label)))?.props;
    return { button, date, checkbox, close: nodes[0].props.close, text: nodes.flatMap(node => [node.props.children].flat(Infinity))
      .filter(node => typeof node === 'string' || typeof node === 'number').join(' ').replace(/\s+/g, ' ') };
  }
  async function press(label) {
    const button = render().button(label);
    assert.equal(button.disabled, false);
    button.onPress();
    await new Promise(setImmediate);
  }
  return { render, press, journals, reads };
}

test('reads only the two selected accounts and compares reviewed returns at identical dates', async (t) => {
  const screen = fixture(t);
  assert.deepEqual(screen.reads, []);
  assert.equal(screen.render().button('Check recorded balances').disabled, true);
  assert.equal(screen.render().checkbox('Brokerage')['aria-checked'], false);
  screen.render().checkbox('Brokerage').onPress();
  assert.equal(screen.render().checkbox('Brokerage')['aria-checked'], true);
  screen.render().checkbox('Retirement').onPress();
  assert.equal(screen.render().checkbox('College').disabled, true);
  await screen.press('Check recorded balances');
  assert.deepEqual(screen.reads.map(({ id, today: day }) => [id, day]), [['a', today], ['b', today]]);
  assert.equal(screen.render().date('Opening date').value, opening);
  assert.equal(screen.render().date('Closing date').value, closing);
  assert.equal(screen.render().button('Compare returns').disabled, true);
  assert.doesNotMatch(screen.render().text, /15.00%|10.00%/);
  assert.equal(screen.render().checkbox('I verified')['aria-checked'], false);
  screen.render().checkbox('I verified').onPress();
  assert.equal(screen.render().checkbox('I verified')['aria-checked'], true);
  await screen.press('Compare returns');
  assert.match(screen.render().text, /15\.00% time-weighted return.*10\.00% time-weighted return/);
  assert.deepEqual(screen.reads.map(({ id }) => id), ['a', 'b', 'a', 'b']);
  screen.render().date('Closing date').onChange('2026-12-19');
  assert.match(screen.render().text, /no usable USD balance on 2026-12-19/);
  assert.doesNotMatch(screen.render().text, /15.00%|10.00%/);
});

test('same-name accounts keep their visible and accessible labels through review and results', async (t) => {
  for (const masks of [true, false]) {
    const same = [
      { ...account('b', 'Brokerage'), mask: masks ? '6789' : null },
      { ...account('a', 'Brokerage'), mask: masks ? '1234' : null },
      account('c', 'Other'),
    ];
    const screen = fixture(t, same);
    const labels = masks
      ? ['Brokerage · Ending in 6789', 'Brokerage · Ending in 1234']
      : ['Brokerage · Account 2', 'Brokerage · Account 1'];
    for (const label of labels) {
      const option = screen.render().checkbox(label);
      assert.equal(option?.accessibilityLabel, label);
      option.onPress();
    }
    assert.deepEqual(screen.reads, []);
    await screen.press('Check recorded balances');
    assert.deepEqual(screen.reads.map(({ id }) => id), ['b', 'a']);
    for (const label of labels) assert.equal(screen.render().text.split(label).length, 3);
    screen.render().checkbox('I verified').onPress();
    await screen.press('Compare returns');
    const results = screen.render().text.split('Account returns').at(-1);
    assert.ok(results.includes(labels[0]) && results.includes(labels[1]));
    assert.match(results.slice(results.indexOf(labels[0]), results.indexOf(labels[1])), /10\.00%/);
    assert.match(results.slice(results.indexOf(labels[1])), /15\.00%/);
  }
});

test('changed evidence requires renewed review and missing flow-day balances stay visibly unavailable', async (t) => {
  const screen = fixture(t, accounts.slice(0, 2));
  await screen.press('Check recorded balances');
  screen.render().checkbox('I verified').onPress();
  screen.journals.b = snapshot(50_000, 55_000, [{ id: 'flow', flow_date: '2026-12-01', currency: 'USD', direction: 'deposit', amount_cents: 4_000 }]);
  await screen.press('Compare returns');
  assert.match(screen.render().text, /changed.*Review the updated evidence/);
  assert.match(screen.render().text, /missing-flow-valuation 2026-12-01/);
  assert.doesNotMatch(screen.render().text, /15.00%|10.00%/);
  assert.equal(screen.render().button('Compare returns').disabled, true);
  screen.render().checkbox('I verified').onPress();
  await screen.press('Compare returns');
  assert.match(screen.render().text, /Partial account returns.*15\.00% time-weighted return.*missing-flow-valuation/);
});

test('a different currency never loads and leaving cancels in-flight account checks', async (t) => {
  const foreign = fixture(t, [accounts[0], account('b', 'Retirement', 'CAD')]);
  foreign.render().checkbox('Brokerage').onPress();
  assert.equal(foreign.render().button('Check recorded balances').disabled, true);
  assert.equal(foreign.render().checkbox('Retirement'), undefined);
  assert.deepEqual(foreign.reads, []);

  const screen = fixture(t, accounts.slice(0, 2));
  let finish;
  screen.journals.a = new Promise(resolve => { finish = resolve; });
  screen.render().button('Check recorded balances').onPress();
  screen.render().close();
  assert.ok(screen.reads.every(({ signal }) => signal.aborted));
  finish(snapshot(100_000, 115_000));
  await new Promise(setImmediate);
  assert.doesNotMatch(screen.render().text, /Recorded evidence|15.00%/);
});
