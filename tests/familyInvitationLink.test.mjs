import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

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
