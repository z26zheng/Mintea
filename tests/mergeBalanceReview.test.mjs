import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import { formatFullDate, isValidIsoDate } from '../packages/core/src/domain/dates.ts';

const require = createRequire(import.meta.url);
function load(path, modules) {
  const source = readFileSync(new URL('../' + path, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    fileName: path, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const ui = {};
  new Function('require', 'exports', outputText)(
    (name) => name === 'react/jsx-runtime' ? require(name) : modules[name], ui);
  return ui;
}

const { previewAccountMerge, mergeDuplicateAccounts } = load('packages/core/src/db/accounts.ts', {
  '../domain/dates': { isValidIsoDate },
  './client': { unwrap: ({ data }) => data },
});
const pair = { sourceAccountId: 'old', destinationAccountId: 'current' };
const review = {
  revision: 'review-1', source_balance_count: 11, balance_dates_to_copy: 3,
  verified_balance_matches: 5, verified_balance_match_dates: ['2026-07-08', '2026-07-07', '2026-07-02'],
  verified_balance_conflicts: 1, verified_balance_conflict_dates: ['2026-07-03'],
  source_item_will_be_empty: true, transaction_count_to_move: 3, overlapping_transaction_count: 1,
};

test('only consent tied to the displayed review can retain balance currencies during a merge', async () => {
  const calls = [];
  const client = { rpc(name, args) {
    calls.push({ name, args });
    return { data: name === 'review_duplicate_account_merge' ? review : [{ balance_dates_to_copy: 3 }] };
  } };
  const original = await previewAccountMerge(client, pair);
  const input = { ...pair, review: original, disconnectItemId: 'old-bank' };
  await mergeDuplicateAccounts(client, input);
  await mergeDuplicateAccounts(client, { ...input, verifiedBalanceRevision: original.revision });
  assert.deepEqual(calls.map(({ name }) => name), [
    'review_duplicate_account_merge', 'merge_duplicate_accounts', 'merge_duplicate_accounts_with_balances',
  ]);
  const args = { p_source_account_id: 'old', p_destination_account_id: 'current',
    p_review: review, p_disconnect_item_id: 'old-bank' };
  assert.deepEqual(calls[1].args, args);
  assert.deepEqual(calls[2].args, args);
  await assert.rejects(mergeDuplicateAccounts(client, { ...input, verifiedBalanceRevision: 'older' }), /matching balance dates/);
  await assert.rejects(mergeDuplicateAccounts(client, { ...input, verifiedBalanceRevision: review.revision,
    review: { ...review, verified_balance_matches: 0, verified_balance_match_dates: [] } }), /matching balance dates/);
  assert.equal(calls.length, 3);
});

test('missing, inconsistent or invalid overlap details stop the preview before an irreversible merge', async () => {
  for (const problem of [
    { verified_balance_conflicts: undefined }, { verified_balance_matches: -1 },
    { verified_balance_matches: 9 }, { verified_balance_match_dates: [] }, { source_balance_count: undefined },
    { balance_dates_to_copy: -1 },
    { verified_balance_conflict_dates: ['2026-02-29'] }, { verified_balance_conflict_dates: ['2026-07-02'] },
    { verified_balance_match_dates: ['2026-07-08', '2026-07-07', '2026-07-08'] },
  ]) {
    const client = { rpc: () => ({ data: { ...review, ...problem } }) };
    await assert.rejects(previewAccountMerge(client, pair), /overlapping balances/);
  }
});

function render(impact, checked = false, disabled = false, error = null) {
  const choices = [];
  const changes = [];
  const buttons = new Map();
  const actions = [];
  const pass = ({ children }) => children;
  const empty = () => null;
  const { DuplicateReviewCard } = load('apps/mintea/components/DataTrust.tsx', {
    'react-native': { Platform: { OS: 'web' }, Text: pass, View: pass, Pressable: (props) => {
      if (props.accessibilityRole === 'checkbox') choices.push(props);
      return props.children;
    } },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '@mintea/core': { formatFullDate, accountDisplayBalance: () => ({ cents: 100 }) },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../lib/choiceKeyboard': {}, '../lib/useInlineFocus': { useInlineFocus: () => ({
      target: (key) => () => actions.push('mounted ' + key),
      request: (key) => actions.push('request ' + key),
    }) },
    './ui': { Card: pass, IconBadge: empty, Money: empty, Badge: empty, Button: (props) => {
      buttons.set(props.label, props);
      return props.label;
    } },
  });
  const candidate = {
    id: 'pair', first: { id: 'old', name: 'Old', currency: 'USD' }, second: { id: 'current', name: 'Checking', currency: 'USD' },
    confidence: 'high', reasons: [],
  };
  const html = renderToStaticMarkup(createElement(DuplicateReviewCard, {
    candidate, preview: impact, keepId: 'current', useVerifiedBalances: checked, disabled, error,
    onMerge: () => actions.push('merge'),
    onVerifiedBalancesChange: (next) => changes.push(next),
  }));
  return { html, choices, changes, buttons, actions };
}

test('a rejected merge returns to Preview only when the refreshed accounts can be reviewed', () => {
  const view = render(review, true);
  view.buttons.get('Merge and disconnect').onPress();
  assert.deepEqual(view.actions, ['request preview', 'merge']);
  // The merge error clears the review before the follow-up account query resolves.
  const refreshing = render(null, false, true);
  assert.equal(refreshing.buttons.get('Preview merge').ref, undefined);
  const retry = render(null, false, false, 'The matching balances changed. Preview the merge again.');
  retry.buttons.get('Preview merge').ref({});
  assert.deepEqual(retry.actions, ['mounted preview']);
  assert.match(retry.html, /matching balances changed/);
});

test('the review separates matching and conflicting dates and explains both states of the optional currency choice', () => {
  const { html, choices, changes } = render(review);
  assert.match(html, /Use verified USD for 5 matching dates/);
  assert.match(html, /July 8, 2026 · July 7, 2026 · July 2, 2026 · 2 more/);
  assert.match(html, /amount or currency differs on 1 date\..*July 3, 2026/);
  assert.match(html, /chart may have gaps/);
  assert.match(html, /Merge and disconnect/);
  assert.equal(choices.length, 1);
  assert.equal(choices[0]['aria-checked'], false);
  choices[0].onPress();
  assert.deepEqual(changes, [true]);
  const active = render(review, true);
  assert.match(active.html, /without changing any amounts/);
  assert.equal(active.choices[0].accessibilityState.checked, true);
  active.choices[0].onPress();
  assert.deepEqual(active.changes, [false]);
  assert.equal(render(review, true, true).choices[0].disabled, true);
  const conflictOnly = render({ ...review, verified_balance_matches: 0, verified_balance_match_dates: [] });
  assert.equal(conflictOnly.choices.length, 0);
  assert.match(conflictOnly.html, /July 3, 2026/);
  assert.equal(render(null).choices.length, 0);
});
