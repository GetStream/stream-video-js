# 0001: A Communicator call with a Bluetooth headset always uses SCO

- **Status:** Accepted
- **Decided:** 2026-12-18, during RN-555 (HiFi / music mode on React Native Android, PR #2688)
- **Platform:** Android, calls the SDK routes itself (not handled by Android Telecom)

## Decision

| Audio role                                                   | Bluetooth headset link                         | Audio mode                                            |
| ------------------------------------------------------------ | ---------------------------------------------- | ----------------------------------------------------- |
| **Communicator** (talks and listens)                         | **SCO**, in voice **and** in HiFi / music mode | `MODE_IN_COMMUNICATION` while the headset is selected |
| **Listener** (only listens, for example a livestream viewer) | **A2DP**, picked by Android                    | `MODE_NORMAL`                                         |

HiFi / music mode does not change this. A Communicator in music mode uses `MODE_NORMAL` only for the speaker, the earpiece and wired headsets. When a Bluetooth headset is selected, the call stays in call mode, because SCO only runs in call mode.

## Why

- Bluetooth headsets have two ways to carry audio:
  - **SCO** (the call link) carries sound both ways: the headset's speaker **and its microphone**. The sound quality is phone-call quality.
  - **A2DP** (the media link) carries sound one way only: high-quality playback, **no microphone**.
- A Communicator talks, so it needs the headset's microphone. With A2DP, the phone's own microphone records, and the other side hears the phone lying on the table instead of the headset the person is wearing.
- Music-quality playback over Bluetooth is not a goal for a Communicator. Being heard through the headset matters more.
- A Listener never sends audio, so it does not need a microphone, and A2DP gives it the better playback.

## Options we rejected

- **A2DP for a Communicator in HiFi / music mode.** This was the first version of PR #2688. In testing, the phone's microphone recorded instead of the headset's. Removed in commit `a5e0d7a8e`.

## What this means for the code

- Anything that changes the audio mode or the route for a Communicator must keep call mode while a Bluetooth headset is selected, also in music mode.
- The call-mode keep-alive (Android 11+ drops call mode after about 6 seconds when nothing plays on the call path) must also run on every path that ends in SCO. The bug the reviewer found in #2688 was this: a headset that connects in the middle of a HiFi call got call mode but no keep-alive ([review comment](https://github.com/GetStream/stream-video-js/pull/2688#discussion_r4980337745)).
- A Listener must not start SCO or switch the audio mode when a device is plugged in or removed.

## Where it is enforced

In `android/src/main/java/com/streamvideo/reactnative/audio/AudioDeviceManager.kt`:

- `getVoiceOrMusicAudioMode()`: returns `MODE_NORMAL` only in music mode **and** when the route is not Bluetooth. Otherwise it returns `MODE_IN_COMMUNICATION`.
- `shouldHoldCommunicationMode()`: runs the keep-alive for a Communicator whenever `getVoiceOrMusicAudioMode()` asks for call mode, so a Bluetooth headset in music mode is covered too.
- `enterCallModeForBluetooth()`: puts a Communicator in call mode before the headset's SCO link opens, in voice and in music mode.
- `setup()` and `start()`: a Listener gets `MODE_NORMAL`, and only a Communicator starts the SDK's Bluetooth handling (`bluetoothManager.start()`). Android itself routes a Listener's media to the headset over A2DP.
- `updateAudioDeviceState()`: returns early for a Listener, so plugging in a headset doesn't switch its route or mode (PR #2747).

## Not covered by this record

- **Calls handled by Android Telecom:** Telecom owns the route and the audio mode, and the SDK does not choose SCO or A2DP there.
- **iOS:** the audio session decides the Bluetooth route. This record is Android only.
