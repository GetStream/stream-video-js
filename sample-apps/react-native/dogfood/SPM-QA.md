# iOS QA: CocoaPods vs Swift Package Manager

Device QA of the Stream iOS libraries in both build modes, running the same JS entry, `index.spm.js`: the
`STREAM_SPM_SMOKE` check on launch plus the QA screen in `spm-qa/`. The full dogfood app cannot run under SPM
(mmkv/nitro, chat, vision-camera and others ship no `Package.swift`), so the QA screen imports only the SDK,
the 4 Stream libs and the deps linked in both modes (svg, netinfo, gesture-handler, reanimated,
safe-area-context).

## Build and install

Prerequisites (repo root): `yarn install && yarn build:react-native:deps`. Find the device UDID with
`xcrun devicectl list devices` (device unlocked, paired, Developer Mode on). Both scripts build Release,
sign with automatic signing and the project's `DEVELOPMENT_TEAM` (override with `DEVELOPMENT_TEAM=<team>`;
`-allowProvisioningUpdates` needs that team's account in Xcode) and install the app without launching it.
Both install the same bundle id (`io.getstream.rnvideosample`), so the second install replaces the first.

1. CocoaPods (run first):

   ```sh
   sample-apps/react-native/dogfood/scripts/ios-pods-device-build.sh <udid>
   ```

   Runs `pod install` and builds the committed workspace with `ENTRY_FILE=index.spm.js` (read by the
   "Bundle React Native code and images" phase, `react-native-xcode.sh`). Don't commit the Podfile.lock churn.

2. Swift Package Manager:

   ```sh
   DEVICE=<udid> ENTRY_FILE=index.spm.js sample-apps/react-native/dogfood/scripts/ios-spm-build.sh Release
   ```

   Builds a throwaway copy in `sample-apps/react-native/dogfood-spm/` (gitignored) switched to SPM.

Simulator check without a device (CI-style; the QA screen connects a random user and joins call `spm-qa`):
`SMOKE=1 QA_AUTOJOIN=1 ENTRY_FILE=index.spm.js scripts/ios-spm-build.sh Release` waits for
`STREAM_SPM_SMOKE_OK` and `STREAM_QA join ok`. The auto-join disables camera and microphone first: on a
simulator the join's device setup otherwise never finishes (no camera, unanswered mic permission prompt).
On a device, answer the camera/microphone prompts on the first join; `STREAM_QA join ok` comes after them.

## Logs

Every QA action logs `STREAM_QA <feature> ok|fail <detail>` (JS `console.log`) and shows the last one on
screen. Capture once per session (duplicate captures can freeze the device):

```sh
idevicesyslog -u <udid> -p StreamReactNativeVideoSDKSample | grep -E 'STREAM_(QA|SPM_SMOKE)'
```

or Console.app filtered on `STREAM_QA`.

## QA screen

- **Connect**: user id (default `spm-qa-<random>`), environment `pronto` (VoIP push works for development-signed builds; token from
  `src/modules/helpers/createToken.ts`). The connected user id is kept in NSUserDefaults (React Native
  `Settings`) so a ringing push can rebuild the client after the app was killed; **Disconnect** forgets it.
- **Lobby**: call id (default `spm-qa`) + **Join**, ring user id + **Ring user**, audio and thermal buttons,
  **Backend** switch (LiveCommunicationKit / CallKit, applies on next launch), **Disconnect**.
- **In call**: the SDK `CallContent` with a debug panel below it (NC, filters, audio, thermal, screen share,
  Leave). Ringing calls render `RingingCallContent`, with the same debug panel once accepted.

## Checklist

