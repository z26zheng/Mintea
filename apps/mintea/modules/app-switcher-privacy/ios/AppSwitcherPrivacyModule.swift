import ExpoModulesCore
import UIKit

// Register before the first React scene, including when a signed-out reader
// has a password visible or a second identity is taking over on this device.
public final class MinteaPreviewSubscriber: ExpoAppDelegateSubscriber {
  public func subscriberDidRegister() {
    _ = AppSwitcherPrivacy.shared
  }
}

public final class AppSwitcherPrivacyModule: Module {
  public func definition() -> ModuleDefinition {
    Name("MinteaAppSwitcherPrivacy")

    // A build without the privacy module cannot opt in to device lock.
    AsyncFunction("protectPreviews") {
      MainActor.assumeIsolated {
        _ = AppSwitcherPrivacy.shared
      }
    }.runOnQueue(.main)
  }
}

@MainActor
private final class AppSwitcherPrivacy: NSObject {
  static let shared = AppSwitcherPrivacy()
  private var covers: [ObjectIdentifier: UIView] = [:]

  override init() {
    super.init()
    let notifications = NotificationCenter.default
    for name in [UIScene.willDeactivateNotification, UIScene.didEnterBackgroundNotification] {
      notifications.addObserver(self, selector: #selector(hideScene), name: name, object: nil)
    }
    for name in [UIScene.didActivateNotification, UIScene.didDisconnectNotification] {
      notifications.addObserver(self, selector: #selector(revealScene), name: name, object: nil)
    }
    for case let scene as UIWindowScene in UIApplication.shared.connectedScenes
      where scene.activationState != .foregroundActive {
      hide(scene)
    }
  }

  @objc private func hideScene(_ notification: Notification) {
    if let scene = notification.object as? UIWindowScene { hide(scene) }
  }

  private func hide(_ scene: UIWindowScene) {
    // UIKit can take the snapshot before JS runs. Cover each scene window
    // synchronously, including windows that contain presented native modals.
    UIView.performWithoutAnimation {
      for window in scene.windows where !window.isHidden {
        let key = ObjectIdentifier(window)
        let cover = covers[key] ?? UIView(frame: window.bounds)
        cover.backgroundColor = .systemBackground
        cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        cover.isUserInteractionEnabled = false
        cover.accessibilityElementsHidden = true
        window.addSubview(cover)
        covers[key] = cover
      }
    }
  }

  @objc private func revealScene(_ notification: Notification) {
    guard let scene = notification.object as? UIWindowScene else { return }
    let retired = covers.filter { $0.value.window == nil || $0.value.window?.windowScene === scene }
    for key in retired.keys {
      covers.removeValue(forKey: key)?.removeFromSuperview()
    }
  }
}
