import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import * as familyLaunchScope from '../apps/mintea/lib/familyLaunchScope.ts';

const moduleUrl = new URL('../packages/core/src/db/family.ts', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL === moduleUrl && specifier === './client') {
    return { url: 'data:text/javascript,export const unwrap = (result) => { if (result.error) throw result.error; return result.data; };', shortCircuit: true };
  }
  if (context.parentURL === moduleUrl && specifier === './session') {
    return { url: 'data:text/javascript,export function fetchProfile() { throw new Error("Unexpected profile lookup"); }', shortCircuit: true };
  }
  return nextResolve(specifier, context);
} });
const { applyFamilyVisibility, previewFamilyVisibility } = await import(moduleUrl);
hooks.deregister();

const visible = { account_id: 'account', visibility: 'private', updated_at: 'reviewed-version', other_members: 1, audience_key: 'member' };

function client(rows = [visible]) {
  const calls = [];
  return { calls, rpc: async (name, body) => {
    calls.push({ name, body });
    return { data: name === 'preview_family_account_visibility' ? rows : [{ account_id: 'account', visibility: 'family', updated_at: 'new-version' }], error: null };
  } };
}

test('individual visibility preview is read-only and confirmation submits the reviewed version and audience', async () => {
  const api = client();
  const review = await previewFamilyVisibility(api, 'household', [{ accountId: 'account', visibility: 'family', expectedUpdatedAt: 'reviewed-version' }]);
  assert.deepEqual(api.calls, [{ name: 'preview_family_account_visibility', body: { p_household_id: 'household', p_account_ids: ['account'] } }]);
  assert.equal(review.accounts[0].nextVisibility, 'family');
  const updated = await applyFamilyVisibility(api, review);
  assert.deepEqual(api.calls[1], { name: 'apply_family_account_visibility', body: {
    p_household_id: 'household', p_audience_key: 'member', p_changes: [{
      account_id: 'account', expected_visibility: 'private', expected_updated_at: 'reviewed-version', visibility: 'family',
    }],
  } });
  assert.deepEqual(updated, [{ account_id: 'account', visibility: 'family', updated_at: 'new-version' }]);
});

test('an account detail editor with an old version must reload before reviewing sharing', async () => {
  const api = client();
  await assert.rejects(previewFamilyVisibility(api, 'household', [{
    accountId: 'account', visibility: 'family', expectedUpdatedAt: 'old-version',
  }]), /changed while you were editing/);
  assert.equal(api.calls.length, 1);
  assert.equal(api.calls[0].name, 'preview_family_account_visibility');
});

test('Family account lists release only the option to narrow existing access', () => {
  const file = new URL('../apps/mintea/components/family/FamilyVisibility.tsx', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  for (const familyScope of [familyLaunchScope, { familySharingOpen: true }]) {
    const requests = [];
    const actions = new Map();
    const pass = ({ children }) => children;
    const element = (type, props, key) => React.createElement(type, { ...props, key });
    const controls = ({ label, accessibilityLabel, onPress, children }) => {
      actions.set(label ?? accessibilityLabel, onPress);
      return label ?? children;
    };
    const modules = {
      react: React,
      'react/jsx-runtime': { jsx: element, jsxs: element, Fragment: React.Fragment },
      'react-native': { Text: pass, View: pass, Pressable: controls },
      '@expo/vector-icons/Ionicons': { __esModule: true, default: () => null },
      '@tanstack/react-query': { useQueryClient: () => ({}), useMutation: () => ({ mutate: choices => requests.push(choices), reset() {} }) },
      '@mintea/core': { accountDisplayBalance: () => ({ cents: 100 }), reportCurrencyCode: () => 'USD' },
      '../SceneModal': {}, '../DialogFocusReturn': {},
      '../ui': { Card: pass, Badge: ({ label }) => label, Button: controls, IconBadge: () => null, Money: () => null },
      '../../lib/familyLaunchScope': familyScope,
    };
    const exports = {};
    new Function('require', 'exports', outputText)((name) => modules[name], exports);
    const accounts = ['private', 'private', 'family', 'family'].map((visibility, index) => ({
      id: String(index), owner_user_id: 'reader', household_id: 'home', deleted_at: null,
      visibility, name: 'Fictional ' + index, type: 'depository', currency: 'USD',
    }));
    const markup = renderToStaticMarkup(React.createElement(exports.FamilyVisibility, {
      accounts, householdId: 'home', readerId: 'reader', checking: false, reviewVisible: true,
    }));
    assert.match(markup, /Fictional 0/);
    assert.equal(actions.has('Review sharing private accounts'), familyScope.familySharingOpen);
    assert.equal(actions.has('Fictional 0, Private. Select to share.'), familyScope.familySharingOpen);
    actions.get('Review making shared accounts private')();
    assert.deepEqual(requests, [[{ accountId: '2', visibility: 'private' }, { accountId: '3', visibility: 'private' }]]);
  }
});
