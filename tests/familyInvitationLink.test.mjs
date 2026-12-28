import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate as settle } from 'node:timers/promises';
import test from 'node:test';
import ts from 'typescript';
import * as familyLaunchScope from '../apps/mintea/lib/familyLaunchScope.ts';

import * as authFlow from '../apps/mintea/lib/authFlow.ts';
import { legacyMinteaOrigin } from '../apps/mintea/lib/siteUrl.js';
import productionSupabase from '../scripts/production-supabase.json' with { type: 'json' };

const file = new URL('../apps/mintea/components/family/FamilyPeople.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(file, 'utf8') + '\nexport { inviteUrl, inviteMailto };', {
  fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});

const origin = 'https://mintea.example.com';
const preview = 'https://preview.mintea.example.com';

function inviteFunctions(OS, webOrigin, env) {
  const exports = {};
  const modules = { 'react-native': { Platform: { OS } }, '../../lib/authFlow': authFlow };
  new Function('require', 'exports', 'window', 'process', outputText)((id) => modules[id] ?? {}, exports, { location: { origin: webOrigin } }, { env });
  return exports;
}

test('new production invitations use the published origin and put tokens in the fragment', () => {
  const token = 'ab'.repeat(32);
  const env = { EXPO_PUBLIC_MINTEA_SITE_URL: origin, EXPO_PUBLIC_SUPABASE_URL: `https://${productionSupabase.projectRef}.supabase.co` };
  const browser = inviteFunctions('web', legacyMinteaOrigin, env);

  const link = browser.inviteUrl(token);
  const parsed = new URL(link);
  assert.equal(parsed.origin, origin);
  assert.equal(parsed.pathname, '/family/accept');
  assert.equal(parsed.search, '');
  assert.equal(authFlow.familyInviteFromFragment(parsed.hash), token);
  assert.equal(authFlow.readFamilyInvitationInput(link, { siteUrl: origin }), token);
  for (const OS of ['android', 'ios']) assert.equal(inviteFunctions(OS, undefined, env).inviteUrl(token), link);
  assert.equal(inviteFunctions('web', 'https://other.example.com', env).inviteUrl(token), `mintea://family/accept?token=${token}`);

  const draft = new URL(browser.inviteMailto({ email: 'reader@example.test', link }));
  assert.equal(draft.protocol, 'mailto:');
  assert.ok(draft.searchParams.get('body').includes(link));
});

test('previously issued browser invitations with query tokens can still be pasted', () => {
  const token = 'cd'.repeat(32);
  assert.equal(authFlow.readFamilyInvitationInput(`${legacyMinteaOrigin}/family/accept?token=${token}`), token);
});

test('production clients generate and read canonical invitations without an explicit site', () => {
  const token = 'de'.repeat(32);
  const authUrl = `https://${productionSupabase.projectRef}.supabase.co`;
  const env = { EXPO_PUBLIC_SUPABASE_URL: authUrl, EXPO_PUBLIC_MINTEA_SITE_URL: '' };
  const canonical = 'https://mintea-ai.app';
  const link = `${canonical}/family/accept#token=${token}`;
  for (const browserOrigin of [legacyMinteaOrigin, canonical]) {
    assert.equal(inviteFunctions('web', browserOrigin, env).inviteUrl(token), link);
  }
  for (const OS of ['android', 'ios']) {
    assert.equal(inviteFunctions(OS, undefined, env).inviteUrl(token), link);
  }
  assert.equal(authFlow.readFamilyInvitationInput(link, { authUrl, siteUrl: '' }), token);
  assert.equal(authFlow.readFamilyInvitationInput(link, { authUrl, siteUrl: origin }), null);
  assert.equal(authFlow.readFamilyInvitationInput(link, { authUrl: 'https://other.supabase.co', siteUrl: '' }), null);
});

