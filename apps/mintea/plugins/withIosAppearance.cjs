const { withAppDelegate } = require('expo/config-plugins');

const refreshAppearance = `#if os(iOS)
  public override func applicationDidBecomeActive(_ application: UIApplication) {
    super.applicationDidBecomeActive(application)
    // React Native skips trait notifications while backgrounded. Recheck the
    // actual system-following window after Expo forwards scene activation.
    guard let window else { return }
    DispatchQueue.main.async { [weak self, weak window] in
      guard let window, self?.window === window,
        window.windowScene?.activationState == .foregroundActive,
        window.overrideUserInterfaceStyle == .unspecified else { return }
      let traits = window.traitCollection
      guard traits.userInterfaceStyle == .light || traits.userInterfaceStyle == .dark else { return }
      NotificationCenter.default.post(
        name: .RCTUserInterfaceStyleDidChange,
        object: window,
        userInfo: [RCTUserInterfaceStyleDidChangeNotificationTraitCollectionKey: traits]
      )
    }
  }
#endif
`;

module.exports = function withIosAppearance(config) {
  return withAppDelegate(config, (mod) => {
    const { language, contents } = mod.modResults;
    const hook = contents.includes('\r\n') ? refreshAppearance.replaceAll('\n', '\r\n') : refreshAppearance;
    const source = contents.replace(hook, '');
    const delegate = /^(?:public )?class AppDelegate: ExpoAppDelegate\b[^\r\n{]*\{/m.exec(source);
    const host = delegate && source.slice(delegate.index).split(/^}/m, 1)[0];
    const window = host && /^  (?:public )?var window: UIWindow\?[ \t]*\r?$/m.exec(host);
    if (language !== 'swift' || !window || !/^import React[ \t]*\r?$/m.test(source)) {
      throw new Error('Mintea appearance requires the Expo Swift AppDelegate, React and its window.');
    }
    if (/\bfunc\s+applicationDidBecomeActive\s*\(/.test(host)) {
      throw new Error('AppDelegate already handles applicationDidBecomeActive. Review the appearance hook.');
    }
    const offset = delegate.index + window.index;
    mod.modResults.contents = source.slice(0, offset) + hook + source.slice(offset);
    return mod;
  });
};
