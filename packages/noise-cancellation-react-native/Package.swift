// swift-tools-version: 6.0

import PackageDescription

// Swift Package Manager manifest, for apps that React Native 0.88+ builds with SwiftPM
// (`npx react-native spm`). CocoaPods builds use stream-io-noise-cancellation-react-native.podspec
// and never read it.
//
// React Native links this package through
// `<app>/ios/build/generated/autolinking/libs/stream_io_noise_cancellation_react_native`, so the
// relative paths below point at the app's prebuilt React Native and codegen packages and at the
// sibling `@stream-io/react-native-webrtc` package. The manifest is not in `ios/` because the
// podspec's `ios/**/*.swift` glob would compile it; for the same reason the umbrella target lives in
// `spm/`.

let packageName = "stream_io_noise_cancellation_react_native"

// SwiftPM cannot compile Swift and Objective-C(++) in one target, so the sources are split:
//   NoiseCancellationReactNativeInterfaces - the plain Objective-C classes the Swift code uses
//                (`AudioManager`, `AudioProcessingAdapter`) and the Objective-C protocols the Swift
//                classes conform to; the Objective-C(++) code calls Swift through these protocols
//                instead of the generated Swift header.
//   NoiseCancellationReactNativeSwift - the Swift sources.
//   NoiseCancellationReactNativeObjC  - the TurboModule (Objective-C++) and `NoiseCancellationManagerObjc`.
//   stream_io_noise_cancellation_react_native - re-exports all of the above, so apps keep
//                `import stream_io_noise_cancellation_react_native` as with CocoaPods.
let interfacesTargetName = "NoiseCancellationReactNativeInterfaces"
let swiftTargetName = "NoiseCancellationReactNativeSwift"
let objcTargetName = "NoiseCancellationReactNativeObjC"
let swiftSources = [
  "NoiseCancellationManager.swift",
  "NoiseCancellationReactNativeImpl.swift",
  "Classes/AudioFilters.swift",
  "Classes/NeuralEngineProvider.swift",
  "Classes/NoiseCancellationFilter.swift",
  "Classes/StreamAudioFilterCapturePostProcessingModule.swift",
  "Classes/StreamAudioProcessingModule.swift",
  "Utils",
]

let webrtc = Target.Dependency.product(
  name: "stream_react_native_webrtc",
  package: "stream_react_native_webrtc"
)

let package = Package(
  name: packageName,
  platforms: [.iOS("15.1")],
  products: [
    .library(name: packageName, targets: [packageName]),
  ],
  dependencies: [
    .package(name: "ReactNative", path: "../../../../xcframeworks"),
    .package(name: "React-GeneratedCode", path: "../../../ios"),
    .package(name: "stream_react_native_webrtc", path: "../stream_react_native_webrtc"),
    // The podspec depends on the StreamVideoNoiseCancellation pod, released from the same repository.
    .package(
      url: "https://github.com/GetStream/stream-video-noise-cancellation-swift",
      from: "1.0.4"
    ),
  ],
  targets: [
    .target(
      name: interfacesTargetName,
      // `<WebRTC/WebRTC.h>` (RTCDefaultAudioProcessingModule, RTCAudioCustomProcessingDelegate).
      dependencies: [webrtc],
      path: "ios/interfaces",
      publicHeadersPath: "include"
    ),
    .target(
      name: swiftTargetName,
      dependencies: [
        .target(name: interfacesTargetName),
        webrtc,
        .product(
          name: "StreamVideoNoiseCancellation",
          package: "stream-video-noise-cancellation-swift"
        ),
      ],
      path: "ios",
      sources: swiftSources
    ),
    .target(
      name: objcTargetName,
      dependencies: [
        .target(name: interfacesTargetName),
        .target(name: swiftTargetName),
        .product(name: "ReactHeaders", package: "ReactNative"),
        .product(name: "ReactNativeHeaders", package: "ReactNative"),
        .product(name: "ReactNativeDependenciesHeaders", package: "ReactNative"),
        .product(name: "ReactAppHeaders", package: "React-GeneratedCode"),
      ],
      path: "ios",
      exclude: ["interfaces"] + swiftSources,
      // `NoiseCancellationManagerObjc.h`, public with CocoaPods too.
      publicHeadersPath: "Headers",
      cSettings: [.define("RCT_NEW_ARCH_ENABLED", to: "1")],
      cxxSettings: [
        .define("RCT_NEW_ARCH_ENABLED", to: "1"),
        // Fabric C++ has to match the NDEBUG state of the prebuilt React framework.
        .define("DEBUG", .when(configuration: .debug)),
        .define("NDEBUG", .when(configuration: .release)),
      ]
    ),
    .target(
      name: packageName,
      dependencies: [
        .target(name: interfacesTargetName),
        .target(name: objcTargetName),
        .target(name: swiftTargetName),
      ],
      path: "spm/stream_io_noise_cancellation_react_native"
    ),
  ],
  // The language mode CocoaPods compiles these sources with.
  swiftLanguageModes: [.v5],
  cxxLanguageStandard: .cxx20
)
