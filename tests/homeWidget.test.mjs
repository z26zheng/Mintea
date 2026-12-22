import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import xcode from 'xcode';
import shortcuts from '../apps/mintea/plugins/withHomeShortcuts.cjs';
import widget from '../apps/mintea/plugins/withHomeWidget.cjs';
import { createHomeShortcutInbox } from '../apps/mintea/lib/homeShortcuts.ts';

const require = createRequire(import.meta.url);
const { AndroidConfig } = require('expo/config-plugins');
const template = require.resolve('expo/template.tgz');
const config = () => widget({
  scheme: 'mintea',
  version: '0.1.2',
  ios: { bundleIdentifier: 'com.mintea.app', buildNumber: '17', supportsTablet: true },
  android: { package: 'com.mintea.app' },
});

async function tempProject(t) {
  const directory = await mkdtemp(join(tmpdir(), 'mintea-widget-test-'));
  t.after(() => rm(directory, { force: true, recursive: true }));
  return directory;
}

function fromTemplate(file) {
  return execFileSync('tar', ['-xOf', template, `package/${file}`], { encoding: 'utf8' });
}

function verifyWidgetLinks(contents) {
  const urls = [...contents.matchAll(/"(mintea:\/\/quick-action\/[^"\s]+)"/g)].map(([, url]) => url);
  assert.equal(urls.length, 3);
  const inbox = createHomeShortcutInbox();
  assert.deepEqual(urls.map((url) => {
    inbox.receive(url);
    assert.ok(inbox.getSnapshot());
    return inbox.getSnapshot().action;
  }), shortcuts.actions.map(({ id }) => id));
}

test('iOS generates one embedded WidgetKit target with only a static source and mark', async (t) => {
  const platformProjectRoot = await tempProject(t);
  const projectFile = join(platformProjectRoot, 'project.pbxproj');
  await writeFile(projectFile, fromTemplate('ios/HelloWorld.xcodeproj/project.pbxproj'));
  const initialProject = xcode.project(projectFile).parseSync();
  const original = initialProject.writeSync();
  const conf = config();
  const apply = (modResults, introspect) => conf.mods.ios.xcodeproj({
    ...conf, modRequest: { platformProjectRoot, introspect }, modResults,
  });
  const widgetPath = join(platformProjectRoot, 'MinteaWidgets');
  const swiftPath = join(widgetPath, 'MinteaWidget.swift');

  await apply(initialProject, true);
  assert.equal(initialProject.writeSync(), original);
  await assert.rejects(readFile(swiftPath), { code: 'ENOENT' });
  await apply(initialProject, false);
  const generated = initialProject.writeSync();
  await writeFile(projectFile, generated);
  const project = xcode.project(projectFile).parseSync();
  await apply(project, false);
  assert.equal(project.writeSync(), generated);

  const widgetTarget = project.getTarget('com.apple.product-type.app-extension');
  const { firstTarget: host } = project.getFirstTarget();
  const dependencies = project.getPBXObject('PBXTargetDependency');
  assert.deepEqual(host.dependencies.map(({ value }) => dependencies[value].target), [widgetTarget.uuid]);
  const copies = project.getPBXObject('PBXCopyFilesBuildPhase');
  const embedPhase = copies[host.buildPhases.find(({ comment }) => comment === 'Embed App Extensions').value];
  assert.equal(Number(embedPhase.dstSubfolderSpec), 13);

  const files = project.pbxFileReferenceSection();
  const buildFiles = project.pbxBuildFileSection();
  const phasePaths = (phase) => phase.files.map(({ value }) => files[buildFiles[value].fileRef].path);
  assert.deepEqual(phasePaths(embedPhase), ['"MinteaWidgets.appex"']);
  const { target } = widgetTarget;
  assert.deepEqual(phasePaths(project.pbxSourcesBuildPhaseObj(widgetTarget.uuid)), ['"MinteaWidgets/MinteaWidget.swift"']);
  assert.deepEqual(phasePaths(project.pbxResourcesBuildPhaseObj(widgetTarget.uuid)), ['"MinteaWidgets/MinteaWidgetMark.png"']);
  const extensionConfigurations = project.pbxXCConfigurationList()[target.buildConfigurationList];
  for (const { value } of extensionConfigurations.buildConfigurations) {
    const settings = project.pbxXCBuildConfigurationSection()[value].buildSettings;
    assert.equal(settings.PRODUCT_BUNDLE_IDENTIFIER, 'com.mintea.app.widgets');
    assert.equal(settings.MARKETING_VERSION, '0.1.2');
    assert.equal(settings.CURRENT_PROJECT_VERSION, '17');
    assert.equal(settings.APPLICATION_EXTENSION_API_ONLY, 'YES');
    assert.equal(settings.CODE_SIGN_ENTITLEMENTS, undefined);
  }
  assert.deepEqual(conf.extra.eas.build.experimental.ios.appExtensions, [{
    targetName: 'MinteaWidgets', bundleIdentifier: 'com.mintea.app.widgets',
  }]);

  const swift = await readFile(swiftPath, 'utf8');
  assert.match(swift, /supportedFamilies\(\[\.systemSmall, \.systemMedium\]\)/);
  assert.match(swift, /policy: \.never/);
  assert.match(swift, /Link\(destination: shortcut\.url\)/);
  assert.match(swift, /widgetURL\(family == \.systemSmall \? Shortcut\.all\[0\]\.url : nil\)/);
  assert.doesNotMatch(swift, /URLSession|UserDefaults|FileManager|Security|os_log/);
  assert.match(await readFile(join(widgetPath, 'Info.plist'), 'utf8'), /com\.apple\.widgetkit-extension/);
  verifyWidgetLinks(swift);
  for (const { title } of shortcuts.actions) assert.ok(swift.includes(`label: "${title}"`));
});

