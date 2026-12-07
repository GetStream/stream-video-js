// swift-tools-version: 6.0

import PackageDescription

// Swift Package Manager manifest, for apps that React Native 0.88+ builds with SwiftPM
// (`npx react-native spm`). CocoaPods builds use stream-video-react-native.podspec and never read it.
//
// React Native links this package through
// `<app>/ios/build/generated/autolinking/libs/stream_video_react_native`, so the relative paths below
// point at the app's prebuilt React Native and codegen packages and at the sibling
// `@stream-io/react-native-webrtc` package. The manifest is not in `ios/` because the podspec's
// `ios/**/*.swift` glob would compile it.

let packageName = "stream_video_react_native"

// SwiftPM cannot compile Swift and Objective-C(++) in one target, so the sources are split:
//   StreamVideoReactNativeInterfaces - `StreamVideoReactNative` (the plain Objective-C API that apps
//                and the Swift code use), the event emitter protocols, and the Objective-C protocols
//                through which the Objective-C++ code calls the Swift classes instead of the
//                generated Swift header.
//   stream_video_react_native - the Swift sources. Named like the CocoaPods module so the Swift
//                classes keep their runtime names, and re-exports StreamVideoReactNativeInterfaces,
//                so apps keep `import stream_video_react_native`.
//   StreamVideoReactNativeObjC - the TurboModules and the `RTCViewPip` Fabric component view
//                (Objective-C++).
let interfacesTargetName = "StreamVideoReactNativeInterfaces"
let objcTargetName = "StreamVideoReactNativeObjC"
let swiftSources = [
  "AudioSessionConfigLock.swift",
  "BusyTonePlayer.swift",
  "PictureInPicture",
  "RTCViewPip.swift",
  "SoundPlayer.swift",
  "StreamInCallManagerImpl.swift",
  "StreamVideoReactNativeExports.swift",
  "StreamVideoReactNativeImpl.swift",
  "TracksRecorder",
]
let objcSources = [
  "RTCViewPipComponentView.mm",
  "StreamInCallManagerModule.mm",
  "StreamVideoReactNativeModule.mm",
]

let webrtc = Target.Dependency.product(
  name: "stream_react_native_webrtc",
  package: "stream_react_native_webrtc"
)

let package = Package(
  name: packageName,
  platforms: [.iOS("15.1")],
  products: [
    .library(name: packageName, targets: [packageName, objcTargetName]),
  ],
  dependencies: [
    .package(name: "ReactNative", path: "../../../../xcframeworks"),
    .package(name: "React-GeneratedCode", path: "../../../ios"),
    .package(name: "stream_react_native_webrtc", path: "../stream_react_native_webrtc"),
  ],
  targets: [
    .target(
      name: interfacesTargetName,
      path: "ios/interfaces",
      publicHeadersPath: "include",
      linkerSettings: [.linkedFramework("CallKit")]
    ),
    .target(
      name: packageName,
      dependencies: [
        .target(name: interfacesTargetName),
        webrtc,
        // `import React` (RCTPromiseResolveBlock, RCTViewRegistry, RCTGetUIManagerQueue).
        .product(name: "ReactHeaders", package: "ReactNative"),
      ],
      path: "ios",
      sources: swiftSources
    ),
    .target(
      name: objcTargetName,
      dependencies: [
        .target(name: interfacesTargetName),
        .target(name: packageName),
        webrtc,
        .product(name: "ReactHeaders", package: "ReactNative"),
        .product(name: "ReactNativeHeaders", package: "ReactNative"),
        .product(name: "ReactNativeDependenciesHeaders", package: "ReactNative"),
        .product(name: "ReactAppHeaders", package: "React-GeneratedCode"),
      ],
      path: "ios",
      sources: objcSources,
      // Nothing imports this module (React Native looks the modules up by class name), but SwiftPM
      // requires the public headers directory to exist.
      publicHeadersPath: ".",
      cSettings: [.define("RCT_NEW_ARCH_ENABLED", to: "1")],
      cxxSettings: [
        .define("RCT_NEW_ARCH_ENABLED", to: "1"),
        // Fabric C++ has to match the NDEBUG state of the prebuilt React framework.
        .define("DEBUG", .when(configuration: .debug)),
        .define("NDEBUG", .when(configuration: .release)),
      ]
    ),
  ],
  // The language mode CocoaPods compiles these sources with.
  swiftLanguageModes: [.v5],
  cxxLanguageStandard: .cxx20
)
