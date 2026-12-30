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
import palette from '../apps/mintea/lib/palette.json' with { type: 'json' };
import { createHomeShortcutInbox } from '../apps/mintea/lib/homeShortcuts.ts';

const require = createRequire(import.meta.url);
const { AndroidConfig, XML } = require('expo/config-plugins');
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

function luminance(hex) {
  const rgb = hex.slice(1).match(/../g).map((pair) => {
    const value = Number.parseInt(pair, 16) / 255;
    return value <= 0.04045 ? value / 12.92 : ((value + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2];
}

function contrast(light, dark) {
  return (luminance(light) + 0.05) / (luminance(dark) + 0.05);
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
  assert.doesNotMatch(swift, /__MINTEA_WIDGET_/);
  for (const [name, color] of [['panel', palette.ink[900]], ['tile', palette.ink[800]], ['mint', palette.mint[200]]]) {
    const [r, g, b] = color.slice(1).match(/../g).map(channel => Number.parseInt(channel, 16));
    assert.ok(swift.includes(`let ${name} = Color(red: ${r} / 255, green: ${g} / 255, blue: ${b} / 255)`));
  }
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

  const readXml = (resource) => XML.readXMLAsync({ path: join(source, 'res', resource) });
  for (const folder of ['drawable', 'drawable-v31']) {
    const panel = await readXml(`${folder}/mintea_widget_panel.xml`);
    assert.equal(panel.shape.solid[0].$['android:color'], palette.ink[900]);
  }
  const layout = await readXml('layout/mintea_home_widget.xml');
  const strings = await readXml('values/mintea_widget_strings.xml');
  const labels = new Map(strings.resources.string.map(({ $, _ }) => [$.name, _]));
  const [row] = layout.LinearLayout.LinearLayout;
  assert.equal(row.$['android:orientation'], 'horizontal');
  assert.equal(row.LinearLayout.length, shortcuts.actions.length);
  const backgrounds = [];
  for (const [index, { id, title }] of shortcuts.actions.entries()) {
    const resource = `mintea_widget_${id.replaceAll('-', '_')}`;
    const tile = row.LinearLayout[index];
    assert.ok(java.includes(`R.id.${resource}`));
    assert.equal(tile.$['android:id'], `@+id/${resource}`);
    assert.equal(tile.$['android:layout_width'], '0dp');
    assert.equal(tile.$['android:layout_height'], 'match_parent');
    assert.equal(tile.$['android:layout_weight'], '1');
    assert.equal(tile.$['android:gravity'], 'center');
    assert.equal(tile.$['android:clickable'], 'true');
    assert.equal(tile.$['android:focusable'], 'true');
    assert.equal(tile.$['android:contentDescription'], `@string/${resource}`);
    assert.equal(labels.get(resource), title);

    const [group] = tile.LinearLayout;
    assert.equal(group.$['android:orientation'], 'vertical');
    assert.equal(group.$['android:layout_height'], 'wrap_content');
    assert.equal(group.$['android:importantForAccessibility'], 'noHideDescendants');
    const [icon] = group.ImageView;
    const [label] = group.TextView;
    assert.equal(icon.$['android:src'], `@drawable/${resource}`);
    assert.equal(icon.$['android:layout_weight'], '1');
    assert.equal(icon.$['android:layout_marginBottom'], '4dp');
    assert.equal(label.$['android:layout_height'], 'wrap_content');
    assert.equal(label.$['android:maxLines'], '2');
    assert.match(label.$['android:textSize'], /sp$/);
    assert.equal(label.$['android:textColor'], '@android:color/white');
    assert.equal(labels.get(label.$['android:text'].slice('@string/'.length)), id === 'add-transaction' ? 'Add' : title);

    const { shape } = await readXml(`${tile.$['android:background'].slice(1)}.xml`);
    const { vector } = await readXml(`drawable/${resource}.xml`);
    const background = shape.solid[0].$['android:color'];
    assert.equal(background, id === 'add-transaction' ? palette.mint[800] : palette.ink[800]);
    assert.equal(vector.path[0].$['android:fillColor'], palette.mint[200]);
    backgrounds.push(background);
    assert.ok(contrast('#FFFFFF', background) >= 4.5);
    assert.ok(contrast(vector.path[0].$['android:fillColor'], background) >= 3);
  }
  assert.notEqual(backgrounds[0], backgrounds[1]);
  assert.equal(backgrounds[1], backgrounds[2]);
});
