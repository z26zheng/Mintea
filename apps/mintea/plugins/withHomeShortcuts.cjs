const { mkdir, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { AndroidConfig, withAndroidManifest, withAppDelegate, withInfoPlist } = require('expo/config-plugins');

const actions = [
  { id: 'add-transaction', title: 'Add transaction', icon: 'Compose', vector: 'M11,4h2v7h7v2h-7v7h-2v-7h-7v-2h7z' },
  { id: 'activity', title: 'Activity', icon: 'Search', vector: 'M10,3a7,7 0,1 0,4.9,12l5,5 1.4,-1.4 -5,-5A7,7 0,0 0,10 3zM10,5a5,5 0,1 1,0 10a5,5 0,1 1,0 -10z' },
  { id: 'bills', title: 'Bills', icon: 'Date', vector: 'M5,4h2v2h10v-2h2v2h2v15h-18v-15h2zM5,10v9h14v-9zM7,12h3v2h-3zM12,12h5v2h-5zM7,16h10v1h-10z' },
];
const shortcutResource = '@xml/mintea_shortcuts';
const shortcutActivity = 'MinteaHomeShortcutActivity';
const prefix = 'mintea.home.';
const begin = '  // BEGIN Mintea Home Screen shortcuts';
const end = '  // END Mintea Home Screen shortcuts';
const xml = '<?xml version="1.0" encoding="utf-8"?>';
const android = 'xmlns:android="http://schemas.android.com/apk/res/android"';
const resourceName = (id) => `mintea_shortcut_${id.replaceAll('-', '_')}`;
const escaped = (value) => value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');

function iosItems(existing = []) {
  if (!Array.isArray(existing)) throw new Error('UIApplicationShortcutItems must be an array.');
  return [
    ...existing.filter((item) => !item.UIApplicationShortcutItemType?.startsWith(prefix)),
    ...actions.map(({ id, title, icon }) => ({
      UIApplicationShortcutItemType: prefix + id,
      UIApplicationShortcutItemTitle: title,
      UIApplicationShortcutItemIconType: `UIApplicationShortcutIconType${icon}`,
    })),
  ];
}

function appDelegateWithShortcuts(contents, scheme) {
  if (contents.includes(begin) && contents.includes(end)) {
    contents = contents.slice(0, contents.indexOf(begin)) + contents.slice(contents.indexOf(end) + end.length).replace(/^\r?\n/, '');
  }
  const declaration = /^((?:public )?class AppDelegate: ExpoAppDelegate[^\n{]*\{\r?\n)/m;
  if (!declaration.test(contents)) throw new Error('Mintea shortcuts require the Expo Swift AppDelegate.');
  const cases = actions.map(({ id }) => `    case "${prefix + id}": action = "${id}"`).join('\n');
  const handler = `${begin}
#if os(iOS)
  override func application(
    _ application: UIApplication,
    performActionFor shortcutItem: UIApplicationShortcutItem,
    completionHandler: @escaping (Bool) -> Void
  ) {
    let action: String
    switch shortcutItem.type {
${cases}
    default:
      super.application(application, performActionFor: shortcutItem, completionHandler: completionHandler)
      return
    }

    guard let url = URL(string: "${scheme}://quick-action/\\(action)?event=\\(UUID().uuidString)") else {
      completionHandler(false)
      return
    }
    // Expo SDK 57 forwards both cold and warm scene actions here. The ordinary
    // URL callback also makes a cold action available in ExpoLinking's cache.
    _ = self.application(application, open: url, options: [:])
    completionHandler(true)
  }
#endif
${end}
`;
  return contents.replace(declaration, (line) => line + handler);
}

function addAndroidShortcutMetadata(manifest, packageName) {
  const activity = AndroidConfig.Manifest.getRunnableActivity(manifest);
  if (!activity) throw new Error('Mintea shortcuts require the Android launcher activity.');
  const metadata = (activity['meta-data'] ??= []);
  const existing = metadata.find(({ $ }) => $['android:name'] === 'android.app.shortcuts');
  if (existing && existing.$['android:resource'] !== shortcutResource) {
    throw new Error('The Android launcher already declares another shortcut resource.');
  }
  if (!existing) metadata.push({ $: { 'android:name': 'android.app.shortcuts', 'android:resource': shortcutResource } });

  const application = manifest.manifest.application[0];
  const name = `${packageName}.${shortcutActivity}`;
  const activities = (application.activity ??= []);
  if (!activities.some(({ $ }) => $['android:name'] === name)) {
    activities.push({ $: {
      'android:name': name,
      'android:exported': 'true',
      'android:excludeFromRecents': 'true',
      'android:taskAffinity': `${packageName}.home.shortcuts`,
      'android:theme': '@android:style/Theme.NoDisplay',
    } });
  }
  return activity.$['android:name'];
}

function androidResources({ packageName, scheme }) {
  const target = `${packageName}.${shortcutActivity}`;
  const shortcuts = actions.map(({ id }) => {
    const resource = resourceName(id);
    return `  <shortcut android:shortcutId="${id}" android:enabled="true" android:icon="@drawable/${resource}"
        android:shortcutShortLabel="@string/${resource}">
    <intent android:action="android.intent.action.VIEW" android:targetPackage="${packageName}"
        android:targetClass="${target}" android:data="${scheme}://quick-action/${id}" />
  </shortcut>`;
  });
  const labels = actions.map(({ id, title }) => `  <string name="${resourceName(id)}">${escaped(title)}</string>`);
  return {
    'xml/mintea_shortcuts.xml': [xml, `<shortcuts ${android}>`, ...shortcuts, '</shortcuts>', ''].join('\n'),
    'values/mintea_shortcut_labels.xml': [xml, '<resources>', ...labels, '</resources>', ''].join('\n'),
    ...Object.fromEntries(actions.map(({ id, vector }) => [
      `drawable/${resourceName(id)}.xml`,
      `${xml}
<vector ${android} android:width="48dp" android:height="48dp" android:viewportWidth="48" android:viewportHeight="48">
  <path android:fillColor="#0E5C4A" android:pathData="M24,0a24,24 0,1 1,0 48a24,24 0,1 1,0 -48z" />
  <group android:translateX="12" android:translateY="12">
    <path android:fillColor="#FFFFFF" android:fillType="evenOdd" android:pathData="${vector}" />
  </group>
</vector>
`,
    ])),
  };
}

function androidForwarder({ packageName, activityName, scheme }) {
  const mainActivity = activityName.startsWith('.') ? packageName + activityName : activityName;
  const paths = actions.map(({ id }) => `        "${scheme}://quick-action/${id}".equals(url)`).join(" ||\n");
  return `package ${packageName};

import android.app.Activity;
import android.content.Intent;
import android.net.Uri;
import android.os.Bundle;

public final class ${shortcutActivity} extends Activity {
  @Override
  protected void onCreate(Bundle savedInstanceState) {
    super.onCreate(savedInstanceState);
    try {
      Intent launch = getIntent();
      String url = launch.getDataString();
      if (!Intent.ACTION_VIEW.equals(launch.getAction()) || !(
${paths}
      )) return;

      // A static shortcut's first intent can clear its task. This activity
      // lives in its own task, then forwards without clearing Mintea's task.
      Intent forward = new Intent(Intent.ACTION_VIEW, Uri.parse(url))
        .setClassName(getPackageName(), "${mainActivity}")
        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK | Intent.FLAG_ACTIVITY_SINGLE_TOP);
      startActivity(forward);
    } finally {
      finish();
    }
  }
}
`;
}

function withHomeShortcuts(config) {
  const scheme = config.scheme;
  const packageName = config.android?.package;
  if (scheme !== 'mintea' || !packageName || !/^[a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)+$/.test(packageName)) {
    throw new Error('Mintea shortcuts require the mintea scheme and a valid Android package.');
  }
  config = withInfoPlist(config, (mod) => {
    mod.modResults.UIApplicationShortcutItems = iosItems(mod.modResults.UIApplicationShortcutItems);
    return mod;
  });
  config = withAppDelegate(config, (mod) => {
    if (mod.modResults.language !== 'swift') throw new Error('Mintea shortcuts require a Swift AppDelegate.');
    mod.modResults.contents = appDelegateWithShortcuts(mod.modResults.contents, scheme);
    return mod;
  });
  return withAndroidManifest(config, async (mod) => {
    const activityName = addAndroidShortcutMetadata(mod.modResults, packageName);
    if (!mod.modRequest.introspect) {
      const source = path.join(mod.modRequest.platformProjectRoot, 'app', 'src', 'main');
      const files = Object.entries(androidResources({ packageName, scheme }))
        .map(([name, contents]) => [path.join('res', name), contents]);
      files.push([
        path.join('java', ...packageName.split('.'), `${shortcutActivity}.java`),
        androidForwarder({ packageName, activityName, scheme }),
      ]);
      for (const [name, contents] of files) {
        const file = path.join(source, name);
        await mkdir(path.dirname(file), { recursive: true });
        await writeFile(file, contents, 'utf8');
      }
    }
    return mod;
  });
}

module.exports = Object.assign(withHomeShortcuts, {
  actions, iosItems, appDelegateWithShortcuts, addAndroidShortcutMetadata, androidResources, androidForwarder,
});
