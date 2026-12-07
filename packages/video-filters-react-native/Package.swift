// swift-tools-version: 6.0

import PackageDescription

// Swift Package Manager manifest, for apps that React Native 0.88+ builds with SwiftPM
// (`npx react-native spm`). CocoaPods builds use stream-io-video-filters-react-native.podspec and
// never read it.
//
// React Native links this package through
// `<app>/ios/build/generated/autolinking/libs/stream_io_video_filters_react_native`, so the relative
// paths below point at the app's prebuilt React Native and codegen packages and at the sibling
// `@stream-io/react-native-webrtc` package. The manifest is not in `ios/` because the podspec's
// `ios/**/*.swift` glob would compile it.

let packageName = "stream_io_video_filters_react_native"
let swiftTargetName = "VideoFiltersReactNativeSwift"

// SwiftPM cannot compile Swift and Objective-C++ in one target, so the Swift sources get their own
// target. The Objective-C++ module reaches the Swift classes through the Objective-C protocols in
// `ios/interfaces`, which the Swift classes conform to, instead of the generated Swift header.
let interfacesTargetName = "VideoFiltersReactNativeInterfaces"
let swiftSources = [
  "VideoFiltersReactNativeImpl.swift",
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
    .library(name: packageName, targets: [packageName]),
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
      name: swiftTargetName,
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
      name: packageName,
      dependencies: [
        .target(name: interfacesTargetName),
        .target(name: swiftTargetName),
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
