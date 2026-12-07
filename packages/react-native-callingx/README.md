# @stream-io/react-native-callingx

React Native native-calling bridge for:

- iOS CallKit (default) or LiveCommunicationKit (opt-in, iOS 17.4+)
- Android Telecom/ConnectionService

## Install

```sh
yarn add @stream-io/react-native-callingx
```

Then run iOS pods:

```sh
cd ios && pod install
```

Requires iOS 15.1+.

### iOS backends

callingx has two iOS system-call backends behind one JS API. Events, payloads and the native `Callingx` ObjC methods are identical for both.

- **CallKit** (default): `CXProvider` / `CXCallController`. Works on every supported iOS version.
- **LiveCommunicationKit** (opt-in): Apple's `ConversationManager`. Requires iOS 17.4+; it is weak-linked, so apps keep their lower deployment target.

Opt in with `useLiveCommunicationKit: true`:

```ts
CallingxModule.setup({ ios: { useLiveCommunicationKit: true } });
```

With the Stream Video React Native SDK, set `push.ios.useLiveCommunicationKit` in `StreamVideoRN.setPushConfig(...)`.

- Defaults to `false`. On iOS below 17.4 the flag is ignored and CallKit is used.
- The backend is chosen once per app launch from the persisted settings. Changing the flag takes effect on the next launch.

### Known issues (iOS)

- Apple FB16655952 (LiveCommunicationKit): the incoming-call report is async-only, but PushKit needs it entered before the delegate returns. Worked around with Apple DTS's documented approach (start the report in a detached `Task`, stall 50 ms, then call the PushKit completion).
- Apple FB24933340 (LiveCommunicationKit): the system call UI shows `Handle.value` and ignores `displayName` (seen on iPadOS 27.0.1). Worked around: callingx puts the caller name in the handle value.

## Swift Package Manager (React Native 0.88+)

