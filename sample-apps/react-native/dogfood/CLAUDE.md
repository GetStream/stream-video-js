This is the **React Native dogfood app** — an internal testing app for the `@stream-io/video-react-native-sdk`. It exercises all major SDK features: video calls, audio rooms, livestreaming, ringing/push notifications, and chat integration.

## Commands

All commands should be run from this directory (`sample-apps/react-native/dogfood`).

| Action                         | Command                                                                    |
| ------------------------------ | -------------------------------------------------------------------------- |
| First-time setup               | `yarn setup` (installs deps, builds RN SDK dependencies, runs pod-install) |
| Start Metro (with cache reset) | `yarn start`                                                               |
| Run on iOS simulator           | `yarn ios`                                                                 |
| Run on iOS device              | `yarn ios-device`                                                          |
| Run on Android emulator        | `yarn android`                                                             |
| Type-check                     | `yarn build` (runs `tsc`)                                                  |
| Unit tests                     | `yarn test` (Jest + React Native Testing Library)                          |
| Unit tests in CI               | `yarn test-ci` (included in root `yarn test:ci:all`)                       |
| Reinstall iOS pods             | `cd ios && bundle exec pod install`                                        |
| E2E tests (Detox, Android)     | `bundle exec fastlane test_e2e` (see `e2e/README.md`)                      |

Before running the app, the workspace SDK packages must be built first:

```bash
# From monorepo root
yarn build:all
# Or just the RN dependencies
yarn build:react-native:deps
```

If Metro has module resolution issues, always start with `yarn start` (which includes `--reset-cache`).

## Gotchas and conventions

`StaticNavigationService` (`src/utils/staticNavigationUtils.ts`) provides navigation access outside React components — it polls until the navigation ref is ready and auth info is set. Used by push notification handlers and deep links.

### Call state hooks

Import call state hooks (`useParticipants()`, `useMicrophoneState()`, `useCameraState()`, `useCallCallingState()`) directly from the SDK instead of destructuring `useCallStateHooks()`, so React Compiler can optimize the component.

### Push notifications

Push config is set in `src/utils/setPushConfig.ts` and **must run at app startup** (before any React rendering) because the app can be opened from a dead state via push. Uses:

- iOS: APNs via `react-native-voip-push-notification` + `PushNotificationIOS` (provider: `rn-apn-video`)
- Android: FCM via `@react-native-firebase/messaging` + Notifee for notification display (provider: `rn-fcm-video`)

`createStreamVideoClient` in `setPushConfig.ts` creates a video client from persisted MMKV credentials when handling push in the background.

Firebase listeners are platform-split: `setFirebaseListeners.android.ts` (handles background/foreground FCM messages) vs `setFirebaseListeners.ts` (no-op on iOS).

### Environment configuration

`AppEnvironment` type: `'pronto' | 'pronto-staging' | 'demo' | 'video-moderation' | 'stream-benchmark'`. Environment is selectable in dev mode (enabled by 3-tap secret on login screen). Local SFU support overrides SFU URLs via Axios response transformer in `VideoWrapper`.

### Test IDs

`src/constants/TestIds.ts` holds test identifier enums for buttons/components, used by the Detox e2e suite in `e2e/`. Keep them stable.

### Translations

Every `t()` call site passes a dotted key plus its English copy inline —
`t('joinMeeting.join.label', 'Join Call')` — so the app ships no dictionary and `<StreamVideo>`
takes no `translations` prop. Add a non-English locale by registering a dictionary on the same
`Streami18n` instance.

`useI18n().t` is typed to the SDK's key catalog (`packages/react-native-sdk/src/i18n/keys.ts`), so
an app-owned key will not compile through it. Components that render app copy use
`src/hooks/useAppI18n.ts` instead, which widens `t` — the single, greppable place where that check
is given up. A component that renders only SDK copy (e.g. `common.you.label`) keeps `useI18n`.
Keys are `namespace.thing.modality` with the modality leaf one of
`.label` / `.ariaLabel` / `.title` / `.description` / `.text`, and the first argument must always be
a literal so the key stays visible to the type checker and to catalog tooling.
