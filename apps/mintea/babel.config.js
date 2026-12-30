module.exports = function (api) {
  api.cache(true);
  return {
    presets: [
      ['babel-preset-expo', { jsxImportSource: 'nativewind' }],
      'nativewind/babel',
    ],
    // Only the native style engine, never app effects or the web renderer.
    overrides: [{
      test: (file, { caller }) => ['ios', 'android'].includes(caller?.platform) &&
        /[/\\]react-native-css-interop[/\\]dist[/\\]runtime[/\\]native[/\\]native-interop\.js$/.test(file),
      plugins: [require('./plugins/nativeStyleLifetime.cjs')],
    }],
  };
};
