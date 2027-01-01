Pod::Spec.new do |s|
  s.name           = 'WindowRegions'
  s.version        = '1.0.0'
  s.summary        = 'Reports the active fold in the window of the current wallet'
  s.description    = s.summary
  s.license        = 'UNLICENSED'
  s.author         = 'stellar-whatsapp'
  s.homepage       = 'https://docs.expo.dev/modules/'
  s.platforms      = { :ios => '16.4' }
  s.swift_version  = '5.9'
  s.source         = { git: '' }
  s.static_framework = true
  s.dependency 'ExpoModulesCore'
  s.frameworks     = 'UIKit'
  s.source_files = '**/*.swift'
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }
end
