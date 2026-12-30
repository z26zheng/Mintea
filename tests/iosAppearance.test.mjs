import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import test from 'node:test';
import withHomeShortcuts from '../apps/mintea/plugins/withHomeShortcuts.cjs';
import withIosAppearance from '../apps/mintea/plugins/withIosAppearance.cjs';

const require = createRequire(import.meta.url);
const { expo } = require('../apps/mintea/app.json');
const template = execFileSync('tar', [
  '-xOf', require.resolve('expo/template.tgz'), 'package/ios/HelloWorld/AppDelegate.swift',
], { encoding: 'utf8' });

async function generate(contents, { language = 'swift', plugins = [withIosAppearance] } = {}) {
  const config = plugins.reduce((current, plugin) => plugin(current), structuredClone(expo));
  const mod = await config.mods.ios.appDelegate({
    ...config, modRequest: { introspect: false }, modResults: { language, contents },
  });
  return mod.modResults.contents;
}

test('the iOS System appearance hook leaves shortcuts and both URL callbacks intact', async () => {
  assert.equal(expo.userInterfaceStyle, 'automatic');
  assert.equal(expo.plugins.filter(plugin => plugin === './plugins/withIosAppearance.cjs').length, 1);
  const { mods } = withIosAppearance(structuredClone(expo));
  assert.deepEqual(Object.keys(mods), ['ios']);
  assert.deepEqual(Object.keys(mods.ios), ['appDelegate']);

  const plugins = [withIosAppearance, withHomeShortcuts];
  const once = await generate(template, { plugins });
  assert.equal(await generate(once, { plugins }), once);
  assert.equal(await generate(template, { plugins: [...plugins].reverse() }), once);
  assert.equal(once.match(/func applicationDidBecomeActive/g)?.length, 1);
  const old = await generate(template, { plugins: [withHomeShortcuts] });
  assert.equal(once.replace(/#if os\(iOS\)\n  (?:public )?override func applicationDidBecomeActive[^]*?#endif\n/, ''), old);
  assert.match(old, /performActionFor shortcutItem:/);
  assert.match(old, /RCTLinkingManager\.application\(app, open:/);
  assert.match(old, /RCTLinkingManager\.application\(application, continue:/);
});

test('on activation Expo goes first and only the current, active window may refresh React Native', async () => {
  const swift = await generate(template);
  const forward = swift.indexOf('super.applicationDidBecomeActive(application)');
  const deferred = swift.indexOf('DispatchQueue.main.async');
  const post = swift.indexOf('NotificationCenter.default.post(');
  assert.ok(forward > 0 && forward < deferred && deferred < post);
  const check = swift.slice(deferred, post);
  assert.match(check, /\[weak self, weak window\]/);
  assert.match(check, /self\?\.window === window/);
  assert.match(check, /window\.windowScene\?\.activationState == \.foregroundActive/);
  assert.match(check, /window\.overrideUserInterfaceStyle == \.unspecified/);
  assert.match(check, /let traits = window\.traitCollection/);
  assert.match(check, /traits\.userInterfaceStyle == \.light \|\| traits\.userInterfaceStyle == \.dark/);
  assert.match(swift.slice(post), /name: \.RCTUserInterfaceStyleDidChange,/);
  assert.match(swift.slice(post), /RCTUserInterfaceStyleDidChangeNotificationTraitCollectionKey: traits/);
  assert.doesNotMatch(swift, /overrideUserInterfaceStyle\s*=(?!=)|setColorScheme|asyncAfter/);
});

test('the hook supports the public Swift template and rejects unknown or competing delegates', async () => {
  const publicTemplate = template.replace(/^class AppDelegate:/m, 'public class AppDelegate:')
    .replace(/^  var window:/m, '  public var window:').replaceAll('\n', '\r\n');
  const generated = await generate(publicTemplate);
  assert.equal(await generate(generated), generated);
  assert.match(generated, /public override func applicationDidBecomeActive/);

  await assert.rejects(generate(template, { language: 'objc' }), /Expo Swift AppDelegate/);
  for (const incompatible of [
    template.replace('class AppDelegate:', 'class DifferentDelegate:'),
    template.replace('import React\n', ''),
    template.replace('var window: UIWindow?', 'var mainWindow: UIWindow?'),
    template.replace('var window: UIWindow?', '') + '\nclass Other {\n  var window: UIWindow?\n}',
  ]) await assert.rejects(generate(incompatible), /Expo Swift AppDelegate/);
  const conflict = template.replace('var window:', 'func applicationDidBecomeActive(_ app: UIApplication) {}\n  var window:');
  await assert.rejects(generate(conflict), /already handles applicationDidBecomeActive/);
});
