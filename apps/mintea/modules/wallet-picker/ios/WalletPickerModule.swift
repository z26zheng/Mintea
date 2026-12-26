import ExpoModulesCore
import Foundation

#if MINTEA_WALLET_PICKER && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst) && canImport(FinanceKitUI)
import CoreFoundation
import Darwin
import FinanceKit
import FinanceKitUI
import SwiftUI
import UIKit
#endif

public final class WalletPickerModule: Module {
  private let owner = UUID()

  public func definition() -> ModuleDefinition {
    Name("MinteaWalletPicker")

    Function("isAvailable") {
      Self.isAvailable
    }

    AsyncFunction("chooseTransactions") { [weak self] (timeZone: String, promise: Promise) in
      #if MINTEA_WALLET_PICKER && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst) && canImport(FinanceKitUI)
      if #available(iOS 18.0, *), Self.isAvailable {
        MainActor.assumeIsolated {
          guard let self else {
            promise.resolve(WalletPickerStatus.cancelled.payload)
            return
          }
          guard timeZone.utf8.count <= 100, let zone = TimeZone(identifier: timeZone) else {
            promise.resolve(WalletPickerStatus.failed.payload)
            return
          }
          WalletPickerCoordinator.shared.choose(owner: self.owner, zone: zone,
                                                from: self.appContext?.utilities?.currentViewController(), promise: promise)
        }
        return
      }
      #endif
      promise.resolve(WalletPickerStatus.unavailable.payload)
    }.runOnQueue(.main)

    Function("dismissPicker") { [owner = owner] in
      Self.scheduleDismiss(owner: owner)
    }

    OnAppContextDestroys { [owner = owner] in
      Self.scheduleDismiss(owner: owner)
    }
  }

  private static var isAvailable: Bool {
    #if MINTEA_WALLET_PICKER && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst) && canImport(FinanceKitUI)
    if #available(iOS 18.0, *), isPhone, !ProcessInfo.processInfo.isiOSAppOnMac,
      let marker = Bundle.main.object(forInfoDictionaryKey: "MinteaWalletPickerEnabled") as? NSNumber {
      // Mintea's signing check binds this marker to the signed picker entitlement.
      return CFGetTypeID(marker) == CFBooleanGetTypeID() && marker.boolValue
    }
    #endif
    return false
  }

  private static func scheduleDismiss(owner: UUID) {
    #if MINTEA_WALLET_PICKER && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst) && canImport(FinanceKitUI)
    if #available(iOS 18.0, *) {
      DispatchQueue.main.async { WalletPickerCoordinator.shared.dismiss(owner: owner) }
    }
    #endif
  }

  #if MINTEA_WALLET_PICKER && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst) && canImport(FinanceKitUI)
  // Expo calls the synchronous function off the main actor. Keep only the device-family bit.
  private static let isPhone: Bool = {
    var system = utsname()
    guard uname(&system) == 0 else { return false }
    return withUnsafeBytes(of: &system.machine) { $0.starts(with: "iPhone".utf8) }
  }()
  #endif
}

#if MINTEA_WALLET_PICKER && os(iOS) && !targetEnvironment(simulator) && !targetEnvironment(macCatalyst) && canImport(FinanceKitUI)
@available(iOS 18.0, *)
@MainActor
private final class WalletPickerCoordinator {
  static let shared = WalletPickerCoordinator()
  private var current: WalletPickerPresentation?

  func choose(owner: UUID, zone: TimeZone, from presenter: UIViewController?, promise: Promise) {
    guard current == nil else {
      promise.resolve(WalletPickerStatus.failed.payload)
      return
    }
    guard UIDevice.current.userInterfaceIdiom == .phone,
      let presenter, let scene = presenter.viewIfLoaded?.window?.windowScene, scene.activationState == .foregroundActive,
      !presenter.isBeingDismissed, !presenter.isBeingPresented, presenter.presentedViewController == nil else {
      promise.resolve(WalletPickerStatus.cancelled.payload)
      return
    }
    let presentation = WalletPickerPresentation(owner: owner, zone: zone, scene: scene) { [weak self] result in
      self?.current = nil
      promise.resolve(result)
    }
    current = presentation
    presentation.present(from: presenter)
  }

  func dismiss(owner: UUID) {
    guard let current, current.owner == owner else { return }
    current.cancel()
  }
}

