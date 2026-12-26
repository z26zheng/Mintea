import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createElement, useCallback } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const component = '../apps/mintea/components/accounts/AccountMergeHistory.tsx';
const { outputText } = ts.transpileModule(readFileSync(new URL(component, import.meta.url), 'utf8'), {
  fileName: component, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const require = createRequire(import.meta.url);

const entry = {
  source_id: 'archive-id', source_name: 'Old checking', currency: 'USD', merged_at: '2026-12-20T15:00:00Z',
  retained_archived_entries: 1, retained_balance_dates: 2,
  kept_account_id: 'current-id', kept_account_name: 'Current checking', kept_account_status: 'active',
};

function markup({ entries = [entry], expanded = true, query = {} } = {}) {
  const actions = new Map();
  const modules = {
    react: { useCallback, useState: () => [expanded, () => {}] },
    'react-native': {
      Pressable: ({ children }) => createElement('button', {}, children),
      Text: ({ children }) => createElement('p', {}, children),
      View: ({ children }) => createElement('div', {}, children),
    },
    'expo-router': { useFocusEffect: () => {} },
    '@tanstack/react-query': { useInfiniteQuery: () => ({ data: { pages: [{ entries }] }, ...query }) },
    '@mintea/core': {},
    '../ui': {
      Button: ({ label, onPress }) => {
        actions.set(label, onPress);
        return createElement('button', {}, label);
      },
      Card: ({ children }) => createElement('section', {}, children),
      ErrorNotice: ({ message }) => createElement('p', {}, message),
      Loading: ({ label }) => createElement('p', {}, label),
    },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((name) => Object.hasOwn(modules, name) ? modules[name] : require(name), exports);
  const opened = [];
  const html = renderToStaticMarkup(createElement(exports.AccountMergeHistory, {
    client: {}, viewer: 'reader', householdId: 'household', openAccount: (id) => opened.push(id),
  }));
  return { html, actions, opened };
}

test('read-only history shows verified archive evidence and opens the current account', () => {
  const { html, actions, opened } = markup();
  assert.match(html, /Old checking.*Merged .*USD.*Current checking was kept.*1 ledger entry.*2 balance dates/);
  assert.match(html, /Reversing a merge requires a record/);
  assert.doesNotMatch(html, />Undo|>Restore/);
  actions.get('Open kept account')();
  assert.deepEqual(opened, ['current-id']);
});

test('history identifies hidden accounts and withholds account navigation for archived or unavailable destinations', () => {
  assert.match(markup({ entries: [{ ...entry, kept_account_status: 'hidden' }] }).html, /currently hidden.*Open kept account/);
  const archived = markup({ entries: [{ ...entry, kept_account_status: 'archived', kept_account_id: null }] }).html;
  assert.match(archived, /has since been archived/);
  assert.doesNotMatch(archived, /Open kept account/);
  const unavailable = markup({ entries: [{ ...entry, kept_account_status: 'unavailable' }] }).html;
  assert.match(unavailable, /currently unavailable/);
  assert.doesNotMatch(unavailable, /Current checking|Open kept account/);
});

test('history hides cached details during a new access check or after an error', () => {
  for (const query of [{ isPaused: true }, { isFetching: true }, { isError: true }, { isError: true, isFetchNextPageError: true }]) {
    const { html } = markup({ query });
    assert.doesNotMatch(html, /Old checking|Current checking/);
  }
  assert.doesNotMatch(markup({ expanded: false }).html, /Old checking/);
  assert.match(markup({ entries: [] }).html, /No archived merges/);
});
