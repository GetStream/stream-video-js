# Switching microphone profiles during a call

On a call with HiFi audio enabled, `call.microphone.setAudioBitrateProfile()` can switch between voice and music while connected on Android. On iOS it must still be called before joining.

```ts
import { type Call, SfuModels } from '@stream-io/video-react-native-sdk';

async function setMusicMode(call: Call, enabled: boolean) {
  const { AudioBitrateProfile } = SfuModels;
  await call.microphone.setAudioBitrateProfile(
    enabled
      ? AudioBitrateProfile.MUSIC_HIGH_QUALITY
      : AudioBitrateProfile.VOICE_STANDARD_UNSPECIFIED,
  );
}
```

## How it works

It reuses the web path: the profile updates the capture constraints, then the microphone is unpublished, captured again and published on the same sender. The listener hears a short gap, and the SFU sees a brief mute.

Android needs one extra step. WebRTC's speech processing (`goog*` constraints) is set per audio source, but the platform layer below it belongs to the call's ADM: the `AudioRecord` source and the hardware AEC/NS. Right before the new capture, `MicrophoneManager.getStream` asks native code to switch the ADM (`globalThis.streamRNVideoSDK.callManager.setMicrophoneMusicMode`). Native code skips the request when the started call is already in that mode:

| Mode  | `AudioRecord` source  | Hardware AEC/NS    |
| ----- | --------------------- | ------------------ |
| Music | `MIC`                 | Off                |
| Voice | `VOICE_COMMUNICATION` | On from Android 10 |

A listener call (`audioRole: 'listener'`) ignores the request: its audio mode and its microphone setup stay as the call was built.

The ADM setters come from [GetStream/webrtc#112](https://github.com/GetStream/webrtc/pull/112), which needs `stream-video-webrtc-android` 145.19.0 or later. They change the running capture without recreating the ADM. When capture is idle, Android has no hardware effects to toggle yet, so the change is applied when the next recording starts.

A profile chosen while muted applies on the next unmute. A profile chosen before joining is sent to native code when the call starts its audio (`callManager.start({ musicMode })`), before `start()` sets the phone's audio mode. It is sent for voice too, so a music request left by an earlier call that never started its audio is replaced.

## Verify on devices

Join the same HiFi-enabled call with two devices. In the dogfood app, play music near the Android device and use **More → Switch microphone to music**, then switch back, while the other device listens. Repeat while muted, with a Bluetooth headset, and across a reconnect.

References: [AND-1511](https://linear.app/stream/issue/AND-1511), [AND-1485](https://linear.app/stream/issue/AND-1485), [stream-video-android#1787](https://github.com/GetStream/stream-video-android/pull/1787).
