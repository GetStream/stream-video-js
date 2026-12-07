# @stream-io/noise-cancellation-react-native

Noise Cancellation for React Native WebRTC

## Requirements

- React Native `>=0.79.0` with the [New Architecture](https://reactnative.dev/architecture/landing-page)
  enabled. This package ships as a TurboModule only: it is registered through the codegen
  module provider that React Native 0.79 introduced, so older versions cannot link it. On
  React Native 0.79–0.81 make sure the New Architecture is turned on; from 0.82 it is always on.
- `@stream-io/react-native-webrtc` `^145.3.1 || ^156.0.0` installed as a peer dependency.

## Installation

```sh
npm install @stream-io/noise-cancellation-react-native @stream-io/react-native-webrtc
```

See the [Stream Video React Native documentation](https://getstream.io/video/docs/reactnative/)
for the native setup steps and usage.

## Swift Package Manager (React Native 0.88+)

iOS builds can use Swift Package Manager. This package ships a root `Package.swift`, so iOS apps can link it with Swift Package Manager (`cd ios && npx react-native spm add --deintegrate`) instead of CocoaPods. CocoaPods is still supported. Every other native dependency of the app must also ship a `Package.swift` (or be excluded from iOS autolinking), and `@stream-io/react-native-webrtc` needs an SPM-capable release. See the [installation docs](https://getstream.io/video/docs/react-native/v2/setup/installation/react-native/).

## Direct helpers and SDK adapter

The native controls and directly exported `isEnabled()`, `setEnabled(enabled)`, and
`deviceSupportsAdvancedAudioProcessing()` helpers run synchronously and return booleans.

For these helpers, replace `.then()` / `.catch()` chains with direct calls and
`try` / `catch`:

```ts
import {
  isEnabled,
  setEnabled,
} from '@stream-io/noise-cancellation-react-native';

try {
  setEnabled(true);
  const enabled = isEnabled();
} catch (error) {
  // Handle setup errors, such as a missing native processor registration.
}
```

Errors are thrown synchronously instead of rejecting a Promise. Native exceptions
do not guarantee the former Promise rejection's `code` property. Existing `await`
calls still work, but are unnecessary for these methods. A successful setter updates
the enabled state; it does not wait for internal DSP initialization or an audio frame.

The `NoiseCancellation` class remains a Promise-based adapter for the shared Video SDK
interface. Its `isEnabled()` and `canAutoEnable()` methods return `Promise<boolean>`;
`enable()`, `disable()`, `init()`, and `dispose()` return `Promise<void>`. Native errors
become rejected Promises, and change events are dispatched after successful native
calls. Existing SDK integrations using this class do not need to change.
