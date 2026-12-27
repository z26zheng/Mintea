import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import ts from 'typescript';

import { createHomeShortcutInbox, isHomeShortcutUrl } from '../apps/mintea/lib/homeShortcuts.ts';
import { isNativeOAuthPath } from '../apps/mintea/lib/nativeAuth.ts';
import * as signInEmail from '../apps/mintea/lib/signInEmailChange.ts';

const file = new URL('../apps/mintea/app/+native-intent.tsx', import.meta.url);
const source = await readFile(file, 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });

function routing(settings = {}) {
  const inbox = createHomeShortcutInbox();
  const modules = {
    'expo-constants': {
      __esModule: true,
      default: { expoConfig: { extra: { get plaidIosLink() { return settings.plaidIosLink; } } } },
    },
    'expo-linking': { getLinkingURL: () => settings.cachedLaunchUrl ?? null },
    'react-native': { Platform: { get OS() { return settings.platform ?? 'android'; } } },
    '../lib/homeShortcuts': { homeShortcutInbox: inbox, isHomeShortcutUrl },
    '../lib/nativeAuth': { isNativeOAuthPath },
    '../lib/signInEmailChange': signInEmail,
  };
  const exports = {};
  new Function('require', 'exports', outputText)((id) => modules[id], exports);
  const route = (path, initial = false) => exports.redirectSystemPath({ path, initial });
  return { inbox, route };
}

test('native launch routing keeps auth callbacks and ordinary links intact while queuing only known shortcuts', () => {
  const settings = {};
  const { inbox, route } = routing(settings);
  for (const url of [
    'mintea://auth/callback?flow=oauth&attempt=sample&code=example',
    'mintea://auth/callback?flow=signup&code=example',
    'mintea:///auth/callback?flow=signup&code=example',
    'mintea://reset-password?flow=recovery&code=example',
    'mintea:///reset-password?flow=recovery&code=example',
    'mintea://family/accept?token=example',
    'mintea://transactions?q=coffee',
    'mintea://account/example',
    'mintea://preview?section=review&entry=2',
    'mintea:///preview?section=budget&limit=Groceries',
  ]) {
    settings.cachedLaunchUrl = url;
    assert.equal(route(url), url);
    assert.equal(route('mintea:///', true), url);
    assert.equal(route('mintea:///'), 'mintea:///');
  }
  settings.platform = 'ios';
  assert.equal(route('mintea:///', true), 'mintea:///');
  settings.platform = 'android';
  settings.cachedLaunchUrl = null;
  assert.equal(route('mintea:///', true), 'mintea:///');
  const nativeCallback = 'mintea:///auth/native-callback?flow=oauth&attempt=fixture&code=fixture';
  assert.equal(route(nativeCallback), null);
  assert.equal(route('/auth/native-callback#code=fixture'), null);
  settings.cachedLaunchUrl = nativeCallback;
  assert.equal(route('mintea:///', true), null);

  assert.equal(route('mintea://auth/email-change?code=fixture#type=email_change'), '/auth/email-change');
  assert.equal(route('/auth/email-change#message=fixture'), '/auth/email-change');
  const expiredEmailChange = 'mintea://auth/email-change?code=fixture#error_code=otp_expired&error_description=Private';
  for (const platform of ['android', 'ios']) {
    settings.platform = platform;
    assert.equal(route(expiredEmailChange, true), '/auth/email-change?status=unavailable');
    assert.equal(route(expiredEmailChange), '/auth/email-change?status=unavailable');
  }
  settings.platform = 'android';
  settings.cachedLaunchUrl = expiredEmailChange;
  assert.equal(route('mintea:///', true), '/auth/email-change?status=unavailable');

  assert.equal(route('mintea://billing'), '/bills');
  assert.equal(route('mintea:///billing/'), '/bills');
  assert.equal(route('mintea://quick-action/unknown'), null);
  assert.equal(inbox.getSnapshot(), null);
  assert.equal(route('mintea:///quick-action/bills'), null);
  assert.equal(inbox.getSnapshot().action, 'bills');
  assert.equal(route('mintea://quick-action/activity', true), null);
  assert.equal(inbox.getSnapshot().action, 'bills');
});

test('iOS Plaid returns never reopen a route or forward callback data to the router', () => {
  const plaidIosLink = 'https://mintea.example.com/link/ios';
  const settings = { platform: 'ios', plaidIosLink };
  const { inbox, route } = routing(settings);
  for (const suffix of ['', '?oauth_state_id=fixture', '?oauth_state_id=fixture#other=fixture', '#fragment']) {
    const callback = plaidIosLink + suffix;
    assert.equal(route(callback), null);
    assert.equal(route(callback, true), '/link/oauth');
  }
  assert.equal(inbox.getSnapshot(), null);
  for (const url of [
    'https://other.example.com/link/ios?oauth_state_id=fixture',
    'https://mintea.example.com:443/link/ios?oauth_state_id=fixture',
    'https://mintea.example.com/link/ios/?oauth_state_id=fixture',
    'https://mintea.example.com/link/oauth?oauth_state_id=fixture',
    'mintea:///link/ios?oauth_state_id=fixture',
    'mintea:///auth/callback?flow=signup&code=fixture',
  ]) {
    assert.equal(route(url), url);
    assert.equal(route(url, true), url);
  }

  settings.platform = 'android';
  assert.equal(route(plaidIosLink, true), plaidIosLink);
  settings.platform = 'ios';
  settings.plaidIosLink = undefined;
  assert.equal(route(plaidIosLink, true), plaidIosLink);
  assert.equal(route(plaidIosLink), plaidIosLink);
});
