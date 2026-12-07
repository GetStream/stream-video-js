// swift-tools-version: 6.0

import PackageDescription

// Swift Package Manager manifest, for apps that React Native 0.88+ builds with SwiftPM
// (`npx react-native spm`). CocoaPods builds use Callingx.podspec and never read it.
//
// React Native links this package through `<app>/ios/build/generated/autolinking/libs/Callingx`, so
// the relative paths below point at the app's prebuilt React Native and codegen packages and at the
// sibling `@stream-io/react-native-webrtc` package. The manifest is not in `ios/` because the
// podspec's `ios/**/*.swift` glob would compile it.

let packageName = "Callingx"

// SwiftPM cannot compile Swift and Objective-C(++) in one target, so the sources are split:
//   CallingxInterfaces - the Objective-C API apps use (`<Callingx/CallingxPublic.h>`,
//                `<Callingx/VoipPushHandler.h>`), `VoipPushHandler` (plain Objective-C that the Swift
//                code uses) and the Objective-C protocols through which the Objective-C(++) code
//                calls the Swift classes instead of the generated Swift header.
//   Callingx     - the Swift sources. Named like the CocoaPods module so the Swift classes keep their
//                runtime names (react-native-sdk looks up `Callingx.CallingxSessionOwnership`), and
//                re-exports CallingxInterfaces, so apps keep `import Callingx`.
//   CallingxObjC - the TurboModule and the `Callingx` class (Objective-C++).
let interfacesTargetName = "CallingxInterfaces"
let objcTargetName = "CallingxObjC"
let objcSources = ["Callingx.mm", "CallingxModule.mm"]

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
