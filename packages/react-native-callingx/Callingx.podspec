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
  s.public_header_files = "ios/CallingxPublic.h", "ios/VoipPushHandler.h"
  s.swift_version = "5.0"
  s.frameworks = "CallKit", "PushKit", "AVFoundation"
  # LiveCommunicationKit (opt-in backend) needs iOS 17.4
  s.weak_frameworks = "LiveCommunicationKit"

  # The audio session (configuration, engine gate, engine hooks) is owned by the SDK's
  # `StreamAudioSession`; callingx forwards the system call callbacks to it.
  s.dependency "stream-video-react-native"

  install_modules_dependencies(s)
end
