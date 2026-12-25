# Changelog

This file was generated using [@jscutlery/semver](https://github.com/jscutlery/semver).

## [1.0.0-beta.4](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-1.0.0-beta.3...@stream-io/noise-cancellation-react-native-1.0.0-beta.4) (2026-12-07)

### Features

- **client:** apply staff-managed call settings for screen share, mic and noise cancellation ([#2589](https://github.com/GetStream/stream-video-js/issues/2589)) ([9f292db](https://github.com/GetStream/stream-video-js/commit/9f292db1060f3954259055f19622749674cd5643))
- **react-native:** support @stream-io/react-native-webrtc 156 ([#2651](https://github.com/GetStream/stream-video-js/issues/2651)) ([5b61845](https://github.com/GetStream/stream-video-js/commit/5b61845955bc5b4a255eeb99294e451d9540274c))

## [1.0.0-beta.3](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-1.0.0-beta.2...@stream-io/noise-cancellation-react-native-1.0.0-beta.3) (2026-11-05)

### Features

- surface noise cancellation overload status ([#2528](https://github.com/GetStream/stream-video-js/issues/2528)) ([a90bc74](https://github.com/GetStream/stream-video-js/commit/a90bc742d6763fa810a314beb23045156312d86a))

### Bug Fixes

- **react-native:** recover the iOS mic when the audio engine fails to start ([#2529](https://github.com/GetStream/stream-video-js/issues/2529)) ([36bb5e5](https://github.com/GetStream/stream-video-js/commit/36bb5e54392d5876dcd1759c583e3265f880ddcc)), closes [GetStream/react-native-webrtc#75](https://github.com/GetStream/react-native-webrtc/issues/75) [#75](https://github.com/GetStream/stream-video-js/issues/75) [GetStream/react-native-webrtc#75](https://github.com/GetStream/react-native-webrtc/issues/75) [#2282](https://github.com/GetStream/stream-video-js/issues/2282)

## [1.0.0-beta.2](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-1.0.0-beta.1...@stream-io/noise-cancellation-react-native-1.0.0-beta.2) (2026-10-16)

### ⚠ BREAKING CHANGES

- remove deprecated APIs and legacy code for v2 (#2498)

### Features

- remove deprecated APIs and legacy code for v2 ([#2498](https://github.com/GetStream/stream-video-js/issues/2498)) ([7a20921](https://github.com/GetStream/stream-video-js/commit/7a209213d0eddb7ad8f1d21e55bd43910391666e)), closes [#2493](https://github.com/GetStream/stream-video-js/issues/2493)

## [1.0.0-beta.1](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-1.0.0-beta.0...@stream-io/noise-cancellation-react-native-1.0.0-beta.1) (2026-09-28)

### ⚠ BREAKING CHANGES

- **react-native:** Requires React Native >=0.79.0 with the New
  Architecture enabled. RN 0.79 provides the iOS module-provider
  registration used by this implementation.

### 📝 Implementation notes.

### 1. Migration to React Native New Architecture and TurboModules

- Updated documentation in `README.md` to specify that the package now
  requires React Native 0.79+ with the New Architecture enabled, and only
  supports TurboModule registration.
- Refactored Android native module to use the TurboModule codegen
  pattern, removing legacy code and simplifying the module/package
  classes.
- Refactored iOS implementation to use a new Objective-C host
  (`NoiseCancellationReactNative.h`/`.mm`) delegating to a Swift
  implementation, fully adopting the TurboModule spec and removing legacy
  bridging code.

### 2. Android build system modernization

- Updated `build.gradle` to use AGP 8.7.2, Kotlin 2.0.21, Java 17, and
  simplified/extensively cleaned up build logic, removing legacy property
  indirection and supporting only the new namespace system.
- Removed obsolete manifest files and properties.

### 3. iOS native module refactoring

- Removed old Swift implementation and replaced it with a new
  implementation in `NoiseCancellationReactNativeImpl.swift`, with the
  Objective-C wrapper delegating all logic to this class and conforming to
  the TurboModule interface.

### 4. JavaScript/TypeScript and testing improvements

- Added contract tests (`__tests__/native-module.test.cjs`) to verify
  the JS interface against a stubbed TurboModule registry, ensuring
  correct JS-native interaction and error propagation.
- Added a `test` script to `package.json` for running these contract
  tests.

🎫 Ticket: https://linear.app/stream/issue/XYZ-123

📑 Docs: https://github.com/GetStream/docs-content/pull/<id>

<!-- This is an auto-generated comment: release notes by coderabbit.ai
-->

## Summary by CodeRabbit

- **New Features**
- Noise-cancellation controls now provide synchronous status,
  enablement, and device-support checks.
- The React Native integration now supports the New Architecture through
  TurboModules.
- Noise-cancellation state and errors are handled more reliably in the
  provider.

- **Bug Fixes**
- Checking whether noise cancellation is enabled before registration now
  returns `false` instead of failing.

- **Documentation**
- Added setup requirements, native installation guidance, synchronous
  API usage notes, and peer dependency information.
- Updated SDK installation guidance to require React Native 0.79+ with
  the New Architecture enabled.

<!-- end of auto-generated comment: release notes by coderabbit.ai -->

### Features

- **react-native:** Migrate noise cancellation module to TurboModule architecture ([#2447](https://github.com/GetStream/stream-video-js/issues/2447)) ([2842986](https://github.com/GetStream/stream-video-js/commit/2842986f6d3adeef8617af243fa11a3076aae4b2))

### Bug Fixes

- **android:** skip explicit Kotlin plugin when AGP registers the kotlin extension ([#2417](https://github.com/GetStream/stream-video-js/issues/2417)) ([1bff5e0](https://github.com/GetStream/stream-video-js/commit/1bff5e0f5b4a2f2bbe62ab5eff2a6457251f6350)), closes [RevenueCat/react-native-purchases#1934](https://github.com/RevenueCat/react-native-purchases/issues/1934)

## [1.0.0-beta.0](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-0.11.0...@stream-io/noise-cancellation-react-native-1.0.0-beta.0) (2026-09-04)

## [0.11.0](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-0.10.0...@stream-io/noise-cancellation-react-native-0.11.0) (2026-08-18)

### Features

- hi-fi audio ([#2305](https://github.com/GetStream/stream-video-js/issues/2305)) ([c2e0f21](https://github.com/GetStream/stream-video-js/commit/c2e0f21d4f57bbf2c64fdc3f5bca45a988f3a176))

## [0.10.0](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-0.9.5...@stream-io/noise-cancellation-react-native-0.10.0) (2026-08-07)

### Features

- added audio capture for ios broadcast screensharing mode ([#2346](https://github.com/GetStream/stream-video-js/issues/2346)) ([eb40f3e](https://github.com/GetStream/stream-video-js/commit/eb40f3ea5bfc5cfc28f3f6ef81c54bcbdeb1a804))
- **react-native:** Expo SDK 57 / RN 0.86.2 upgrade and iOS 27 compatibility fixes ([#2355](https://github.com/GetStream/stream-video-js/issues/2355)) ([ea3c29b](https://github.com/GetStream/stream-video-js/commit/ea3c29b227f7a2a9ddb0eb046325e4783b558c94))

## [0.9.5](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-0.9.4...@stream-io/noise-cancellation-react-native-0.9.5) (2026-07-30)

### Dependency Updates

- `@stream-io/typescript-config` updated to version `0.1.0`

## [0.9.4](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-0.9.3...@stream-io/noise-cancellation-react-native-0.9.4) (2026-07-30)

### Dependency Updates

- `@stream-io/typescript-config` updated to version `0.1.0`

## [0.9.3](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-0.9.2...@stream-io/noise-cancellation-react-native-0.9.3) (2026-07-17)

### Dependency Updates

- `@stream-io/typescript-config` updated to version `0.1.0`

## [0.9.2](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-0.9.1...@stream-io/noise-cancellation-react-native-0.9.2) (2026-07-09)

### Dependency Updates

- `@stream-io/typescript-config` updated to version `0.1.0`

## [0.9.1](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-0.9.0...@stream-io/noise-cancellation-react-native-0.9.1) (2026-07-02)

### Dependency Updates

- `@stream-io/typescript-config` updated to version `0.1.0`

## [0.9.0](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-0.8.0...@stream-io/noise-cancellation-react-native-0.9.0) (2026-06-26)

### Dependency Updates

- `@stream-io/typescript-config` updated to version `0.1.0`

### Features

- upgrade to TypeScript 6.0.3, pin ES2022, raise supported-browser floors ([#2290](https://github.com/GetStream/stream-video-js/issues/2290)) ([d9ea158](https://github.com/GetStream/stream-video-js/commit/d9ea15846582fa8db86b3b873eca2afe92ae3593))

## [0.8.0](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-0.7.0...@stream-io/noise-cancellation-react-native-0.8.0) (2026-06-11)

### Features

- webrtc 145 upgrade ([#2133](https://github.com/GetStream/stream-video-js/issues/2133)) ([07825e4](https://github.com/GetStream/stream-video-js/commit/07825e402193ed07acf1d41831545326a0ad93d9)), closes [rn-webrtc#27](https://github.com/GetStream/rn-webrtc/issues/27)

## [0.7.0](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-0.6.0...@stream-io/noise-cancellation-react-native-0.7.0) (2026-04-09)

### Features

- callkit/telecom integration ([#2028](https://github.com/GetStream/stream-video-js/issues/2028)) ([d579acd](https://github.com/GetStream/stream-video-js/commit/d579acd1975fb4945e40452b27e372694c737628))

## [0.6.0](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-0.5.1...@stream-io/noise-cancellation-react-native-0.6.0) (2026-03-31)

### Features

- screen share audio ([#2157](https://github.com/GetStream/stream-video-js/issues/2157)) ([ba3b9d8](https://github.com/GetStream/stream-video-js/commit/ba3b9d8c2168d7c1cd66050524a5dc0a0f7e3e6e))

## [0.5.1](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-0.5.0...@stream-io/noise-cancellation-react-native-0.5.1) (2026-03-06)

### Bug Fixes

- support prebuilt RN iOS app ([#2151](https://github.com/GetStream/stream-video-js/issues/2151)) ([372488c](https://github.com/GetStream/stream-video-js/commit/372488ce5d03a715d6670723ae593c940c3bff07))

## [0.5.0](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-0.4.4...@stream-io/noise-cancellation-react-native-0.5.0) (2026-01-20)

### Features

- stereo audio output support RN-332 ([#2038](https://github.com/GetStream/stream-video-js/issues/2038)) ([2938037](https://github.com/GetStream/stream-video-js/commit/2938037d18e70ccf112a089eb3ec44cb034aed1d))

## [0.4.4](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-0.4.3...@stream-io/noise-cancellation-react-native-0.4.4) (2025-12-18)

### Bug Fixes

- **provenance:** add repository info to every package ([4159633](https://github.com/GetStream/stream-video-js/commit/4159633b908afe6542b4be53151da6218175426c))

## [0.4.3](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-0.4.2...@stream-io/noise-cancellation-react-native-0.4.3) (2025-12-18)

### Bug Fixes

- noise cancellation import error in case of no use_frameworks! ([#2048](https://github.com/GetStream/stream-video-js/issues/2048)) ([76eadd1](https://github.com/GetStream/stream-video-js/commit/76eadd1411eb9bf62e1f9ec62a29786c0a7a39cb)), closes [#1962](https://github.com/GetStream/stream-video-js/issues/1962)

## [0.4.2](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-0.4.1...@stream-io/noise-cancellation-react-native-0.4.2) (2025-11-25)

### Bug Fixes

- **noise cancellation:** delay toggling until initialization is finished ([#2014](https://github.com/GetStream/stream-video-js/issues/2014)) ([d28b8ea](https://github.com/GetStream/stream-video-js/commit/d28b8ea282322a25688ff48966b0dc10dd7e60bd))

## [0.4.1](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-0.4.0...@stream-io/noise-cancellation-react-native-0.4.1) (2025-11-05)

### Bug Fixes

- noise cancellation webrtc 137 support and dev dep and sampleapp webrtc updates ([#1974](https://github.com/GetStream/stream-video-js/issues/1974)) ([c555695](https://github.com/GetStream/stream-video-js/commit/c555695e53018412ea8964a2e222daa99a9544e5))

## [0.4.0](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-0.3.0...@stream-io/noise-cancellation-react-native-0.4.0) (2025-10-14)

### Features

- **deps:** React 19.1, React Native 0.81, NextJS 15.5, Expo 54 ([#1940](https://github.com/GetStream/stream-video-js/issues/1940)) ([30f8ce2](https://github.com/GetStream/stream-video-js/commit/30f8ce2b335189e1f77160236839bc6c6a02f634))
- move audio route manager inside SDK ([#1840](https://github.com/GetStream/stream-video-js/issues/1840)) ([847dd30](https://github.com/GetStream/stream-video-js/commit/847dd30d6240a0780fe3d58d681554bc392f6f51)), closes [#1829](https://github.com/GetStream/stream-video-js/issues/1829)

## [0.3.0](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-0.2.4...@stream-io/noise-cancellation-react-native-0.3.0) (2025-09-29)

### Features

- 16KB page size support for noise cancellation & screenshot ([#1933](https://github.com/GetStream/stream-video-js/issues/1933)) ([7e3b046](https://github.com/GetStream/stream-video-js/commit/7e3b046820bde9d331871718a6f841bff88a73ce)), closes [#1937](https://github.com/GetStream/stream-video-js/issues/1937)

### Bug Fixes

- **nc:** switch to a stable version channel ([#1931](https://github.com/GetStream/stream-video-js/issues/1931)) ([9f8e555](https://github.com/GetStream/stream-video-js/commit/9f8e5558ab288eb5a7a503b4be341b9018750b7f))

## [0.2.4](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-0.2.3...@stream-io/noise-cancellation-react-native-0.2.4) (2025-09-18)

### Bug Fixes

- noise cancellation snapshot url ([#1925](https://github.com/GetStream/stream-video-js/issues/1925)) ([7bdf589](https://github.com/GetStream/stream-video-js/commit/7bdf589e079f8d3f2836999781dbfa57be96cfa3))

## [0.2.3](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-0.2.2...@stream-io/noise-cancellation-react-native-0.2.3) (2025-09-05)

### Bug Fixes

- update webrtc peer dep to 125.4.3 ([#1908](https://github.com/GetStream/stream-video-js/issues/1908)) ([24b2f95](https://github.com/GetStream/stream-video-js/commit/24b2f958f4430212116ddd78800a1ea71adbea4d))

## [0.2.2](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-0.2.1...@stream-io/noise-cancellation-react-native-0.2.2) (2025-08-21)

### Bug Fixes

- update webrtc peer dep to 125.4.2 ([#1895](https://github.com/GetStream/stream-video-js/issues/1895)) ([9a102a9](https://github.com/GetStream/stream-video-js/commit/9a102a964d4b350eb9223272cfe294e4805c6533))

## [0.2.1](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-0.2.0...@stream-io/noise-cancellation-react-native-0.2.1) (2025-08-05)

### Bug Fixes

- support setting iOS pip window sizes ([#1876](https://github.com/GetStream/stream-video-js/issues/1876)) ([2c553c9](https://github.com/GetStream/stream-video-js/commit/2c553c967b4ceedaf7209c1e98ab4c8025c84ca5))

## [0.2.0](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-0.1.1...@stream-io/noise-cancellation-react-native-0.2.0) (2025-07-25)

### Features

- do not detect video dimensions through rtc stats ([#1852](https://github.com/GetStream/stream-video-js/issues/1852)) ([280e008](https://github.com/GetStream/stream-video-js/commit/280e0087d646188e71dec6e4d4e5e8b93878904d))

## [0.1.1](https://github.com/GetStream/stream-video-js/compare/@stream-io/noise-cancellation-react-native-0.1.0...@stream-io/noise-cancellation-react-native-0.1.1) (2025-06-02)

### Bug Fixes

- use AudioContext for Safari ([#1810](https://github.com/GetStream/stream-video-js/issues/1810)) ([63542f4](https://github.com/GetStream/stream-video-js/commit/63542f419efa475c7acf50f053621ace74a1eff4))

## 0.1.0 (2025-05-20)

### Features

- **react-native:** Noise Cancellation ([#1793](https://github.com/GetStream/stream-video-js/issues/1793)) ([d7843e1](https://github.com/GetStream/stream-video-js/commit/d7843e1a23e6f6a35d1c159438d09bdfd17450a5))
- **web:** improved noise cancellation ([#1794](https://github.com/GetStream/stream-video-js/issues/1794)) ([d59f19b](https://github.com/GetStream/stream-video-js/commit/d59f19b1ba1ff83fe5f024d783b868f4e98d3380))
