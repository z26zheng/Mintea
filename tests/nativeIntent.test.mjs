import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

import { createHomeShortcutInbox, isHomeShortcutUrl } from '../apps/mintea/lib/homeShortcuts.ts';
import { isNativeOAuthPath } from '../apps/mintea/lib/nativeAuth.ts';
import * as signInEmail from '../apps/mintea/lib/signInEmailChange.ts';

test('native launch routing keeps auth callbacks and ordinary links intact while queuing only known shortcuts', async () => {
  const file = new URL('../apps/mintea/app/+native-intent.tsx', import.meta.url);
  const source = await readFile(file, 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const inbox = createHomeShortcutInbox();
  let platform = 'android';
  let cachedLaunchUrl = null;
  const modules = {
    'expo-linking': { getLinkingURL: () => cachedLaunchUrl },
    'react-native': { Platform: { get OS() { return platform; } } },
    '../lib/homeShortcuts': { homeShortcutInbox: inbox, isHomeShortcutUrl },
    '../lib/nativeAuth': { isNativeOAuthPath },
    '../lib/signInEmailChange': signInEmail,
  };
  const exports = {};
  new Function('require', 'exports', outputText)((id) => modules[id], exports);
  const route = (path, initial = false) => exports.redirectSystemPath({ path, initial });

  for (const url of [
    'mintea://auth/callback?flow=oauth&attempt=sample&code=example',
    'mintea:///auth/callback?flow=signup&code=example',
    'mintea://reset-password?flow=recovery&code=example',
    'mintea://family/accept?token=example',
    'mintea://transactions?q=coffee',
    'mintea://account/example',
    'mintea://preview?section=review&entry=2',
    'mintea:///preview?section=budget&limit=Groceries',
  ]) {
    cachedLaunchUrl = url;
    assert.equal(route(url), url);
    assert.equal(route('mintea:///', true), url);
    assert.equal(route('mintea:///'), 'mintea:///');
  }
  platform = 'ios';
  assert.equal(route('mintea:///', true), 'mintea:///');
  platform = 'android';
  cachedLaunchUrl = null;
  assert.equal(route('mintea:///', true), 'mintea:///');
  const nativeCallback = 'mintea:///auth/native-callback?flow=oauth&attempt=fixture&code=fixture';
  assert.equal(route(nativeCallback), null);
  assert.equal(route('/auth/native-callback#code=fixture'), null);
  cachedLaunchUrl = nativeCallback;
  assert.equal(route('mintea:///', true), null);

  assert.equal(route('mintea://auth/email-change?code=fixture#type=email_change'), '/auth/email-change');
  assert.equal(route('/auth/email-change#message=fixture'), '/auth/email-change');

  assert.equal(route('mintea://billing'), '/bills');
  assert.equal(route('mintea:///billing/'), '/bills');
  assert.equal(route('mintea://quick-action/unknown'), null);
  assert.equal(inbox.getSnapshot(), null);
  assert.equal(route('mintea:///quick-action/bills'), null);
  assert.equal(inbox.getSnapshot().action, 'bills');
  assert.equal(route('mintea://quick-action/activity', true), null);
  assert.equal(inbox.getSnapshot().action, 'bills');
});