test('Android generates one private home receiver with three immutable, task-preserving links', async (t) => {
  const platformProjectRoot = await tempProject(t);
  const manifestFile = join(platformProjectRoot, 'AndroidManifest.xml');
  await writeFile(manifestFile, fromTemplate('android/app/src/main/AndroidManifest.xml'));
  const manifest = await AndroidConfig.Manifest.readAndroidManifestAsync(manifestFile);
  const conf = config();
  const apply = (introspect) => conf.mods.android.manifest({
    ...conf, modRequest: { platformProjectRoot, introspect }, modResults: manifest,
  });
  const source = join(platformProjectRoot, 'app/src/main');
  const providerPath = join(source, 'res/xml/mintea_widget_info.xml');
  const originalLauncher = structuredClone(AndroidConfig.Manifest.getRunnableActivity(manifest));
  const originalPermissions = structuredClone(manifest.manifest['uses-permission']);

  await apply(true);
  await assert.rejects(readFile(providerPath), { code: 'ENOENT' });
  await apply(false);
  const snapshot = structuredClone(manifest);
  await apply(false);
  assert.deepEqual(manifest, snapshot);
  assert.deepEqual(AndroidConfig.Manifest.getRunnableActivity(manifest), originalLauncher);
  assert.deepEqual(manifest.manifest['uses-permission'], originalPermissions);

  const receivers = manifest.manifest.application[0].receiver.filter(({ $ }) => $['android:name'].endsWith('.MinteaHomeWidget'));
  assert.equal(receivers.length, 1);
  const [receiver] = receivers;
  assert.equal(receiver.$['android:exported'], 'false');
  assert.equal(receiver['meta-data'][0].$['android:resource'], '@xml/mintea_widget_info');
  assert.equal(receiver['intent-filter'][0].action[0].$['android:name'], 'android.appwidget.action.APPWIDGET_UPDATE');
  const provider = await readFile(providerPath, 'utf8');
  assert.match(provider, /android:widgetCategory="home_screen"/);
  assert.match(provider, /android:updatePeriodMillis="0"/);
  assert.match(provider, /android:initialLayout="@layout\/mintea_home_widget"/);

  const java = await readFile(join(source, 'java/com/mintea/app/MinteaHomeWidget.java'), 'utf8');
  assert.match(java, /setClassName\(context, "com\.mintea\.app\.MainActivity"\)/);
  assert.match(java, /PendingIntent\.FLAG_IMMUTABLE/);
  assert.match(java, /Intent\.FLAG_ACTIVITY_NEW_TASK \| Intent\.FLAG_ACTIVITY_SINGLE_TOP/);
  assert.doesNotMatch(java, /FLAG_ACTIVITY_CLEAR|putExtra|SharedPreferences|HttpURLConnection|Log\./);
  verifyWidgetLinks(java);

  const layout = await readFile(join(source, 'res/layout/mintea_home_widget.xml'), 'utf8');
  const strings = await readFile(join(source, 'res/values/mintea_widget_strings.xml'), 'utf8');
  for (const { id, title } of shortcuts.actions) {
    const resource = `mintea_widget_${id.replaceAll('-', '_')}`;
    assert.ok(java.includes(`R.id.${resource}`));
    assert.ok(layout.includes(`@+id/${resource}`));
    assert.ok(layout.includes(`android:text="@string/${resource}"`));
    assert.ok(strings.includes(`<string name="${resource}">${title}</string>`));
  }
});
