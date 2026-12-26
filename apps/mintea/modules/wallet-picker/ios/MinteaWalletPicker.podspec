Pod::Spec.new do |s|
  s.name           = 'MinteaWalletPicker'
  s.version        = '1.0.0'
  s.summary        = 'User-selected Wallet transactions for Mintea'
  s.homepage       = 'https://mintea-ai.app/'
  s.license        = { :type => 'Proprietary' }
  s.author         = 'Mintea'
  s.source         = { :git => '' }
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'

  if ENV['MINTEA_WALLET_PICKER'] == '1'
    s.weak_frameworks = 'FinanceKit', 'FinanceKitUI'
    s.pod_target_xcconfig = { 'SWIFT_ACTIVE_COMPILATION_CONDITIONS' => '$(inherited) MINTEA_WALLET_PICKER' }
  end
end
