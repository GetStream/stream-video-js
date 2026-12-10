// swift-tools-version: 6.0

import PackageDescription

// Swift Package Manager manifest for React Native 0.88+ SwiftPM builds (`npx react-native spm`);
// CocoaPods uses the podspec. Kept out of `ios/` (the podspec's `ios/**/*.swift` glob would compile
// it). Layout: see packages/react-native-sdk/CLAUDE.md (Swift Package Manager).

let packageName = "stream_io_video_filters_react_native"

// SwiftPM cannot mix Swift and Objective-C++ in one target:
//   VideoFiltersReactNativeInterfaces - the ObjC protocols the Swift classes conform to (ObjC calls
//                Swift through them).
//   VideoFiltersReactNativeObjC - the TurboModule (Objective-C++).
//   stream_io_video_filters_react_native - the Swift sources (`open class VideoFilter`), named like
//                the CocoaPods module; `VideoFiltersReactNativeExports.swift` re-exports interfaces.
let interfacesTargetName = "VideoFiltersReactNativeInterfaces"
let objcTargetName = "VideoFiltersReactNativeObjC"
let swiftSources = [
  "VideoFiltersReactNativeImpl.swift",
  "VideoFiltersReactNativeExports.swift",
  "VideoFrameProcessors",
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
      publicHeadersPath: "include"
    ),
    .target(
      name: packageName,
      dependencies: [
        .target(name: interfacesTargetName),
        webrtc,
        // `import React` (RCTImageFromLocalAssetURL).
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
      exclude: ["interfaces"] + swiftSources,
      // Nothing imports this module (React Native looks the module up by class name), but SwiftPM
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
