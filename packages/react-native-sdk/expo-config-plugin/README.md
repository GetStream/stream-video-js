This config plugin is built to auto configure the `@stream-io/video-react-native-sdk` with the native changes.

After installing the `@stream-io/video-react-native-sdk` you can simply add the plugin in the `app.json` or `app.config.js` of your project as:

```json
{
  "expo": {
    "plugins": ["@stream-io/video-react-native-sdk"]
  }
}
```

Next you can run the code using `yarn run android` and `yarn run ios`.

## Changes

The plugin adds the following native changes to the code.

### Android

#### `AndroidManifest.xml`

Add service named `app.notifee.core.ForegroundService`.

```xml
<service android:name="app.notifee.core.ForegroundService" android:stopWithTask="true" android:foregroundServiceType="shortService"/>
```

The `@stream-io/video-react-native-sdk` also adds the appropriate android permissions such as `POST_NOTIFICATIONS`, `FOREGROUND_SERVICE`, `BLUETOOTH`, `BLUETOOTH_ADMIN` and `BLUETOOTH_CONNECT` to the `AndroidManifest.xml`.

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

### `Info.plist`

Adds `audio` to the `UIBackgroundModes` in Info.plist as:

```xml
<key>UIBackgroundModes</key>
<array>
  <string>audio</string>
</array>
```