test('native invitation review accepts generated links only from its web deployment or production', () => {
  const token = 'ac'.repeat(32);
  const webEnv = { EXPO_PUBLIC_MINTEA_WEB_ORIGIN: preview + '/' };
  const link = inviteFunctions('web', preview, webEnv).inviteUrl(token);
  assert.equal(link, `${preview}/family/accept#token=${token}`);
  const review = new URL('../apps/mintea/app/family/accept.tsx', import.meta.url);
  const compiled = ts.transpileModule(readFileSync(review, 'utf8') + '\nexport { invitationToken };', {
    fileName: review.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  }).outputText;
  for (const OS of ['android', 'ios']) {
    const native = {};
    const env = { ...webEnv, EXPO_PUBLIC_MINTEA_SITE_URL: origin };
    const dependencies = { '../../lib/authFlow': authFlow, 'react-native': { Platform: { OS } } };
    new Function('require', 'exports', 'process', compiled)((id) => dependencies[id] ?? {}, native, { env });
    assert.equal(native.invitationToken(link), token);
    assert.equal(native.invitationToken(link.replace(preview, origin)), token);
    assert.equal(native.invitationToken(link.replace(preview, 'https://other.mintea.example.com')), null);
    assert.equal(native.invitationToken(link.replace('https://', 'https://reader@')), null);
    for (const invalid of [undefined, preview + '/wrong', 'https://*.mintea.example.com', preview + '?redirect=another']) {
      env.EXPO_PUBLIC_MINTEA_WEB_ORIGIN = invalid;
      assert.equal(native.invitationToken(link), null);
    }
    for (const other of ['http://127.0.0.1:8135', 'http://localhost:8081', 'http://example.test']) {
      env.EXPO_PUBLIC_MINTEA_WEB_ORIGIN = other;
      assert.equal(native.invitationToken(link.replace(preview, other)), other === 'http://example.test' ? null : token);
    }
    assert.equal(native.invitationToken(link.replace(preview, legacyMinteaOrigin)), token);
    assert.equal(native.invitationToken(token), token);
  }
});

test('loopback browser invitations require isolated Auth or an exact preview setting', () => {
  const token = 'cf'.repeat(32);
  const localBrowser = 'http://localhost:8081';
  const authUrl = 'http://127.0.0.1:54321';
  const link = `${localBrowser}/family/accept#token=${token}`;
  assert.equal(inviteFunctions('web', localBrowser, { EXPO_PUBLIC_SUPABASE_URL: authUrl }).inviteUrl(token), link);
  assert.equal(inviteFunctions('web', localBrowser, { EXPO_PUBLIC_MINTEA_WEB_ORIGIN: localBrowser }).inviteUrl(token), link);
  assert.equal(authFlow.readFamilyInvitationInput(link, { localBrowser, authUrl }), token);
  assert.equal(authFlow.readFamilyInvitationInput(link, { localBrowser }), null);
  assert.equal(authFlow.readFamilyInvitationInput(link, { localBrowser: 'http://localhost:8082', authUrl }), null);
  assert.equal(authFlow.readFamilyInvitationInput(link, { previewOrigin: localBrowser }), token);
});

function familyOwnerEditor(familyScope = { familyInvitationsOpen: true }) {
  const exports = {};
  const nodes = (tree) => Array.isArray(tree) ? tree.flatMap(nodes) : tree?.props ? [tree, ...nodes(tree.props.children)] : [];
  const node = (type, props) => ({ type, props });
  const slots = [];
  const opened = [];
  const requests = [];
  const revocations = [];
  const roleChanges = [];
  const refreshes = [];
  let cursor = 0;
  let sessionScope = {};
  const workspace = {
    household: { id: 'home' },
    members: [{ user_id: 'owner', role: 'owner', email: 'owner@example.test', membership_token: 'owner-token' }],
    invitations: [],
  };
  function useState(initial) {
    const index = cursor++;
    if (!(index in slots)) slots[index] = initial;
    return [slots[index], (next) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }];
  }
  const modules = {
    react: { useState, useRef: (current) => useState({ current })[0], useMemo: (make, deps) => {
      const index = cursor++;
      if (!slots[index] || deps.some((value, i) => value !== slots[index].deps[i])) slots[index] = { deps, value: make() };
      return slots[index].value;
    } },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: 'ios' }, Pressable: 'Pressable', Text: 'Text', View: 'View' },
    'expo-linking': {
      createURL: () => 'mintea://family/accept?token=fixture', openURL: async (url) => { opened.push(url); },
    },
    '@mintea/core': {
      fetchProfile: async () => ({ id: 'owner', household_id: 'home' }),
      createFamilyInvitation: (_client, email) => {
        const reply = Promise.withResolvers();
        requests.push({ ...reply, email });
        return reply.promise;
      },
      revokeFamilyInvitation: async (_client, id) => { revocations.push(id); return true; },
      updateReviewedFamilyMemberRole: async (_client, review) => { roleChanges.push(review); },
    },
    '@tanstack/react-query': {
      useQueryClient: () => ({ invalidateQueries: async () => { refreshes.push('family'); } }),
      useMutation: ({ mutationFn, onSuccess, onError, onSettled }) => ({ mutate: (request) => {
        void mutationFn(request).then((result) => onSuccess(result, request), (error) => onError(error, request)).finally(onSettled);
      } }),
    },
    '../../lib/auth': { useAuth: () => {
      const captured = sessionScope;
      return { client: {}, sessionScope, isCurrentSession: () => captured === sessionScope };
    } },
    '../../lib/authFlow': authFlow,
    '../../lib/familyLaunchScope': familyScope,
    './useFamilyReveal': { useFamilyReveal: () => ({ reveal() {}, rowRef() {} }) },
    '../ui': { Button: 'Button', Card: 'Card', Field: 'Field' },
  };
  new Function('require', 'exports', 'process', outputText)((id) => modules[id] ?? {}, exports, { env: {} });
  return {
    opened, requests, revocations, roleChanges, refreshes, workspace,
    switchSession() { sessionScope = {}; },
    render(section = 'invitations') {
      cursor = 0;
      const tree = nodes(exports.FamilyPeople({ workspace, readerId: 'owner', checking: false, section }));
      return {
        control: (type, label) => tree.find((entry) => entry.type === type && (entry.props.label ?? entry.props.accessibilityLabel) === label)?.props,
        copy: tree.filter(({ type }) => type === 'Text').map(({ props }) => [props.children].flat().join('')).join(' '),
      };
    },
  };
}

