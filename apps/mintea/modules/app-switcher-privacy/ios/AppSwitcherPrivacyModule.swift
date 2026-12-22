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
  private var resumeObserver: NSObjectProtocol?

  public func definition() -> ModuleDefinition {
    Name("MinteaAppSwitcherPrivacy")
    Events("onLockResume")

    OnStartObserving {
      resumeObserver = NotificationCenter.default.addObserver(forName: AppSwitcherPrivacy.resumeNotification, object: nil, queue: .main) {
        [weak self] notification in
        if let generation = notification.object as? Int {
          self?.sendEvent("onLockResume", ["generation": generation])
        }
      }
    }

    OnStopObserving {
      if let resumeObserver { NotificationCenter.default.removeObserver(resumeObserver) }
      resumeObserver = nil
    }

    AsyncFunction("protectPreviews") { (enabled: Bool) in
      MainActor.assumeIsolated {
        AppSwitcherPrivacy.shared.setLockEnabled(enabled)
      }
    }.runOnQueue(.main)

    AsyncFunction("pendingLockResume") {
      MainActor.assumeIsolated { AppSwitcherPrivacy.shared.pendingForegroundResume() }
    }.runOnQueue(.main)

    View(LockResumeMarker.self) {
      Prop("generation") { (view, generation: Int) in view.generation = generation }
      Prop("lockDisabled") { (view, disabled: Bool) in view.lockDisabled = disabled }
    }
  }
}

// This view only exists inside LockedDevice's FullWindowOverlay. An AppState
// event or a JS render can arrive before the overlay is attached to the window.
private final class LockResumeMarker: ExpoView {
  var generation = 0 {
    didSet { acknowledgeWhenAttached() }
  }
  var lockDisabled = false {
    didSet { acknowledgeWhenAttached() }
  }

  override func didMoveToWindow() {
    super.didMoveToWindow()
    isUserInteractionEnabled = false
    accessibilityElementsHidden = true
    acknowledgeWhenAttached()
  }

  override func layoutSubviews() {
    super.layoutSubviews()
    acknowledgeWhenAttached()
  }

  private func acknowledgeWhenAttached() {
    guard generation > 0, window != nil, !bounds.isEmpty else { return }
    let generation = self.generation
    // Let the same native mount/layout pass finish the opaque lock surface.
    DispatchQueue.main.async { [weak self] in
      guard let self, generation == self.generation, !self.bounds.isEmpty,
        let window = self.window, !window.isHidden, let scene = window.windowScene else { return }
      AppSwitcherPrivacy.shared.acknowledge(generation, in: scene, lockDisabled: self.lockDisabled)
    }
  }
}

@MainActor
private final class AppSwitcherPrivacy: NSObject {
  nonisolated static let resumeNotification = Notification.Name("MinteaAppSwitcherPrivacy.lockResume")
  static let shared = AppSwitcherPrivacy()
  private var covers: [ObjectIdentifier: UIView] = [:]
  private var lockEnabled = false
  private var generation = 0
  private var pendingResumes: [ObjectIdentifier: Int] = [:]

  override init() {
    super.init()
    let notifications = NotificationCenter.default
    notifications.addObserver(self, selector: #selector(hideScene), name: UIScene.willDeactivateNotification, object: nil)
    notifications.addObserver(self, selector: #selector(backgroundScene), name: UIScene.didEnterBackgroundNotification, object: nil)
    notifications.addObserver(self, selector: #selector(activateScene), name: UIScene.didActivateNotification, object: nil)
    notifications.addObserver(self, selector: #selector(disconnectScene), name: UIScene.didDisconnectNotification, object: nil)
    notifications.addObserver(self, selector: #selector(windowBecameVisible), name: UIWindow.didBecomeVisibleNotification, object: nil)
    for case let scene as UIWindowScene in UIApplication.shared.connectedScenes
      where scene.activationState != .foregroundActive {
      hide(scene)
    }
  }

  @objc private func hideScene(_ notification: Notification) {
    if let scene = notification.object as? UIWindowScene { hide(scene) }
  }

  func setLockEnabled(_ enabled: Bool) {
    lockEnabled = enabled
  }

  func pendingForegroundResume() -> Int? {
    UIApplication.shared.connectedScenes.compactMap { scene in
      guard scene.activationState == .foregroundActive || scene.activationState == .foregroundInactive else { return nil }
      return pendingResumes[ObjectIdentifier(scene)]
    }.max()
  }

  @objc private func backgroundScene(_ notification: Notification) {
    guard let scene = notification.object as? UIWindowScene else { return }
    if lockEnabled {
      generation += 1
      pendingResumes[ObjectIdentifier(scene)] = generation
    }
    hide(scene)
  }

  @objc private func activateScene(_ notification: Notification) {
    guard let scene = notification.object as? UIWindowScene else { return }
    if let generation = pendingResumes[ObjectIdentifier(scene)] {
      hide(scene)
      NotificationCenter.default.post(name: Self.resumeNotification, object: generation)
    } else {
      reveal(scene)
    }
  }

  func acknowledge(_ generation: Int, in scene: UIWindowScene, lockDisabled: Bool) {
    let key = ObjectIdentifier(scene)
    guard pendingResumes[key] == generation, !lockDisabled || !lockEnabled,
      scene.activationState == .foregroundActive || scene.activationState == .foregroundInactive else { return }
    pendingResumes.removeValue(forKey: key)
    if scene.activationState == .foregroundActive {
      reveal(scene)
      UIAccessibility.post(notification: .layoutChanged, argument: nil)
    }
  }

  @objc private func disconnectScene(_ notification: Notification) {
    guard let scene = notification.object as? UIWindowScene else { return }
    pendingResumes.removeValue(forKey: ObjectIdentifier(scene))
    reveal(scene)
  }

  @objc private func windowBecameVisible(_ notification: Notification) {
    guard let window = notification.object as? UIWindow, let scene = window.windowScene else { return }
    if scene.activationState != .foregroundActive || pendingResumes[ObjectIdentifier(scene)] != nil {
      hide(scene)
    }
  }

  private func hide(_ scene: UIWindowScene) {
    // UIKit can take the snapshot before JS runs. Cover each scene window
    // synchronously, including windows that contain presented native modals.
    let awaitingLock = pendingResumes[ObjectIdentifier(scene)] != nil
    UIView.performWithoutAnimation {
      for window in scene.windows where !window.isHidden {
        let key = ObjectIdentifier(window)
        let cover = covers[key] ?? UIView(frame: window.bounds)
        cover.backgroundColor = .systemBackground
        cover.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        cover.layer.zPosition = 10_000
        cover.isUserInteractionEnabled = awaitingLock
        cover.accessibilityViewIsModal = awaitingLock
        cover.accessibilityElementsHidden = !awaitingLock
        window.addSubview(cover)
        covers[key] = cover
      }
    }
  }

  private func reveal(_ scene: UIWindowScene) {
    let retired = covers.filter { $0.value.window == nil || $0.value.window?.windowScene === scene }
    for key in retired.keys {
      covers.removeValue(forKey: key)?.removeFromSuperview()
    }
  }
}
