require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name         = "stream-io-noise-cancellation-react-native"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.homepage     = package["homepage"]
  s.license      = package["license"]
  s.authors      = package["author"]

  s.platforms    = { :ios => min_ios_version_supported }
  s.source       = { :git => "https://github.com/GetStream/stream-video-js.git", :tag => "#{s.version}" }

  s.source_files = "ios/**/*.{h,m,mm,swift,cpp}"
  s.private_header_files = "ios/NoiseCancellationReactNative.h"
  # The headers in `ios/interfaces/include` stay public so the Swift sources can use them
  # (Package.swift builds them as a separate target).
  s.dependency "stream-react-native-webrtc"
  s.dependency 'StreamVideoNoiseCancellation', '~> 1.0', '>= 1.0.3'

  # Swift/Objective-C compatibility https://blog.cocoapods.org/CocoaPods-1.5.0/
  s.pod_target_xcconfig = {
    'DEFINES_MODULE' => 'YES'
  }

  install_modules_dependencies(s)
end
