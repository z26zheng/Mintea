const { copyFile } = require('node:fs/promises');
const { dirname, join } = require('node:path');
const { withMainApplication } = require('expo/config-plugins');

// Both Expo fetch and React Native networking use this factory. Keep the
// React Native cookie container and timeout defaults, without attaching
// an on-disk HTTP response cache to clients that did not have one.
const install = `    com.facebook.react.modules.network.OkHttpClientProvider.setOkHttpClientFactory {
      com.facebook.react.modules.network.OkHttpClientProvider.createClientBuilder()
        .addInterceptor(MinteaStatementRequests())
        .build()
    }`;

module.exports = function withStatementRequests(config) {
  return withMainApplication(config, async (mod) => {
    const { language, contents, path } = mod.modResults;
    const startup = '    super.onCreate()';
    const anchor = contents.indexOf(startup);
    const ready = anchor + startup.length;
    const present = contents.startsWith('\n' + install, ready);
    if (language !== 'kt' || !/^package com\.mintea\.app$/m.test(contents) ||
        anchor < 0 || anchor !== contents.lastIndexOf(startup) ||
        contents.indexOf('loadReactNative(this)') < ready ||
        contents.split('setOkHttpClientFactory').length !== (present ? 2 : 1)) {
      throw new Error('Review Android startup and the statement request factory before building Mintea.');
    }
    if (!present) {
      mod.modResults.contents = contents.slice(0, ready) + '\n' + install + contents.slice(ready);
    }
    if (!mod.modRequest.introspect) {
      const name = 'MinteaStatementRequests.java';
      await copyFile(join(__dirname, name), join(dirname(path), name));
    }
    return mod;
  });
};
