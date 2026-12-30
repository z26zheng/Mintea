module.exports = function (api) {
  api.cache(true);
  return {
    presets: [
      ['babel-preset-expo', { jsxImportSource: 'nativewind' }],
      'nativewind/babel',
    ],
    // Keep native compatibility changes out of the app's effects and web renderer.
    overrides: [{
      test: (file, { caller }) => ['ios', 'android'].includes(caller?.platform) &&
        /[/\\]react-native-css-interop[/\\]dist[/\\]runtime[/\\]native[/\\]native-interop\.js$/.test(file),
      plugins: [require('./plugins/nativeStyleLifetime.cjs')],
    }, {
      test: (file, { caller }) => caller?.platform === 'android' &&
        /[/\\]react-native[/\\]Libraries[/\\]Text[/\\]Text(?:NativeComponent)?\.js$/.test(file),
      plugins: [require('./plugins/androidTextScale.cjs')],
    }],
  };
};