test('the released invitation panel keeps existing revocation without accepting a new address or generating a link', async () => {
  const editor = familyOwnerEditor(familyLaunchScope);
  const invitation = { id: 'pending', email: 'existing@example.test', expires_at: '2099-12-01T00:00:00Z', household_id: 'home' };
  editor.workspace.invitations = [invitation];
  const view = editor.render();
  assert.match(view.copy, /New invitations are paused/);
  assert.equal(view.control('Field', 'Email address'), undefined);
  assert.equal(view.control('Button', 'Create invitation'), undefined);
  assert.equal(view.control('Pressable', `Replace invitation for ${invitation.email}`), undefined);
  view.control('Pressable', `Revoke invitation for ${invitation.email}`).onPress();
  editor.render().control('Button', 'Revoke invitation').onPress();
  await settle();
  assert.deepEqual(editor.revocations, ['pending']);
  assert.deepEqual(editor.requests, []);
  assert.deepEqual(editor.opened, []);
});

test('owners send their own invitation draft and a previous login cannot reveal its private link', async () => {
  for (const switched of [false, true]) {
    const editor = familyOwnerEditor();
    editor.render().control('Field', 'Email address').onChangeText('recipient@example.test');
    editor.render().control('Button', 'Create invitation').onPress();
    await settle();
    assert.equal(editor.requests[0].email, 'recipient@example.test');
    if (switched) {
      editor.switchSession();
      editor.render();
    }
    const issued = { id: 'invite', email: 'recipient@example.test', expires_at: '2099-12-01T00:00:00Z', token: 'fixture', household_id: 'home' };
    editor.workspace.invitations = [issued];
    editor.requests[0].resolve(issued);
    await settle();
    const result = editor.render();
    assert.deepEqual(editor.opened, [], 'creating a link never opens or sends email');
    if (switched) {
      assert.equal(result.control('Button', 'Open email draft'), undefined);
      assert.doesNotMatch(result.copy, /Invitation link ready/);
      assert.deepEqual(editor.refreshes, []);
    } else {
      assert.match(result.copy, /Send this private link to recipient@example\.test.*send it from your mail app/);
      const draft = result.control('Button', 'Open email draft');
      draft.onPress();
      assert.equal(editor.opened.length, 1);
      assert.equal(new URL(editor.opened[0]).protocol, 'mailto:');
      editor.switchSession();
      draft.onPress();
      assert.equal(editor.opened.length, 1);
    }
  }
});

test('Family People sends the membership and prior role shown when the confirmation opened', async () => {
  const editor = familyOwnerEditor();
  const target = { user_id: 'target', email: 'member@example.test', role: 'member', membership_token: 'target-token' };
  editor.workspace.members.push(target);
  editor.render('people').control('Pressable', 'Make member@example.test an owner').onPress();
  editor.workspace.members[1] = { ...target, role: 'owner', membership_token: 'rejoined-token' };
  editor.render('people').control('Button', 'Make owner').onPress();
  await settle();

  const [review] = editor.roleChanges;
  assert.equal(review.householdId, 'home');
  assert.equal(review.actorMembershipToken, 'owner-token');
  assert.equal(review.userId, 'target');
  assert.equal(review.targetMembershipToken, 'target-token');
  assert.equal(review.expectedRole, 'member');
  assert.equal(review.role, 'owner');
});
