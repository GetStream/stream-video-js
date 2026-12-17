// swift-tools-version: 6.0

import PackageDescription

// SwiftPM manifest for React Native 0.88+ (`npx react-native spm`); CocoaPods uses the podspec. Not in `ios/`
// (the podspec glob `ios/**/*.swift` would compile it). Targets: <Lib>Interfaces -> Swift (named like the
// CocoaPods module) -> <Lib>ObjC; see packages/react-native-sdk/CLAUDE.md (Swift Package Manager).

let packageName = "Callingx"

let interfacesTargetName = "CallingxInterfaces"
let objcTargetName = "CallingxObjC"
let objcSources = ["Callingx.mm", "CallingxModule.mm", "VoipPushHandler.m"]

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
      // `<Callingx/...>` for apps; the sources import the headers unprefixed, as with CocoaPods.
      publicHeadersPath: "include",
      cSettings: [.headerSearchPath("include/Callingx")]
    ),
    .target(
      name: packageName,
      dependencies: [
        .target(name: interfacesTargetName),
        webrtc,
        // `import React` (RCTPromiseResolveBlock, RCTRunningInAppExtension).
        .product(name: "ReactHeaders", package: "ReactNative"),
      ],
      path: "ios",
      exclude: ["interfaces"] + objcSources + ["CallingxModule.h"],
      linkerSettings: [
        .linkedFramework("CallKit"),
        .linkedFramework("PushKit"),
        .linkedFramework("AVFoundation"),
        // LiveCommunicationKit (opt-in backend) needs iOS 17.4, above the deployment target: weak
        // link it, as the podspec does, or the app crashes at launch on older iOS versions.
        .unsafeFlags(["-weak_framework", "LiveCommunicationKit"]),
      ]
    ),
    .target(
      name: objcTargetName,
      dependencies: [
        .target(name: interfacesTargetName),
        .target(name: packageName),
        .product(name: "ReactHeaders", package: "ReactNative"),
        .product(name: "ReactNativeHeaders", package: "ReactNative"),
        .product(name: "ReactNativeDependenciesHeaders", package: "ReactNative"),
        .product(name: "ReactAppHeaders", package: "React-GeneratedCode"),
      ],
      path: "ios",
      sources: objcSources,
      // Nothing imports this module (React Native looks the module up by class name), but SwiftPM
      // requires the public headers directory to exist.
      publicHeadersPath: ".",
      cSettings: [
        .headerSearchPath("interfaces/include/Callingx"),
        .define("RCT_NEW_ARCH_ENABLED", to: "1"),
      ],
      cxxSettings: [
        .headerSearchPath("interfaces/include/Callingx"),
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
