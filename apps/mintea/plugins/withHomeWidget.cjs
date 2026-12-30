const { copyFile, mkdir, readFile, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { AndroidConfig, withAndroidManifest, withXcodeProject } = require('expo/config-plugins');
const { actions } = require('./withHomeShortcuts.cjs');
const palette = require('../lib/palette.json');

const templates = path.join(__dirname, 'homeWidget');
const mark = path.join(__dirname, '..', 'assets', 'favicon.png');
const iosTargetName = 'MinteaWidgets';
const androidClassName = 'MinteaHomeWidget';
const actionsSlot = '__MINTEA_WIDGET_ACTIONS__';
const widgetColors = { panel: palette.ink[900], tile: palette.ink[800], mint: palette.mint[200] };
const symbols = { 'add-transaction': 'plus', activity: 'list.bullet', bills: 'calendar' };
const route = (scheme, id) => `${scheme}://quick-action/${id}`;
const resourceName = (id) => `mintea_widget_${id.replaceAll('-', '_')}`;
const xmlHeader = '<?xml version="1.0" encoding="utf-8"?>';
const xmlNamespace = 'xmlns:android="http://schemas.android.com/apk/res/android"';

function addAndroidWidgetReceiver(manifest, packageName) {
  const launcher = AndroidConfig.Manifest.getRunnableActivity(manifest);
  if (!launcher) throw new Error('Mintea widgets require the Android launcher activity.');

  const [application] = manifest.manifest.application;
  const name = `${packageName}.${androidClassName}`;
  const receivers = (application.receiver ??= []);
  if (!receivers.some(({ $ }) => $['android:name'] === name)) {
    receivers.push({
      $: {
        'android:name': name,
        'android:exported': 'false',
        'android:label': '@string/mintea_widget_name',
      },
      'intent-filter': [{ action: [{ $: { 'android:name': 'android.appwidget.action.APPWIDGET_UPDATE' } }] }],
      'meta-data': [{ $: {
        'android:name': 'android.appwidget.provider',
        'android:resource': '@xml/mintea_widget_info',
      } }],
    });
  }

  const activityName = launcher.$['android:name'];
  return activityName.startsWith('.') ? packageName + activityName : activityName;
}

function androidActionTile(id) {
  const resource = resourceName(id);
  const primary = id === 'add-transaction';
  // The inner group takes only the space it needs. On short widgets its
  // weighted icon can give up height before the label is clipped.
  return `    <LinearLayout
        android:id="@+id/${resource}"
        android:layout_width="0dp"
        android:layout_height="match_parent"
        android:layout_weight="1"
        android:layout_marginHorizontal="2dp"
        android:background="@drawable/${primary ? 'mintea_widget_tile_primary' : 'mintea_widget_tile'}"
        android:clickable="true"
        android:contentDescription="@string/${resource}"
        android:focusable="true"
        android:gravity="center"
        android:orientation="vertical"
        android:paddingHorizontal="2dp"
        android:paddingVertical="3dp">
      <LinearLayout
          android:layout_width="match_parent"
          android:layout_height="wrap_content"
          android:gravity="center_horizontal"
          android:importantForAccessibility="noHideDescendants"
          android:orientation="vertical">
        <ImageView
            android:layout_width="18dp"
            android:layout_height="18dp"
            android:layout_marginBottom="4dp"
            android:layout_weight="1"
            android:scaleType="centerInside"
            android:src="@drawable/${resource}" />
        <TextView
            android:layout_width="match_parent"
            android:layout_height="wrap_content"
            android:gravity="center"
            android:includeFontPadding="false"
            android:maxLines="2"
            android:text="@string/${primary ? 'mintea_widget_add_label' : resource}"
            android:textColor="@android:color/white"
            android:textSize="12sp"
            android:textStyle="bold" />
      </LinearLayout>
    </LinearLayout>`;
}

function roundedDrawable(color, radius) {
  return `${xmlHeader}
<shape ${xmlNamespace} android:shape="rectangle">
  <solid android:color="${color}" />
  <corners android:radius="${radius}" />
</shape>
`;
}

async function writeAndroidWidget(source, { packageName, activity, scheme }) {
  const folder = path.join(templates, 'android');
  const layoutPath = path.join(folder, 'mintea_home_widget.xml');
  const [layout, java] = await Promise.all([
    readFile(layoutPath, 'utf8'),
    readFile(path.join(folder, `${androidClassName}.java`), 'utf8'),
  ]);
  const drawables = Object.fromEntries(actions.map(({ id, vector }) => [
    `res/drawable/${resourceName(id)}.xml`,
    `${xmlHeader}
<vector ${xmlNamespace} android:width="18dp" android:height="18dp" android:viewportWidth="24" android:viewportHeight="24">
  <path android:fillColor="${widgetColors.mint}" android:fillType="evenOdd" android:pathData="${vector}" />
</vector>
`,
  ]));
  const labels = actions.map(({ id, title }) => `  <string name="${resourceName(id)}">${title}</string>`);
  const files = {
    ...drawables,
    'res/drawable/mintea_widget_panel.xml': roundedDrawable(widgetColors.panel, '24dp'),
    'res/drawable-v31/mintea_widget_panel.xml': roundedDrawable(widgetColors.panel, '@android:dimen/system_app_widget_background_radius'),
    'res/drawable/mintea_widget_tile.xml': roundedDrawable(widgetColors.tile, '12dp'),
    'res/drawable/mintea_widget_tile_primary.xml': roundedDrawable(palette.mint[800], '12dp'),
    'res/drawable/mintea_widget_brand_icon.xml': `${xmlHeader}
<layer-list ${xmlNamespace}>
  <item android:width="20dp" android:height="20dp" android:drawable="@drawable/mintea_widget_mark" />
</layer-list>
`,
    'res/layout/mintea_home_widget.xml': layout.replace(actionsSlot, actions.map(({ id }) => androidActionTile(id)).join('\n')),
    'res/values/mintea_widget_strings.xml': `${xmlHeader}
<resources>
  <string name="mintea_widget_brand">Mintea</string>
  <string name="mintea_widget_name">Mintea shortcuts</string>
  <string name="mintea_widget_description">Open Add transaction, Activity, or Bills.</string>
  <string name="mintea_widget_add_label">Add</string>
${labels.join('\n')}
</resources>
`,
    [path.join('java', ...packageName.split('.'), `${androidClassName}.java`)]: java
      .replace('__MINTEA_PACKAGE__', packageName)
      .replace('__MINTEA_ACTIVITY__', activity)
      .replace(actionsSlot, actions.map(({ id }) =>
        `    bind(views, context, R.id.${resourceName(id)}, "${route(scheme, id)}");`).join('\n')),
  };
  for (const [name, contents] of Object.entries(files)) {
    const file = path.join(source, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, contents, 'utf8');
  }
  await mkdir(path.join(source, 'res', 'xml'), { recursive: true });
  await mkdir(path.join(source, 'res', 'drawable-nodpi'), { recursive: true });
  await copyFile(path.join(folder, 'mintea_widget_info.xml'), path.join(source, 'res', 'xml', 'mintea_widget_info.xml'));
  await copyFile(mark, path.join(source, 'res', 'drawable-nodpi', 'mintea_widget_mark.png'));
}

function addIosTarget(project) {
  const { uuid: hostId, firstTarget: host } = project.getFirstTarget();
  if (host.productType !== '"com.apple.product-type.application"') {
    throw new Error('Mintea widgets require the first Xcode target to be the app.');
  }

  // Use the host's configuration names so local and EAS schemes build the
  // same extension, including any custom configurations added to the project.
  const configurationLists = project.pbxXCConfigurationList();
  const configurations = project.pbxXCBuildConfigurationSection();
  const hostConfigurations = configurationLists[host.buildConfigurationList];
  const targetConfigs = hostConfigurations.buildConfigurations.map(({ value }) => ({
    name: configurations[value].name,
    isa: 'XCBuildConfiguration',
    buildSettings: {},
  }));
  const { uuid: configId } = project.addXCConfigurationList(targetConfigs, hostConfigurations.defaultConfigurationName,
    `Build configuration list for PBXNativeTarget "${iosTargetName}"`);

  const product = project.addProductFile(iosTargetName, { explicitFileType: '"wrapper.app-extension"' });
  product.group = 'Embed App Extensions';
  product.settings = { ATTRIBUTES: ['RemoveHeadersOnCopy'] };
  project.addToPbxBuildFileSection(product);
  const targetId = project.generateUuid();
  const target = {
    isa: 'PBXNativeTarget',
    name: iosTargetName,
    productName: iosTargetName,
    productReference: product.fileRef,
    productReference_comment: product.basename,
    productType: '"com.apple.product-type.app-extension"',
    buildConfigurationList: configId,
    buildPhases: [],
    buildRules: [],
    dependencies: [],
  };
  project.addToPbxNativeTargetSection({ uuid: targetId, pbxNativeTarget: target });
  project.addToPbxProjectSection({ uuid: targetId, pbxNativeTarget: target });

  const { firstProject } = project.getFirstProject();
  project.addBuildPhase([], 'PBXSourcesBuildPhase', 'Sources', targetId);
  project.addBuildPhase([], 'PBXResourcesBuildPhase', 'Resources', targetId);
  const swift = project.addSourceFile(`${iosTargetName}/MinteaWidget.swift`, { target: targetId }, firstProject.mainGroup);
  const icon = project.addResourceFile(`${iosTargetName}/MinteaWidgetMark.png`, { target: targetId, lastKnownFileType: 'image.png' }, firstProject.mainGroup);
  const plist = project.addFile(`${iosTargetName}/Info.plist`, firstProject.mainGroup);
  // node-xcode's writer emits undefined reference fields as literal strings.
  const references = project.pbxFileReferenceSection();
  for (const { fileRef } of [product, swift, icon, plist]) {
    const reference = references[fileRef];
    for (const key of Object.keys(reference)) {
      if (reference[key] === undefined) delete reference[key];
    }
  }

  const { buildPhase } = project.addBuildPhase([], 'PBXCopyFilesBuildPhase', product.group, hostId, 'app_extension');
  buildPhase.files.push({ value: product.uuid, comment: `${product.basename} in ${product.group}` });
  // node-xcode only adds dependencies if both sections already exist.
  project.hash.project.objects.PBXTargetDependency ??= {};
  project.hash.project.objects.PBXContainerItemProxy ??= {};
  project.addTargetDependency(hostId, [targetId]);
  return target;
}

function configureIosTarget(project, config, bundleIdentifier) {
  const targets = Object.values(project.pbxNativeTargetSection());
  const target = targets.find((candidate) => candidate.name?.replaceAll('"', '') === iosTargetName) ?? addIosTarget(project);
  const { buildConfigurations } = project.pbxXCConfigurationList()[target.buildConfigurationList];
  const configurations = project.pbxXCBuildConfigurationSection();
  for (const { value } of buildConfigurations) {
    Object.assign(configurations[value].buildSettings, {
      APPLICATION_EXTENSION_API_ONLY: 'YES',
      CURRENT_PROJECT_VERSION: config.ios.buildNumber ?? '1',
      INFOPLIST_FILE: `${iosTargetName}/Info.plist`,
      IPHONEOS_DEPLOYMENT_TARGET: '16.4',
      LD_RUNPATH_SEARCH_PATHS: '"$(inherited) @executable_path/Frameworks @executable_path/../../Frameworks"',
      MARKETING_VERSION: config.version ?? '1.0.0',
      PRODUCT_BUNDLE_IDENTIFIER: bundleIdentifier,
      PRODUCT_NAME: iosTargetName,
      SKIP_INSTALL: 'YES',
      SWIFT_VERSION: '5.0',
      TARGETED_DEVICE_FAMILY: config.ios.supportsTablet ? '"1,2"' : '1',
    });
  }
}

// Embed the same RGB values as Android without loading app resources at runtime.
function swiftColor([name, hex]) {
  if (!/^#[0-9a-f]{6}$/i.test(hex)) throw new Error(`Invalid Mintea widget color for ${name}.`);
  const [r, g, b] = Buffer.from(hex.slice(1), 'hex');
  return `  private let ${name} = Color(red: ${r} / 255, green: ${g} / 255, blue: ${b} / 255)`;
}

async function writeIosWidget(projectRoot, scheme) {
  const widgetRoot = path.join(projectRoot, iosTargetName);
  const folder = path.join(templates, 'ios');
  const swift = await readFile(path.join(folder, 'MinteaWidget.swift'), 'utf8');
  const shortcutEntries = actions.map(({ id, title }) =>
    `    Self(id: "${id}", label: ${JSON.stringify(title)}, symbol: "${symbols[id]}", url: URL(string: "${route(scheme, id)}")!),`);
  await mkdir(widgetRoot, { recursive: true });
  const contents = swift.replace(actionsSlot, shortcutEntries.join('\n'))
    .replace('__MINTEA_WIDGET_COLORS__', Object.entries(widgetColors).map(swiftColor).join('\n'));
  await writeFile(path.join(widgetRoot, 'MinteaWidget.swift'), contents, 'utf8');
  await copyFile(path.join(folder, 'Info.plist'), path.join(widgetRoot, 'Info.plist'));
  await copyFile(mark, path.join(widgetRoot, 'MinteaWidgetMark.png'));
}

function withHomeWidget(config) {
  const { scheme, ios, android } = config;
  const packageName = android?.package;
  if (scheme !== 'mintea' || !ios?.bundleIdentifier || !packageName ||
      !/^[a-zA-Z_][a-zA-Z0-9_]*(?:\.[a-zA-Z_][a-zA-Z0-9_]*)+$/.test(packageName)) {
    throw new Error('Mintea widgets require the mintea scheme, an iOS bundle identifier, and a valid Android package.');
  }

  const bundleIdentifier = `${ios.bundleIdentifier}.widgets`;
  const extra = (config.extra ??= {});
  const eas = (extra.eas ??= {});
  const build = (eas.build ??= {});
  const experimental = (build.experimental ??= {});
  const easIos = (experimental.ios ??= {});
  const extensions = (easIos.appExtensions ??= []);
  if (!extensions.some((extension) => extension.targetName === iosTargetName)) {
    extensions.push({ targetName: iosTargetName, bundleIdentifier });
  }

  config = withXcodeProject(config, async (mod) => {
    if (!mod.modRequest.introspect) {
      configureIosTarget(mod.modResults, mod, bundleIdentifier);
      await writeIosWidget(mod.modRequest.platformProjectRoot, scheme);
    }
    return mod;
  });

  return withAndroidManifest(config, async (mod) => {
    const activity = addAndroidWidgetReceiver(mod.modResults, packageName);
    if (!mod.modRequest.introspect) {
      const source = path.join(mod.modRequest.platformProjectRoot, 'app', 'src', 'main');
      await writeAndroidWidget(source, { packageName, activity, scheme });
    }
    return mod;
  });
}

module.exports = withHomeWidget;
