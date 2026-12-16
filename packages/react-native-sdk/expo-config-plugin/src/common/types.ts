export type ConfigProps =
  | {
      ringing?: boolean;
      enableNonRingingPushNotifications?: boolean;
      androidPictureInPicture?: boolean;
      androidKeepCallAlive?: boolean;
      iosKeepCallAlive?: boolean;
      enableScreenshare?: boolean;
      addNoiseCancellation?: boolean;
      appleTeamId?: string;
      iOSEnableMultitaskingCameraAccess?: boolean;
      /** Path to a custom ringtone file for iOS CallKit (relative to project root). Supported: .caf, .aiff, .m4a, .wav */
      iosRingtone?: string;
      /** Path to a custom CallKit icon PNG file for iOS (relative to project root). Must be a template image (monochrome). */
      iosCallKitIcon?: string;
      /** Path to a custom ringtone file for Android incoming calls (relative to project root). Supported: .mp3, .ogg, .wav, .m4a */
      androidRingtone?: string;
      /**
       * Path(s) to the sounds played by the `useRingtone` hook on iOS, relative to the
       * project root. Supported: .caf, .aiff, .m4a, .wav. The files are copied into the app
       * bundle; reference them by name from the hook.
       */
      iosCallSounds?: string | string[];
      /**
       * Path(s) to the sounds played by the `useRingtone` hook on Android, relative to
       * the project root. Supported: .mp3, .ogg, .wav, .m4a. The files are copied into
       * `res/raw` with normalized names; reference them by name from the hook.
       */
      androidCallSounds?: string | string[];
      /**
       * Controls the Android FCM messaging-service that the plugin generates to
       * forward rotated FCM tokens to Stream.
       *
       * Incoming `call.ring` pushes do NOT depend on this option: they are
       * handled by `StreamMessagingReceiver` (declared in the
       * `react-native-callingx` library manifest, which merges into your app),
       * which receives the push through the `com.google.android.c2dm.intent.RECEIVE`
       * broadcast that reaches every receiver whichever `FirebaseMessagingService`
       * wins. The generated service only overrides `onNewToken` (to forward the
       * token), never `onMessageReceived`.
       *
       * Android delivers `onNewToken` only to the single winning
       * `FirebaseMessagingService`. If the app has its own FCM service (such as
       * `expo-notifications` or `@react-native-firebase/messaging`), the plugin
       * generates a subclass of it, makes that subclass the single
       * `MESSAGING_EVENT` handler, and the subclass forwards the token to Stream
       * while still calling `super` so the app's own handling runs.
       *
       * - **omitted** — auto-detect: if `expo-notifications` or
       *   `@react-native-firebase/messaging` is installed, the plugin generates a
       *   token-forwarding subclass of its service
       *   (`expo.modules.notifications.service.ExpoFirebaseMessagingService` is
       *   preferred if both are present); if neither is installed, nothing is
       *   generated and Stream's own `StreamMessagingService` (priority `-107`)
       *   forwards the token.
       * - **`null`** — opt out: no generated service, even when a known FCM
       *   service is installed.
       * - **a fully-qualified class name** (package + class) — generate a subclass
       *   of that specific `FirebaseMessagingService`, e.g.
       *   `"io.invertase.firebase.messaging.ReactNativeFirebaseMessagingService"`.
       */
      androidMessagingServiceBaseClass?: string | null;
    }
  | undefined;
