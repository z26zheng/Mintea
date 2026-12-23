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