iOS builds can use Swift Package Manager. This package ships a root `Package.swift`, so iOS apps can link it with Swift Package Manager (`cd ios && npx react-native spm add --deintegrate`) instead of CocoaPods. CocoaPods is still supported. Every other native dependency of the app must also ship a `Package.swift` (or be excluded from iOS autolinking), and `@stream-io/react-native-webrtc` needs an SPM-capable release. See the [installation docs](https://getstream.io/video/docs/react-native/v2/setup/installation/react-native/).

## Quick start

```ts
import { CallingxModule } from '@stream-io/react-native-callingx';

CallingxModule.setup({
  ios: {
    supportsVideo: true,
    callsHistory: false,
  },
  android: {
    incomingChannel: {
      id: 'incoming_calls_channel',
      name: 'Incoming calls',
    },
    // Android 16 QPR2 (API 36.1)+ only
    callsHistory: false,
  },
});

await CallingxModule.displayIncomingCall(
  'call-id',
  '+123456789',
  'John Doe',
  true,
);
```

## Main APIs

`displayIncomingCall` and `startCall` return a Promise. The other call controls run synchronously and throw synchronously if the native call fails; `getAvailableAudioEndpoints` and `releaseBackgroundTask` never throw.

- `setup(options)` - required before any call action.
- `displayIncomingCall(callId, phoneNumber, callerName, hasVideo)` (async).
- `startCall(callId, phoneNumber, callerName, hasVideo)` (async).
- `setCurrentCallActive(callId)` (sync).
- `answerIncomingCall(callId)` (sync).
- `updateDisplay(callId, phoneNumber, callerName, incoming)` (sync).
- `endCallWithReason(callId, reason)` (sync).
- `setMutedCall(callId, isMuted)` (sync).
- `setOnHoldCall(callId, isOnHold)` (sync).
- `getAvailableAudioEndpoints(callId)` (sync, never throws) - returns `{ endpoints: [], currentEndpoint: null }` on iOS, for unknown calls, or on native errors.
- `requestAudioEndpointChange(callId, endpointId)` (Android, sync).
- `addEventListener(eventName, callback)`.
- `getInitialEvents()` and `getInitialVoipEvents()`.
- `acquireBackgroundTask(owner)` / `releaseBackgroundTask(owner)` (Android, sync) — ref-counted keep-alive task that keeps the JS runtime/timers alive in the background; the underlying HeadlessJS task starts on the first acquire and stops once all owners release.
- `stopService()` (Android, sync) — asks the call service to stop. A request, not a command: the service hosts every call, so it stays alive while any call is registered or is being registered. Use `endCallWithReason(callId, reason)` to tear down an individual call.

When used with the Stream Video SDK, `StreamVideoClient.disconnectUser()` automatically requests native client cleanup on Android after leaving calls. React Native invalidation also requests native cleanup. Applications do not need to invoke a separate Callingx termination method.

`phoneNumber` is the call handle. On iOS with CallKit the handle value is `phoneNumber` and the caller name is `localizedCallerName`. With LiveCommunicationKit the `Handle` value is the caller name when one is given (the system UI shows the value and ignores `displayName`, Apple FB24933340), otherwise `phoneNumber`. Android always wraps it as the opaque Telecom address `<packageName>:<phoneNumber>` (a scheme-less address reboots ColorOS devices); it is never displayed or dialed. The Stream Video SDK passes the call cid on both platforms (used for call-back, see below).

## Migrating from Promise-based call controls

These methods used to return Promises and are now synchronous: `setCurrentCallActive`, `answerIncomingCall`, `updateDisplay`, `endCallWithReason`, `setMutedCall`, `setOnHoldCall`, `getAvailableAudioEndpoints`, `requestAudioEndpointChange`, `acquireBackgroundTask`, `releaseBackgroundTask` and `stopService`.

They return (or throw) synchronously. Replace `await`, `.then()` and `.catch()` with direct calls and `try`/`catch`:

```ts
// before
await CallingxModule.endCallWithReason('call-id', 'local').catch(handleError);

// after
try {
  CallingxModule.endCallWithReason('call-id', 'local');
} catch (e) {
  handleError(e);
}
```

`displayIncomingCall` and `startCall` are unchanged and still return Promises.

## Event names

Call events:

- `answerCall`
- `endCall`
- `didDisplayIncomingCall`
- `didToggleHoldCallAction`
- `didPerformSetMutedCallAction`
- `didReceiveStartCallAction`
- `didPerformDTMFAction`
- `didActivateAudioSession`
- `didDeactivateAudioSession`
- `callBackRequested` (see below)

VoIP events:

- `voipNotificationsRegistered`
- `voipNotificationReceived`

## Calls history and call-back

With `ios.callsHistory` / `android.callsHistory` enabled, calls appear in the system call history
(iOS Recents; Android 16 QPR2+ call log, where the dialer supports VoIP calls). Tapping an entry
opens the app and emits `callBackRequested`:

```ts
CallingxModule.addEventListener('callBackRequested', ({ callId, isVideo }) => {
  // callId: the cid of the original call. Fetch it to get its members and ring them again
  // in a new call. On iOS, calls are reported to CallKit with the cid as their handle.
});
```

The event is sticky: when the tap launched the app, it's delivered to the first listener,
even if that listener subscribes after the event arrived.

On iOS, forward user activities to callingx:

```swift
// application(_:continue:restorationHandler:), and with UIScene also
// scene(_:willConnectTo:options:) (connectionOptions.userActivities) and scene(_:continue:)
_ = Callingx.handle(userActivity) // or StreamVideoReactNative.handle(userActivity)
// (ObjC: +[Callingx handleUserActivity:]; Swift imports it as handle(_:))
```

and add `INStartCallIntent` to `NSUserActivityTypes` in `Info.plist`.

Call-back on iOS needs the default CallKit backend. With `useLiveCommunicationKit`, calls still
appear in Recents, but the handle is the caller name (Apple FB24933340), so `handle(_:)` ignores
the tap and returns `false`.

## Skip the system call UI when the app is in the foreground (iOS 26.4+)

Set `skipIncomingPushInForeground: true` in `setup()` to hide the system call UI for
ringing pushes that arrive while the user is already inside your app. The
push is still delivered to JS via `voipNotificationReceived`, so the app
must show its own ringing UI. Background pushes are unaffected.

Requires iOS 26.4+ (no-op on older versions). Also add this delegate to your
`AppDelegate.swift`:

```swift title="AppDelegate.swift"
private func pushRegistry(
  _ registry: PKPushRegistry,
  didReceiveIncomingVoIPPushWith payload: PKPushPayload,
  metadata: AnyObject,
  withCompletionHandler completion: @escaping () -> Void
) {
  StreamVideoReactNative.didReceiveIncomingVoIPPush(
    payload,
    metadata: metadata,
    completionHandler: completion
  )
}
```

## Notes

- Import from `@stream-io/react-native-callingx`.
- iOS-only helpers: `registerVoipToken`, `fulfillAnswerCallAction`, `fulfillEndCallAction`.
- Android helpers: `canPostNotifications`, `isOngoingCallsEnabled`.
