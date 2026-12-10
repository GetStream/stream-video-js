// swift-tools-version: 6.0

import PackageDescription

// Swift Package Manager manifest, for apps that React Native 0.88+ builds with SwiftPM
// (`npx react-native spm`). CocoaPods builds use stream-video-react-native.podspec and never read it.
//
// React Native links this package through `<app>/ios/build/generated/autolinking/libs/stream_video_react_native`,
// so the relative paths below point at the app's prebuilt React Native and codegen packages, and at the sibling
// `@stream-io/react-native-webrtc` package (declared in `swiftpmConfig.dependencies` in package.json).
// The manifest is not in `ios/` because the podspec's `ios/**/*.swift` glob would compile it.

let packageName = "stream_video_react_native"

// SwiftPM cannot compile Swift and Objective-C in one target, so the sources are split into three targets
// that depend on each other in one direction only:
//   StreamVideoReactNativeCore - Objective-C, no Swift: `StreamVideoReactNative` (the public class AppDelegates
//                                call and `BusyTonePlayer.swift` uses) and the protocols of
//                                StreamVideoReactNativeSwiftInterfaces.h, which the Swift classes conform to.
//   stream_video_react_native  - the Swift sources. Named like the CocoaPods module, so apps keep
//                                `import stream_video_react_native`. Re-exports the core target.
//   StreamVideoReactNativeObjC - the Objective-C++ TurboModule and Fabric component adapters. SwiftPM compiles
//                                Objective-C++ without C++ modules (React's C++ headers do not build as
//                                modules), and Xcode does not put a Swift target's generated `-Swift.h` on the
//                                header search path, so the adapters cannot see the Swift header: they use
//                                the core protocols and create the Swift classes by their Objective-C name.
//                                Nothing imports the adapters: React Native finds them by class name (codegen).
let adapterSources = [
  "RTCViewPipComponentView.mm",
  "StreamInCallManagerModule.mm",
  "StreamVideoReactNativeModule.mm",
]
let adapterHeaders = [
  "RTCViewPipComponentView.h",
  "StreamInCallManagerModule.h",
  "StreamVideoReactNativeModule.h",
]

let reactHeaders: [Target.Dependency] = [
  .product(name: "ReactHeaders", package: "ReactNative"),
  .product(name: "ReactNativeHeaders", package: "ReactNative"),
  .product(name: "ReactNativeDependenciesHeaders", package: "ReactNative"),
]

let package = Package(
  name: packageName,
  platforms: [.iOS("15.1")],
  products: [
    .library(name: packageName, targets: [packageName, "StreamVideoReactNativeObjC"]),
  ],
  dependencies: [
    .package(name: "ReactNative", path: "../../../../xcframeworks"),
    .package(name: "React-GeneratedCode", path: "../../../ios"),
    .package(name: "stream_react_native_webrtc", path: "../stream_react_native_webrtc"),
  ],
  targets: [
    .target(
      name: "StreamVideoReactNativeCore",
      dependencies: reactHeaders,
      path: "ios/StreamVideoReactNativeCore",
      publicHeadersPath: "include",
      linkerSettings: [.linkedFramework("CallKit")]
    ),
    .target(
      name: packageName,
      dependencies: [
        "StreamVideoReactNativeCore",
        .product(name: "stream_react_native_webrtc", package: "stream_react_native_webrtc"),
      ] + reactHeaders,
      path: "ios",
      exclude: ["StreamVideoReactNativeCore"] + adapterSources + adapterHeaders
    ),
    .target(
      name: "StreamVideoReactNativeObjC",
      dependencies: [
        "StreamVideoReactNativeCore",
        // Not imported, but linked with the adapters: they create its classes by name.
        .target(name: packageName),
        .product(name: "stream_react_native_webrtc", package: "stream_react_native_webrtc"),
        .product(name: "ReactAppHeaders", package: "React-GeneratedCode"),
      ] + reactHeaders,
      path: "ios",
      exclude: ["StreamVideoReactNativeCore", "PictureInPicture", "TracksRecorder"],
      sources: adapterSources,
      // Nothing imports these headers; "." keeps the codegen-dependent adapter headers next to their sources.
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