@available(iOS 18.0, *)
@MainActor
private final class WalletPickerPresentation: NSObject {
  let owner: UUID
  private let zone: TimeZone
  private weak var scene: UIWindowScene?
  private var completion: (([String: Any]) -> Void)?
  private var host: WalletPickerHostController?

  init(owner: UUID, zone: TimeZone, scene: UIWindowScene, completion: @escaping ([String: Any]) -> Void) {
    self.owner = owner
    self.zone = zone
    self.scene = scene
    self.completion = completion
  }

  func present(from presenter: UIViewController) {
    let host = WalletPickerHostController(rootView: WalletPickerSheet { [weak self] selection in
      self?.selected(selection)
    })
    host.onRemoval = { [weak self] in self?.cancel() }
    host.modalPresentationStyle = .overFullScreen
    host.view.backgroundColor = .clear
    self.host = host
    NotificationCenter.default.addObserver(self, selector: #selector(sceneEnded),
                                           name: UIScene.didEnterBackgroundNotification, object: scene)
    NotificationCenter.default.addObserver(self, selector: #selector(sceneEnded),
                                           name: UIScene.didDisconnectNotification, object: scene)
    presenter.present(host, animated: false)
    if host.presentingViewController == nil { cancel() }
  }

  func cancel() {
    finish(WalletPickerStatus.cancelled.payload)
  }

  @objc private func sceneEnded(_ notification: Notification) {
    cancel()
  }

  private func selected(_ selection: [FinanceKit.Transaction]) {
    guard completion != nil else { return }
    guard scene?.activationState == .foregroundActive else {
      cancel()
      return
    }
    guard selection.count <= WalletPickerSelection.maximum else {
      finish(WalletPickerStatus.tooMany.payload)
      return
    }
    finish(WalletPickerSelection.payload(for: selection.map(Self.convert), timeZone: zone, now: Date()))
  }

  private static func convert(_ transaction: FinanceKit.Transaction) -> WalletPickerTransaction {
    let status: WalletPickerTransaction.Status
    switch transaction.status {
    case .booked: status = .booked
    case .pending, .authorized, .memo: status = .pending
    case .rejected: status = .unsupported
    @unknown default: status = .unsupported
    }
    let direction: WalletPickerTransaction.Direction?
    switch transaction.creditDebitIndicator {
    case .credit: direction = .credit
    case .debit: direction = .debit
    @unknown default: direction = nil
    }
    return WalletPickerTransaction(id: transaction.id, accountID: transaction.accountID, status: status,
                                   amount: transaction.transactionAmount.amount, currency: transaction.transactionAmount.currencyCode,
                                   direction: direction, postedDate: transaction.postedDate, transactionDate: transaction.transactionDate,
                                   merchantName: transaction.merchantName, description: transaction.transactionDescription)
  }

  private func finish(_ result: [String: Any]) {
    guard let completion else { return }
    self.completion = nil
    NotificationCenter.default.removeObserver(self)
    if let host {
      self.host = nil
      host.onRemoval = nil
      // Dismiss the host and any system picker above it, without touching other sheets.
      if let presenter = host.presentingViewController, presenter.presentedViewController === host {
        presenter.dismiss(animated: false)
      }
    }
    completion(result)
  }
}

@available(iOS 18.0, *)
@MainActor
private final class WalletPickerHostController: UIHostingController<WalletPickerSheet> {
  var onRemoval: (() -> Void)?

  override func viewDidDisappear(_ animated: Bool) {
    super.viewDidDisappear(animated)
    if isBeingDismissed || presentingViewController == nil { onRemoval?() }
  }
}

@available(iOS 18.0, *)
@MainActor
private struct WalletPickerSheet: View {
  @State private var began = false
  @State private var isPresented = false
  @State private var selection: [FinanceKit.Transaction] = []
  let onSelection: ([FinanceKit.Transaction]) -> Void

  var body: some View {
    Button("Cancel", role: .cancel) { onSelection([]) }
      .frame(maxWidth: .infinity, maxHeight: .infinity)
      .background(.background)
      .transactionPicker(isPresented: $isPresented, selection: $selection)
      .onAppear {
        guard !began else { return }
        began = true
        isPresented = true
      }
      .onChange(of: isPresented) { wasPresented, presented in
        guard wasPresented, !presented else { return }
        // Let SwiftUI deliver the selection binding's update on dismissal.
        DispatchQueue.main.async {
          let completedSelection = selection
          selection.removeAll()
          onSelection(completedSelection)
        }
      }
  }
}
#endif
