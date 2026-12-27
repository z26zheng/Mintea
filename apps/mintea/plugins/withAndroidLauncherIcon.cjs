const { mkdir, writeFile } = require('node:fs/promises');
const path = require('node:path');
const { AndroidConfig, withAndroidManifest } = require('expo/config-plugins');

const { leaf, monogram } = require('../assets/mintea-mark.json');

const header = '<?xml version="1.0" encoding="utf-8"?>';
const namespace = 'xmlns:android="http://schemas.android.com/apk/res/android"';

function vector(monochrome) {
  const paths = [monogram, leaf].map(({ path, color, width }) =>
    `    <path android:pathData="${path}" android:fillColor="#00000000"
        android:strokeColor="${monochrome ? '#FFFFFF' : color}" android:strokeWidth="${width}"
        android:strokeLineCap="round" android:strokeLineJoin="round" />`).join('\n');
  // Center the ink bounds at (54, 54). Both stroked shapes fit inside Android's 66dp circle.
  return `${header}
<vector ${namespace} android:width="108dp" android:height="108dp"
    android:viewportWidth="108" android:viewportHeight="108">
  <group android:pivotX="33" android:pivotY="27" android:translateX="21" android:translateY="27"
      android:scaleX="1.1" android:scaleY="1.1">
${paths}
  </group>
</vector>
`;
}

function adaptiveIcon(themed) {
  return [
    header,
    `<adaptive-icon ${namespace}>`,
    '  <background android:drawable="@color/iconBackground" />',
    '  <foreground android:drawable="@drawable/ic_launcher_foreground" />',
    ...(themed ? ['  <monochrome android:drawable="@drawable/ic_launcher_monochrome" />'] : []),
    '</adaptive-icon>',
    '',
  ].join('\n');
}

module.exports = function withAndroidLauncherIcon(config) {
  return withAndroidManifest(config, async (mod) => {
    const application = AndroidConfig.Manifest.getMainApplicationOrThrow(mod.modResults);
    application.$['android:icon'] = '@mipmap/ic_launcher';
    application.$['android:roundIcon'] = '@mipmap/ic_launcher_round';

    if (mod.modRequest.introspect) return mod;
    const resources = path.join(mod.modRequest.platformProjectRoot, 'app', 'src', 'main', 'res');
    const files = {
      'drawable/ic_launcher_foreground.xml': vector(false),
      'drawable/ic_launcher_monochrome.xml': vector(true),
      'mipmap-anydpi-v26/ic_launcher.xml': adaptiveIcon(false),
      'mipmap-anydpi-v26/ic_launcher_round.xml': adaptiveIcon(false),
      'mipmap-anydpi-v33/ic_launcher.xml': adaptiveIcon(true),
      'mipmap-anydpi-v33/ic_launcher_round.xml': adaptiveIcon(true),
    };
    // Expo's raster icon generation runs in a dangerous mod, before the manifest mod.
    await Promise.all(Object.entries(files).map(async ([name, contents]) => {
      const file = path.join(resources, name);
      await mkdir(path.dirname(file), { recursive: true });
      await writeFile(file, contents, 'utf8');
    }));
    return mod;
  });
};
