require "json"

package = JSON.parse(File.read(File.join(__dir__, "package.json")))

Pod::Spec.new do |s|
  s.name         = "Callingx"
  s.version      = package["version"]
  s.summary      = package["description"]
  s.homepage     = package["homepage"]
  s.license      = package["license"]
  s.authors      = package["author"]

  s.platforms    = { :ios => min_ios_version_supported }
  s.source       = { :git => "https://github.com/GetStream/stream-video-js/tree/main/packages/react-native-callingx.git", :tag => "#{s.version}" }

  s.source_files = "ios/**/*.{h,m,mm,swift,cpp}"
  s.private_header_files = "ios/CallingxModule.h"
  # App-facing API, plus the Objective-C protocols the Swift sources use (`CallingxEventEmitters.h`).
  # The `*API.h` protocols, which only the Objective-C(++) sources use, stay private. The
  # `ios/interfaces` layout is shared with Package.swift (Swift Package Manager).
  s.public_header_files = "ios/interfaces/include/Callingx/CallingxPublic.h",
                          "ios/interfaces/include/Callingx/VoipPushHandler.h",
                          "ios/interfaces/include/Callingx/CallingxEventEmitters.h"
  s.swift_version = "5.0"
  s.frameworks = "CallKit", "PushKit", "AVFoundation"
  # LiveCommunicationKit (opt-in backend) needs iOS 17.4
  s.weak_frameworks = "LiveCommunicationKit"

  s.dependency "stream-react-native-webrtc"

  install_modules_dependencies(s)
end
