// swift-tools-version: 6.0

import PackageDescription

// Swift Package Manager manifest for React Native 0.88+ SwiftPM builds (`npx react-native spm`);
// CocoaPods uses the podspec. Kept out of `ios/` (the podspec's `ios/**/*.swift` glob would compile
// it). Layout: see packages/react-native-sdk/CLAUDE.md (Swift Package Manager).

let packageName = "stream_io_noise_cancellation_react_native"

// SwiftPM cannot mix Swift and Objective-C(++) in one target:
//   NoiseCancellationReactNativeInterfaces - plain ObjC types the Swift code uses + the ObjC
//                protocols the Swift classes conform to (ObjC calls Swift through them).
//   NoiseCancellationReactNativeObjC - the TurboModule and `NoiseCancellationManagerObjc`.
//   stream_io_noise_cancellation_react_native - the Swift sources, named like the CocoaPods module;
//                `NoiseCancellationReactNativeExports.swift` re-exports the two ObjC targets.
let interfacesTargetName = "NoiseCancellationReactNativeInterfaces"
let objcTargetName = "NoiseCancellationReactNativeObjC"
let swiftSources = [
  "NoiseCancellationManager.swift",
  "NoiseCancellationReactNativeImpl.swift",
  "NoiseCancellationReactNativeExports.swift",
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
    .library(name: packageName, targets: [packageName, objcTargetName]),
  ],
  dependencies: [
    .package(name: "ReactNative", path: "../../../../xcframeworks"),
    .package(name: "React-GeneratedCode", path: "../../../ios"),
    .package(name: "stream_react_native_webrtc", path: "../stream_react_native_webrtc"),
    // Same repo + minimum as the podspec's StreamVideoNoiseCancellation pod (1.0.3 = latest CocoaPods spec).
    .package(
      url: "https://github.com/GetStream/stream-video-noise-cancellation-swift",
      from: "1.0.3"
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
      name: packageName,
      dependencies: [
        .target(name: interfacesTargetName),
        // Calls into Swift go through the interfaces protocols, so the ObjC target does not depend
        // on this one; this dependency only lets `import <module>` re-export it.
        .target(name: objcTargetName),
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
  ],
  // The language mode CocoaPods compiles these sources with.
  swiftLanguageModes: [.v5],
  cxxLanguageStandard: .cxx20
)
