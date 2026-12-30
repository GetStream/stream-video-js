# Expo config plugin

This config plugin applies the native changes that `@stream-io/video-react-native-sdk` needs in an Expo app.

After installing `@stream-io/video-react-native-sdk`, add the plugin to the `app.json` or `app.config.js` of your project:

```json
{
  "expo": {
    "plugins": [
      [
        "@stream-io/video-react-native-sdk",
        {
          "ringing": true,
          "androidKeepCallAlive": true
        }
      ]
    ]
  }
}
```

All options are optional; without any, add the plugin by name only. Then regenerate the native projects and run the app:

```sh
npx expo prebuild --clean
npx expo run:android
npx expo run:ios
```

Run `npx expo prebuild --clean` again whenever you change the options. See the [Expo installation guide](https://getstream.io/video/docs/react-native/setup/installation/expo/) for the full setup.

## Options

The options are described in the guide of the feature they belong to:

- [Ringing calls](https://getstream.io/video/docs/react-native/advanced/incoming-calls/ringing-setup/expo/)
- [Custom CallKit ringtone and icon](https://getstream.io/video/docs/react-native/advanced/incoming-calls/callkit-optional-setup/)
- [Custom Android ringtone](https://getstream.io/video/docs/react-native/advanced/incoming-calls/android-custom-ringtone/)
- [Keeping the call alive in the background](https://getstream.io/video/docs/react-native/guides/keeping-call-alive/)
- [Screen sharing](https://getstream.io/video/docs/react-native/guides/screensharing/expo/)
- [Picture in picture](https://getstream.io/video/docs/react-native/ui-cookbook/picture-in-picture/)
- [Noise cancellation](https://getstream.io/video/docs/react-native/guides/noise-cancellation/)

## Changes

The plugin makes the following changes to the native projects.

### Android

#### Permissions

| When                                          | Permissions                                                                                       |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------- |
| Always                                        | `BLUETOOTH`, `BLUETOOTH_CONNECT`, `BLUETOOTH_ADMIN`, `WAKE_LOCK`                                  |
| `androidKeepCallAlive` or `enableScreenshare` | `POST_NOTIFICATIONS`, `FOREGROUND_SERVICE`                                                        |
| `androidKeepCallAlive`                        | `FOREGROUND_SERVICE_CAMERA`, `FOREGROUND_SERVICE_MICROPHONE`, `FOREGROUND_SERVICE_MEDIA_PLAYBACK` |
| `enableScreenshare`                           | `FOREGROUND_SERVICE_MEDIA_PROJECTION`                                                             |

The foreground service that keeps calls alive is declared in the SDK's own manifest, so the plugin doesn't add it.

#### Incoming call (FCM) handling

Incoming `call.ring` pushes are handled by `StreamMessagingReceiver`, which the
`react-native-callingx` library manifest declares and the build merges into your
app. It receives the push through the `com.google.android.c2dm.intent.RECEIVE`
broadcast that Google Play services sends to **every** registered receiver, so
ringing works no matter which `FirebaseMessagingService` your app resolves. You
do not need to configure anything for ringing.

**FCM token updates.** Android delivers `onNewToken` only to the single winning
`FirebaseMessagingService`. If your app has its own FCM service (such as
`expo-notifications` or `@react-native-firebase/messaging`), that service wins
over Stream's `StreamMessagingService` (priority `-107`). You still do not need
to configure anything: the SDK registers the current FCM token with Stream when
the user connects and again every time the app returns to the foreground, so a
rotated token reaches Stream without any native code.

To send a rotated token to Stream the moment it changes, forward it from your
own service's `onNewToken`:

```kotlin
override fun onNewToken(token: String) {
  StreamMessagingHelper.forwardNewToken(token)
  // ... plus your own SDKs
}
```

#### `gradle.properties`

Adds Stream's Maven repository to `android.extraMavenRepos`. `@stream-io/react-native-webrtc` 156.0.0 and later depends on `io.getstream:stream-video-webrtc-android`, which is published there instead of Maven Central. Repositories already listed in the property are kept.

```properties
android.extraMavenRepos=[{"url":"https://stream-io-repo.com"}]
```

### iOS

#### `Info.plist`

Adds these `UIBackgroundModes`:

| When                                      | Background modes                                     |
| ----------------------------------------- | ---------------------------------------------------- |
| Always                                    | `audio`                                              |
| `ringing`                                 | `voip`, `fetch`, `processing`, `remote-notification` |
| `iosKeepCallAlive` or `enableScreenshare` | `voip`                                               |
| `enableNonRingingPushNotifications`       | `remote-notification`                                |

With `ringing`, it also adds `INStartCallIntent` to `NSUserActivityTypes`, so that calling back from Recents works.
