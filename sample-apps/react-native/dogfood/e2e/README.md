# Android ringing tests

The Detox tests drive the dogfood app against Stream’s demo environment. Each test signs in with a fresh test user. A Node process rings the device, then the tests check the call result on the server and inspect Android’s notifications and Callingx service.

| Suite                                 | Scenarios                                                                                                                                                                         |
| ------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `RingingTests.e2e.ts`                 | Repeated declines, accept after a decline, repeated accept and hang-up, logout and login as a different user, a ring with delayed settings, and push delivery on the lock screen. |
| `ReactNativeInvalidationTests.e2e.ts` | Reload React Native while idle, ringing, dialing, or in a call. Check that the Android process survives, stale calls end, and the same user can accept, dial, and join a meeting. |

## Run on Android

Use Node 24, JDK 17 or 21, and the Android SDK. Keep the dogfood app in its default `demo` environment and use English for the device and app. Start with a dedicated emulator or test device. The tests install the sample, change its signed-in user, and place demo calls.

From the repository root, install and build the app’s workspace dependencies.

```sh
yarn install --immutable
yarn build:react-native:deps
cd sample-apps/react-native/dogfood
```

To run both suites on an attached device or a running emulator, set its serial from `adb devices`.

```sh
export DETOX_ADB_NAME=YOUR_DEVICE_SERIAL
yarn e2e:build -c android.att.release
yarn e2e:test -c android.att.release
```

To run one suite, append its path to the test command, for example `e2e/tests/ReactNativeInvalidationTests.e2e.ts`. To have Detox start an existing AVD, set `DETOX_AVD_NAME` and use `android.emu.release`. A release APK includes the JavaScript bundle. For a debug APK use `android.att.debug` and keep `yarn start` running in the dogfood directory.

## Lock-screen push delivery

The optional lock-screen test declines three different incoming calls through Android’s notification shade without unlocking or restarting the app. It checks that the server recorded each rejection and that Android removed the notification.

1. Use a dedicated device with Google Play services, working FCM registration, notification permission, and an English-language **swipe** lock screen. Allow full-screen calling notifications if prompted.
2. Set `RING_BY_PUSH` to `true` in `src/utils/ignoreRingEventsFromWebSocket.ts`. This makes the test user ignore WebSocket rings so the test exercises push delivery.
3. Rebuild and run the ringing suite.

```sh
export DETOX_ADB_NAME=YOUR_DEVICE_SERIAL
yarn e2e:build -c android.att.release
RUN_LOCK_SCREEN_E2E=1 yarn e2e:test -c android.att.release e2e/tests/RingingTests.e2e.ts
```

Restore `RING_BY_PUSH` to `false` for ordinary runs. CI skips the lock-screen case because its emulator has no FCM delivery. The other cases run in the Android ringing workflow on relevant pull requests to `release-v1`.
