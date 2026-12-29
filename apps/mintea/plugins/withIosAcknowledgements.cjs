const { existsSync, mkdirSync, readFileSync, writeFileSync } = require('node:fs');
const { join } = require('node:path');
const { default: plist } = require('@expo/plist');
const { IOSConfig, withPodfile, withXcodeProject } = require('expo/config-plugins');

const pane = { Type: 'PSChildPaneSpecifier', Title: 'Acknowledgements', File: 'MinteaPods' };

function projectName(mod) {
  const name = IOSConfig.XcodeUtils.getProjectName(mod.modRequest.projectRoot);
  if (!/^[A-Za-z0-9_]+$/.test(name)) throw new Error('Review the iOS target name for CocoaPods acknowledgements.');
  return name;
}

module.exports = function withIosAcknowledgements(config) {
  config = withXcodeProject(config, (mod) => {
    if (mod.modRequest.introspect) return mod;
    const name = projectName(mod);
    const relative = join(name, 'Settings.bundle');
    const project = mod.modResults;
    const host = project.getFirstTarget().uuid;
    const bundles = project.pbxResourcesBuildPhaseObj(host).files.map(({ value }) => {
      const file = project.pbxBuildFileSection()[value];
      return project.pbxFileReferenceSection()[file.fileRef]?.path?.replaceAll('"', '');
    }).filter((file) => /(^|\/)Settings\.bundle$/.test(file));
    if (bundles.length > 1 || (bundles.length ? bundles[0] !== relative : project.hasFile(relative))) {
      throw new Error('Review the existing iOS Settings bundle before adding acknowledgements.');
    }
    const folder = join(mod.modRequest.platformProjectRoot, relative);
    const root = join(folder, 'Root.plist');
    const settings = existsSync(root) ? plist.parse(readFileSync(root, 'utf8')) : {};
    const entries = (settings.PreferenceSpecifiers ??= []);
    const matches = entries.filter((item) => item.File === pane.File || item.File === pane.File + '.plist');
    if (matches.length === 0 && !existsSync(join(folder, pane.File + '.plist'))) {
      entries.push(pane);
      mkdirSync(folder, { recursive: true });
      writeFileSync(root, plist.build(settings));
    } else if (matches.length !== 1 || matches[0].Type !== pane.Type || matches[0].Title !== pane.Title ||
               matches[0].File !== pane.File) {
      throw new Error('Review the existing MinteaPods pane before packaging iOS acknowledgements.');
    }
    if (!bundles.length) {
      IOSConfig.XcodeUtils.addResourceFileToGroup({
        project, groupName: name, filepath: relative, isBuildFile: true, targetUuid: host,
      });
      // node-xcode otherwise serializes unset fields as the literal "undefined".
      const reference = project.hasFile(relative);
      if (!reference) throw new Error('Could not register the iOS Settings bundle.');
      for (const key of Object.keys(reference)) {
        if (reference[key] === undefined) delete reference[key];
      }
    }
    return mod;
  });

  // CocoaPods writes the notices after Expo prebuild. Copy the complete
  // generated child pane before Xcode packages the app's Settings bundle.
  return withPodfile(config, (mod) => {
    if (mod.modRequest.introspect) return mod;
    const name = projectName(mod);
    const hook = `post_integrate do |installer|
  source = installer.sandbox.root.join('Target Support Files/Pods-${name}/Pods-${name}-acknowledgements.plist')
  FileUtils.cp(source, File.join(__dir__, '${name}/Settings.bundle/${pane.File}.plist'))
end`;
    const { contents } = mod.modResults;
    if (!contents.includes(hook)) {
      if (/^\s*post_integrate\b/m.test(contents)) throw new Error('Merge the CocoaPods post_integrate hooks.');
      mod.modResults.contents = contents.trimEnd() + '\n\n' + hook + '\n';
    }
    return mod;
  });
};
