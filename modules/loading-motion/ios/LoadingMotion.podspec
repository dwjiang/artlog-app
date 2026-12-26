Pod::Spec.new do |s|
  s.name           = 'LoadingMotion'
  s.version        = '0.1.0'
  s.summary        = 'Loading animations played by Core Animation for artlog (Expo module)'
  s.description    = 'Repeats the placeholder pulse and the spinner turn in the system render server, so waiting costs the app nothing per frame.'
  s.author         = 'artlog'
  s.homepage       = 'https://github.com/dwjiang/artlog-app'
  s.license        = 'AGPL-3.0-only'
  s.platforms      = { :ios => '17.0' }
  s.source         = { git: 'https://github.com/dwjiang/artlog-app.git' }
  s.static_framework = true

  s.dependency 'ExpoModulesCore'

  # Swift/Objective-C compatibility
  s.pod_target_xcconfig = { 'DEFINES_MODULE' => 'YES' }

  s.source_files = '**/*.{h,m,mm,swift}'
end
