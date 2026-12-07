require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name         = "stream-video-react-native"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.homepage     = package["homepage"]
  s.license      = package["license"]
  s.authors      = package["author"]

  s.platforms    = { :ios => min_ios_version_supported }
  s.source       = { :git => "https://github.com/GetStream/stream-video-js/tree/main/packages/react-native-sdk.git", :tag => "#{s.version}" }

  s.source_files = "ios/**/*.{h,m,mm,swift}"
  # Public: `StreamVideoReactNative.h` (AppDelegates) and `StreamVideoReactNativeEventEmitters.h`
  # (the Swift sources use it). The `*API.h` protocols, which only the Objective-C++ sources use,
  # stay private. The `ios/interfaces` layout is shared with Package.swift (Swift Package Manager).
  s.private_header_files = ["ios/RTCViewPipComponentView.h", "ios/StreamInCallManagerModule.h", "ios/StreamVideoReactNativeModule.h",
                            "ios/interfaces/include/RTCViewPipAPI.h", "ios/interfaces/include/StreamInCallManagerImplAPI.h",
                            "ios/interfaces/include/StreamVideoReactNativeImplAPI.h"]
  s.dependency "stream-react-native-webrtc"

  install_modules_dependencies(s)
end