Run every row in CocoaPods mode first, then in SPM mode; both must log the same lines. Use 2 devices or
another client (e.g. https://pronto.getstream.io) for the other side.

| #   | Area                | Steps                                                                                           | Expected log                                                                                                                                                                                                              |
| --- | ------------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 1   | Launch              | Open the app                                                                                    | `STREAM_SPM_SMOKE_OK` (no `STREAM_SPM_SMOKE_FAIL`)                                                                                                                                                                        |
| 2   | Connect             | Connect                                                                                         | `STREAM_QA connect ok <userId>`                                                                                                                                                                                           |
| 3   | Basic call          | Join `spm-qa`; join the same call from a second client; check audio + video both ways           | `STREAM_QA join ok default:spm-qa`, `STREAM_QA calling-state ok default:spm-qa joined`, `STREAM_QA event ok default:spm-qa call.session_participant_joined`                                                               |
| 4   | Audio routing       | Speaker off, Speaker on, Audio status; connect AirPods/wired headset and use Route picker       | `STREAM_QA audio-earpiece ok`, `STREAM_QA audio-speaker ok`, `STREAM_QA audio-status ok <endpoint> <devices>`, `STREAM_QA audio-route-picker ok`                                                                          |
| 5   | Screen share        | Tap the screen share button, start the broadcast (with audio), play a video with sound; stop it | `STREAM_QA screenshare ok started` / `STREAM_QA screenshare ok stopped`; remote side sees the screen and hears its audio                                                                                                  |
| 6   | Ringing, foreground | Ring user B from A while B is in the foreground; accept on B; repeat and decline                | A: `STREAM_QA ring-start ok <cid> -> <B>`, `STREAM_QA ring ok outgoing <cid>`; B: `STREAM_QA ring ok incoming <cid>`, `STREAM_QA calling-state ok <cid> joined` (accept) / `... left` (decline)                           |
| 7   | Ringing, background | As 6 with B's app in the background; accept and decline from the system call UI                 | B: `STREAM_QA ring ok incoming <cid>`, `STREAM_QA calling-state ok <cid> joined` / `... left`                                                                                                                             |
| 8   | Ringing, killed     | As 6 with B's app killed (B connected before); accept and decline from the system UI            | B (after launch by the push): `STREAM_SPM_SMOKE_OK`, `STREAM_QA connect ok <B>`, `STREAM_QA ring ok incoming <cid>`, `STREAM_QA calling-state ok <cid> joined` (accept)                                                   |
| 9   | Recents callback    | CallKit backend only (row 10). After a ringing call, open Phone > Recents, tap the app's entry  | `STREAM_QA callback ok <old cid> -> <new cid>`, then `STREAM_QA ring ok outgoing <new cid>`                                                                                                                               |
| 10  | LCK vs CallKit      | Tap Backend to switch, relaunch, repeat 6-8                                                     | `STREAM_QA backend ok callkit after relaunch` / `... lck after relaunch`; the system UI matches the backend (LiveCommunicationKit needs iOS 17.4+, else CallKit)                                                          |
| 11  | Noise cancellation  | In a call, tap NC on, then NC off (needs NC enabled for the call type)                          | `STREAM_QA nc-toggle ok`, `STREAM_QA nc ok enabled=true` / `enabled=false`; `STREAM_QA nc fail not supported ...` when the call type has no NC                                                                            |
| 12  | Video filters       | Blur, Virtual bg, Filters off                                                                   | `STREAM_QA filters-blur ok`, `STREAM_QA filters ok current={"blur":"heavy"}`, `STREAM_QA filters-image ok`, `STREAM_QA filters ok current={"image":...}`, `STREAM_QA filters-off ok`, `STREAM_QA filters ok current=null` |
| 13  | PiP                 | In a call with remote video, go to the home screen; come back                                   | `STREAM_QA pip ok entered` / `STREAM_QA pip ok exited`                                                                                                                                                                    |
| 14  | Thermal             | Tap Thermal; heat the device (long call with video)                                             | `STREAM_QA thermal ok NOMINAL` (or `FAIR` ...), `STREAM_QA thermal ok changed <state>`                                                                                                                                    |
| 15  | Events              | Remote participant joins/leaves, mutes, ends the call                                           | `STREAM_QA event ok <cid> call.session_participant_joined` / `call.session_participant_left` / `call.ended` ...                                                                                                           |
| 16  | Leave               | Leave (debug panel) or hang up                                                                  | `STREAM_QA leave ok`, `STREAM_QA calling-state ok <cid> left`                                                                                                                                                             |
