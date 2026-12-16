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
`expo-notifications` or `@react-native-firebase/messaging`), that service wins,
so Stream's own service never sees the rotated token. To keep tokens in sync the
plugin auto-detects that service and generates a small subclass of it,
`StreamVideoMessagingService`, that forwards the token to Stream and still calls
`super` so your own handling runs. The generated subclass only overrides
`onNewToken` — ring is handled by `StreamMessagingReceiver`, as described above,
so it never touches `onMessageReceived`.

You usually do not configure anything:

- **Your app has no other FCM service** — Stream's `StreamMessagingService`
  (priority `-107`) is the only one, wins, and forwards the token automatically.
- **`expo-notifications` or `@react-native-firebase/messaging` is installed** —
  the plugin auto-detects it and generates the token-forwarding subclass for you.

Use the `androidMessagingServiceBaseClass` plugin option to point at a specific
`FirebaseMessagingService` (a fully-qualified class name), or set it to `null`
to opt out of the generated subclass entirely. If you opt out and your own
service wins, forward the token yourself with one line:

```kotlin
override fun onNewToken(token: String) {
  StreamMessagingHelper.forwardNewToken(token)
  // ... plus your own SDKs
}
```

The SDK also re-registers the current token on every app start, so even without
that line tokens still sync — just delayed to the next start.

### iOS

### `Info.plist`

Adds `audio` to the `UIBackgroundModes` in Info.plist as:

```xml
<key>UIBackgroundModes</key>
<array>
  <string>audio</string>
</array>
```
