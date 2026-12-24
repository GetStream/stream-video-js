# Changelog

This file was generated using [@jscutlery/semver](https://github.com/jscutlery/semver).

## [1.0.0-beta.5](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-1.0.0-beta.4...@stream-io/video-filters-react-native-1.0.0-beta.5) (2026-12-07)

### Features

- **react-native:** support @stream-io/react-native-webrtc 156 ([#2651](https://github.com/GetStream/stream-video-js/issues/2651)) ([5b61845](https://github.com/GetStream/stream-video-js/commit/5b61845955bc5b4a255eeb99294e451d9540274c))

## [1.0.0-beta.4](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-1.0.0-beta.3...@stream-io/video-filters-react-native-1.0.0-beta.4) (2026-11-05)

### Bug Fixes

- **react-native:** recover the iOS mic when the audio engine fails to start ([#2529](https://github.com/GetStream/stream-video-js/issues/2529)) ([36bb5e5](https://github.com/GetStream/stream-video-js/commit/36bb5e54392d5876dcd1759c583e3265f880ddcc)), closes [GetStream/react-native-webrtc#75](https://github.com/GetStream/react-native-webrtc/issues/75) [#75](https://github.com/GetStream/stream-video-js/issues/75) [GetStream/react-native-webrtc#75](https://github.com/GetStream/react-native-webrtc/issues/75) [#2282](https://github.com/GetStream/stream-video-js/issues/2282)

## [1.0.0-beta.3](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-1.0.0-beta.2...@stream-io/video-filters-react-native-1.0.0-beta.3) (2026-10-20)

## [1.0.0-beta.2](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-1.0.0-beta.1...@stream-io/video-filters-react-native-1.0.0-beta.2) (2026-10-16)

### ⚠ BREAKING CHANGES

- remove deprecated APIs and legacy code for v2 (#2498)
- **react-native:** migrate video filters to the New Architecture (#2459)

### Features

- **react-native:** migrate video filters to the New Architecture ([#2459](https://github.com/GetStream/stream-video-js/issues/2459)) ([608e617](https://github.com/GetStream/stream-video-js/commit/608e617af47688150e364ec7fa3952256d4ea72f))
- remove deprecated APIs and legacy code for v2 ([#2498](https://github.com/GetStream/stream-video-js/issues/2498)) ([7a20921](https://github.com/GetStream/stream-video-js/commit/7a209213d0eddb7ad8f1d21e55bd43910391666e)), closes [#2493](https://github.com/GetStream/stream-video-js/issues/2493)

## [1.0.0-beta.1](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-1.0.0-beta.0...@stream-io/video-filters-react-native-1.0.0-beta.1) (2026-09-28)

### Bug Fixes

- **android:** skip explicit Kotlin plugin when AGP registers the kotlin extension ([#2417](https://github.com/GetStream/stream-video-js/issues/2417)) ([1bff5e0](https://github.com/GetStream/stream-video-js/commit/1bff5e0f5b4a2f2bbe62ab5eff2a6457251f6350)), closes [RevenueCat/react-native-purchases#1934](https://github.com/RevenueCat/react-native-purchases/issues/1934)

## [1.0.0-beta.0](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.16.0...@stream-io/video-filters-react-native-1.0.0-beta.0) (2026-09-04)

## [0.16.0](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.15.0...@stream-io/video-filters-react-native-0.16.0) (2026-08-18)

### Features

- hi-fi audio ([#2305](https://github.com/GetStream/stream-video-js/issues/2305)) ([c2e0f21](https://github.com/GetStream/stream-video-js/commit/c2e0f21d4f57bbf2c64fdc3f5bca45a988f3a176))

### Bug Fixes

- background video filters should refresh on orientation change ([#2364](https://github.com/GetStream/stream-video-js/issues/2364)) ([e52384b](https://github.com/GetStream/stream-video-js/commit/e52384bf72999c6dc222357494845266b693b135))

## [0.15.0](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.14.5...@stream-io/video-filters-react-native-0.15.0) (2026-08-07)

### Features

- added audio capture for ios broadcast screensharing mode ([#2346](https://github.com/GetStream/stream-video-js/issues/2346)) ([eb40f3e](https://github.com/GetStream/stream-video-js/commit/eb40f3ea5bfc5cfc28f3f6ef81c54bcbdeb1a804))
- **react-native:** Expo SDK 57 / RN 0.86.2 upgrade and iOS 27 compatibility fixes ([#2355](https://github.com/GetStream/stream-video-js/issues/2355)) ([ea3c29b](https://github.com/GetStream/stream-video-js/commit/ea3c29b227f7a2a9ddb0eb046325e4783b558c94))

## [0.14.5](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.14.4...@stream-io/video-filters-react-native-0.14.5) (2026-07-30)

### Dependency Updates

- `@stream-io/typescript-config` updated to version `0.1.0`

## [0.14.4](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.14.3...@stream-io/video-filters-react-native-0.14.4) (2026-07-30)

### Dependency Updates

- `@stream-io/typescript-config` updated to version `0.1.0`

### Bug Fixes

- wait for callkit audio activation and then start audio engine, remove the previous timeout ([#2328](https://github.com/GetStream/stream-video-js/issues/2328)) ([64d6cff](https://github.com/GetStream/stream-video-js/commit/64d6cff02112fa7f9b2ed273f27006675f1d798d))

## [0.14.3](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.14.2...@stream-io/video-filters-react-native-0.14.3) (2026-07-17)

### Dependency Updates

- `@stream-io/typescript-config` updated to version `0.1.0`

## [0.14.2](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.14.1...@stream-io/video-filters-react-native-0.14.2) (2026-07-09)

### Dependency Updates

- `@stream-io/typescript-config` updated to version `0.1.0`

## [0.14.1](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.14.0...@stream-io/video-filters-react-native-0.14.1) (2026-07-02)

### Dependency Updates

- `@stream-io/typescript-config` updated to version `0.1.0`

## [0.14.0](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.13.0...@stream-io/video-filters-react-native-0.14.0) (2026-06-26)

### Dependency Updates

- `@stream-io/typescript-config` updated to version `0.1.0`

### Features

- upgrade to TypeScript 6.0.3, pin ES2022, raise supported-browser floors ([#2290](https://github.com/GetStream/stream-video-js/issues/2290)) ([d9ea158](https://github.com/GetStream/stream-video-js/commit/d9ea15846582fa8db86b3b873eca2afe92ae3593))

## [0.13.0](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.12.4...@stream-io/video-filters-react-native-0.13.0) (2026-06-11)

### Features

- webrtc 145 upgrade ([#2133](https://github.com/GetStream/stream-video-js/issues/2133)) ([07825e4](https://github.com/GetStream/stream-video-js/commit/07825e402193ed07acf1d41831545326a0ad93d9)), closes [rn-webrtc#27](https://github.com/GetStream/rn-webrtc/issues/27)

## [0.12.4](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.12.3...@stream-io/video-filters-react-native-0.12.4) (2026-06-01)

## [0.12.3](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.12.2...@stream-io/video-filters-react-native-0.12.3) (2026-05-26)

## [0.12.2](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.12.1...@stream-io/video-filters-react-native-0.12.2) (2026-05-08)

## [0.12.1](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.12.0...@stream-io/video-filters-react-native-0.12.1) (2026-04-28)

### Bug Fixes

- **rn:** perf and stability fixes for video-filters ([#2216](https://github.com/GetStream/stream-video-js/issues/2216)) ([db1405b](https://github.com/GetStream/stream-video-js/commit/db1405b02a5745ee14a54a76a164c47ed59f56c6))

## [0.12.0](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.11.0...@stream-io/video-filters-react-native-0.12.0) (2026-04-09)

### Features

- callkit/telecom integration ([#2028](https://github.com/GetStream/stream-video-js/issues/2028)) ([d579acd](https://github.com/GetStream/stream-video-js/commit/d579acd1975fb4945e40452b27e372694c737628))

## [0.11.0](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.10.1...@stream-io/video-filters-react-native-0.11.0) (2026-03-31)

### Features

- screen share audio ([#2157](https://github.com/GetStream/stream-video-js/issues/2157)) ([ba3b9d8](https://github.com/GetStream/stream-video-js/commit/ba3b9d8c2168d7c1cd66050524a5dc0a0f7e3e6e))

## [0.10.1](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.10.0...@stream-io/video-filters-react-native-0.10.1) (2026-03-06)

### Bug Fixes

- support prebuilt RN iOS app ([#2151](https://github.com/GetStream/stream-video-js/issues/2151)) ([372488c](https://github.com/GetStream/stream-video-js/commit/372488ce5d03a715d6670723ae593c940c3bff07))

## [0.10.0](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.9.3...@stream-io/video-filters-react-native-0.10.0) (2026-01-20)

### Features

- stereo audio output support RN-332 ([#2038](https://github.com/GetStream/stream-video-js/issues/2038)) ([2938037](https://github.com/GetStream/stream-video-js/commit/2938037d18e70ccf112a089eb3ec44cb034aed1d))

## [0.9.3](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.9.2...@stream-io/video-filters-react-native-0.9.3) (2025-12-18)

### Bug Fixes

- **provenance:** add repository info to every package ([4159633](https://github.com/GetStream/stream-video-js/commit/4159633b908afe6542b4be53151da6218175426c))

## [0.9.2](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.9.1...@stream-io/video-filters-react-native-0.9.2) (2025-12-08)

## [0.9.1](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.9.0...@stream-io/video-filters-react-native-0.9.1) (2025-11-20)

## [0.9.0](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.8.1...@stream-io/video-filters-react-native-0.9.0) (2025-11-14)

### Features

- improve performance of android video filters RN-308 ([#1995](https://github.com/GetStream/stream-video-js/issues/1995)) ([7eb6eb8](https://github.com/GetStream/stream-video-js/commit/7eb6eb8d632ba37c60feeff37bdd483773fef9e4))

## [0.8.1](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.8.0...@stream-io/video-filters-react-native-0.8.1) (2025-11-05)

### Bug Fixes

- noise cancellation webrtc 137 support and dev dep and sampleapp webrtc updates ([#1974](https://github.com/GetStream/stream-video-js/issues/1974)) ([c555695](https://github.com/GetStream/stream-video-js/commit/c555695e53018412ea8964a2e222daa99a9544e5))

## [0.8.0](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.7.0...@stream-io/video-filters-react-native-0.8.0) (2025-10-14)

### Features

- **deps:** React 19.1, React Native 0.81, NextJS 15.5, Expo 54 ([#1940](https://github.com/GetStream/stream-video-js/issues/1940)) ([30f8ce2](https://github.com/GetStream/stream-video-js/commit/30f8ce2b335189e1f77160236839bc6c6a02f634))

## [0.7.0](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.6.3...@stream-io/video-filters-react-native-0.7.0) (2025-09-29)

### Features

- 16KB page size support for noise cancellation & screenshot ([#1933](https://github.com/GetStream/stream-video-js/issues/1933)) ([7e3b046](https://github.com/GetStream/stream-video-js/commit/7e3b046820bde9d331871718a6f841bff88a73ce)), closes [#1937](https://github.com/GetStream/stream-video-js/issues/1937)

## [0.6.3](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.6.2...@stream-io/video-filters-react-native-0.6.3) (2025-09-05)

### Bug Fixes

- update webrtc peer dep to 125.4.3 ([#1908](https://github.com/GetStream/stream-video-js/issues/1908)) ([24b2f95](https://github.com/GetStream/stream-video-js/commit/24b2f958f4430212116ddd78800a1ea71adbea4d))

## [0.6.2](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.6.1...@stream-io/video-filters-react-native-0.6.2) (2025-08-21)

### Bug Fixes

- update webrtc peer dep to 125.4.2 ([#1895](https://github.com/GetStream/stream-video-js/issues/1895)) ([9a102a9](https://github.com/GetStream/stream-video-js/commit/9a102a964d4b350eb9223272cfe294e4805c6533))

## [0.6.1](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.6.0...@stream-io/video-filters-react-native-0.6.1) (2025-08-05)

### Bug Fixes

- support setting iOS pip window sizes ([#1876](https://github.com/GetStream/stream-video-js/issues/1876)) ([2c553c9](https://github.com/GetStream/stream-video-js/commit/2c553c967b4ceedaf7209c1e98ab4c8025c84ca5))

## [0.6.0](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.5.0...@stream-io/video-filters-react-native-0.6.0) (2025-07-25)

### Features

- do not detect video dimensions through rtc stats ([#1852](https://github.com/GetStream/stream-video-js/issues/1852)) ([280e008](https://github.com/GetStream/stream-video-js/commit/280e0087d646188e71dec6e4d4e5e8b93878904d))

## [0.5.0](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.4.0...@stream-io/video-filters-react-native-0.5.0) (2025-06-12)

### Features

- moderation support ([#1822](https://github.com/GetStream/stream-video-js/issues/1822)) ([3948fae](https://github.com/GetStream/stream-video-js/commit/3948faeb2fa7ace8dd9c1df990f6e41e73fc0a26))

## [0.4.0](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.3.1...@stream-io/video-filters-react-native-0.4.0) (2025-05-20)

### Features

- **react-native:** Noise Cancellation ([#1793](https://github.com/GetStream/stream-video-js/issues/1793)) ([d7843e1](https://github.com/GetStream/stream-video-js/commit/d7843e1a23e6f6a35d1c159438d09bdfd17450a5))

## [0.3.1](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.3.0...@stream-io/video-filters-react-native-0.3.1) (2025-05-15)

### Bug Fixes

- enable chore releases ([#1792](https://github.com/GetStream/stream-video-js/issues/1792)) ([6046654](https://github.com/GetStream/stream-video-js/commit/6046654fe19505a1c115a4fb838759d010540614))

## [0.3.0](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.2.8...@stream-io/video-filters-react-native-0.3.0) (2025-05-08)

### Features

- Expo 53 Swift Config Plugin and React Native 0.79 compatibility ([#1714](https://github.com/GetStream/stream-video-js/issues/1714)) ([380331e](https://github.com/GetStream/stream-video-js/commit/380331e11fd6182c3111413aa25689a669dd3c9c))
- **react-native:** take screenshot of a participant's video stream ([#1772](https://github.com/GetStream/stream-video-js/issues/1772)) ([fb28427](https://github.com/GetStream/stream-video-js/commit/fb284270f5a0589dbc40669456d2cf45c911a245))

## [0.2.8](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.2.7...@stream-io/video-filters-react-native-0.2.8) (2025-02-17)

### Features

- support static token and token provider at the same time ([#1685](https://github.com/GetStream/stream-video-js/issues/1685)) ([4365a3d](https://github.com/GetStream/stream-video-js/commit/4365a3dd0a14c98041982bde8be21258b8cfd571))

## [0.2.7](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.2.6...@stream-io/video-filters-react-native-0.2.7) (2025-02-11)

### Bug Fixes

- prefer the async apply constraints for flip ([#1679](https://github.com/GetStream/stream-video-js/issues/1679)) ([8c246cc](https://github.com/GetStream/stream-video-js/commit/8c246cc4e9f1ac766366cf24b82dd99aa868017d))

## [0.2.6](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.2.5...@stream-io/video-filters-react-native-0.2.6) (2025-01-15)

### Features

- Codec Negotiation ([#1527](https://github.com/GetStream/stream-video-js/issues/1527)) ([2e9e344](https://github.com/GetStream/stream-video-js/commit/2e9e344d5259e3069dddb17846013becef24829e))

## [0.2.5](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.2.4...@stream-io/video-filters-react-native-0.2.5) (2024-11-21)

### Bug Fixes

- make video filters compatible with latest kotlin ([3970070](https://github.com/GetStream/stream-video-js/commit/397007000547719eea6269bcead982e82d94e6cf))

## [0.2.4](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.2.3...@stream-io/video-filters-react-native-0.2.4) (2024-09-10)

### Bug Fixes

- broken ios autolinking on react native 0.68 ([#1483](https://github.com/GetStream/stream-video-js/issues/1483)) ([734a361](https://github.com/GetStream/stream-video-js/commit/734a3615bc185fc17c7d7afc812c662a9bec92e7))

## [0.2.3](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.2.2...@stream-io/video-filters-react-native-0.2.3) (2024-09-06)

### Bug Fixes

- set min ios version to 13.0 for the podspecs ([b6d8c16](https://github.com/GetStream/stream-video-js/commit/b6d8c163b66f75e12d0316abe46eebc6b017c29a))

## [0.2.2](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.2.1...@stream-io/video-filters-react-native-0.2.2) (2024-09-05)

### Bug Fixes

- **ios:** if min ios version is not present default to 12 ([9279d59](https://github.com/GetStream/stream-video-js/commit/9279d59e861a51c723a0f17229c39dae946ee664))

### [0.2.1](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.2.0...@stream-io/video-filters-react-native-0.2.1) (2024-06-12)

### Features

- docs to make video filters usable without the RN SDK ([6061f4d](https://github.com/GetStream/stream-video-js/commit/6061f4d5b83d1ed46051dde12c7d3e269ec26aeb))

## [0.2.0](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.1.1...@stream-io/video-filters-react-native-0.2.0) (2024-06-12)

### ⚠ BREAKING CHANGES

- **react-native:** add ios video filters (#1400)

### Features

- **react-native:** add ios video filters ([#1400](https://github.com/GetStream/stream-video-js/issues/1400)) ([dbad806](https://github.com/GetStream/stream-video-js/commit/dbad806e136de7d60a10d292431c8cfe74bd28f9))

### [0.1.1](https://github.com/GetStream/stream-video-js/compare/@stream-io/video-filters-react-native-0.1.0...@stream-io/video-filters-react-native-0.1.1) (2024-06-06)

### Bug Fixes

- image filters did not work in android release mode ([7edd082](https://github.com/GetStream/stream-video-js/commit/7edd08227cfed2603b4f201975e2e3c98d387277))
- remove dryrun of automatic release build for rn video filters ([d886459](https://github.com/GetStream/stream-video-js/commit/d886459f0c47bd22a4d45023afe480ee5f6ec446))
