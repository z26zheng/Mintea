Pod::Spec.new do |s|
  s.name           = 'MinteaAppSwitcherPrivacy'
  s.version        = '1.0.0'
  s.summary        = 'App switcher privacy for Mintea'
  s.homepage       = 'https://mintea-ai.app/'
  s.license        = { :type => 'Proprietary' }
  s.author         = 'Mintea'
  s.source         = { :git => '' }
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.static_framework = true

  s.dependency 'ExpoModulesCore'
  s.source_files = '**/*.swift'
end
