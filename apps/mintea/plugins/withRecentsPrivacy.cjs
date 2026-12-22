const { withMainActivity } = require('expo/config-plugins');
const { mergeContents } = require('@expo/config-plugins/build/utils/generateCode');

// Android 13 can suppress Recents previews independently of screenshots.
// Configure it before the first JS scene, even during login and user changes.
function protectRecents(contents) {
  return mergeContents({
    src: contents,
    tag: 'mintea-recents-privacy',
    comment: '    //',
    anchor: /super\.onCreate\(null\)/,
    offset: 1,
    newSrc: '    if (android.os.Build.VERSION.SDK_INT >= 33) setRecentsScreenshotEnabled(false)',
  }).contents;
}

module.exports = (config) => withMainActivity(config, (result) => {
  if (result.modResults.language !== 'kt') throw new Error('Mintea expects Expo’s Kotlin MainActivity.');
  result.modResults.contents = protectRecents(result.modResults.contents);
  return result;
});
module.exports.protectRecents = protectRecents;
