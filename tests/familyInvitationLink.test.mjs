import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import * as authFlow from '../apps/mintea/lib/authFlow.ts';

const file = new URL('../apps/mintea/components/family/FamilyPeople.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(file, 'utf8') + '\nexport { inviteUrl, inviteMailto };', {
  fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});

test('new browser invitations put the token in the fragment for the link and email draft', () => {
  const origin = 'https://mintea.example.test';
  const token = 'ab'.repeat(32);
  const exports = {};
  const modules = { 'react-native': { Platform: { OS: 'web' } }, '../../lib/authFlow': authFlow };
  new Function('require', 'exports', 'window', outputText)((id) => modules[id] ?? {}, exports, { location: { origin } });

  const link = exports.inviteUrl(token);
  const parsed = new URL(link);
  assert.equal(parsed.origin, origin);
  assert.equal(parsed.pathname, '/family/accept');
  assert.equal(parsed.search, '');
  assert.equal(authFlow.familyInviteFromFragment(parsed.hash), token);
  assert.equal(authFlow.readFamilyInvitationInput(link, origin), token);

  const draft = new URL(exports.inviteMailto({ email: 'reader@example.test', link }));
  assert.equal(draft.protocol, 'mailto:');
  assert.ok(draft.searchParams.get('body').includes(link));
});

test('previously issued browser invitations with query tokens can still be pasted', () => {
  const origin = 'https://mintea.example.test';
  const token = 'cd'.repeat(32);
  assert.equal(authFlow.readFamilyInvitationInput(`${origin}/family/accept?token=${token}`, origin), token);
});

test('native invitation review accepts generated links only from its web deployment or production', () => {
  const origin = 'https://preview.mintea.example.test';
  const token = 'ac'.repeat(32);
  const browser = {};
  const modules = { 'react-native': { Platform: { OS: 'web' } }, '../../lib/authFlow': authFlow };
  new Function('require', 'exports', 'window', outputText)((id) => modules[id] ?? {}, browser, { location: { origin } });
  const link = browser.inviteUrl(token);
  const review = new URL('../apps/mintea/app/family/accept.tsx', import.meta.url);
  const compiled = ts.transpileModule(readFileSync(review, 'utf8') + '\nexport { invitationToken };', {
    fileName: review.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  }).outputText;
  for (const OS of ['android', 'ios']) {
    const native = {};
    const env = { EXPO_PUBLIC_MINTEA_WEB_ORIGIN: origin + '/' };
    const dependencies = { ...modules, 'react-native': { Platform: { OS } } };
    new Function('require', 'exports', 'process', compiled)((id) => dependencies[id] ?? {}, native, { env });
    assert.equal(native.invitationToken(link), token);
    assert.equal(native.invitationToken(link.replace(origin, 'https://other.mintea.example.test')), null);
    assert.equal(native.invitationToken(link.replace('https://', 'https://reader@')), null);
    for (const invalid of [undefined, origin + '/wrong', 'https://*.mintea.example.test', origin + '?redirect=another']) {
      env.EXPO_PUBLIC_MINTEA_WEB_ORIGIN = invalid;
      assert.equal(native.invitationToken(link), null);
    }
    for (const other of ['http://127.0.0.1:8135', 'http://localhost:8081', 'http://example.test']) {
      env.EXPO_PUBLIC_MINTEA_WEB_ORIGIN = other;
      assert.equal(native.invitationToken(link.replace(origin, other)), other === 'http://example.test' ? null : token);
    }
    assert.equal(native.invitationToken(link.replace(origin, 'https://mintea-seven.vercel.app')), token);
    assert.equal(native.invitationToken(token), token);
  }
});
