export type AudioDeviceEndpointType =
  | 'Bluetooth Device'
  | 'Earpiece'
  | 'Speaker'
  | 'Wired Headset'
  | 'Unknown'
  | (string & {});

/**
 * A selectable audio output device.
 *
 * Devices are identified by a stable {@link AudioDevice.id} — never by name —
 * so two devices that share a display name (e.g. two "AirPods Pro") never
 * collide. On iOS the id is the `AVAudioSessionPortDescription.uid`
 * (or the synthetic `'speaker'` / `'earpiece'` for the built-in outputs).
 * On Android it is the `AudioDeviceInfo.id` for SDK-managed routing, or the
 * Telecom endpoint id (a `CallEndpointCompat` identifier) when the call is
 * Telecom-managed via callingx — stable for the lifetime of that call.
 */
export type AudioDevice = {
  /** Stable, unique device identifier. Pass this to `callManager.audioDevices.select()`. */
  id: string;
  /** Human-readable label for display (e.g. "AirPods Pro", "Speaker"). Not stable — do not use as a key. */
  name: string;
  /** The kind of endpoint, useful for picking an icon. */
  type: AudioDeviceEndpointType;
};

/**
 * The current audio-output device state. Returned by
 * `callManager.audioDevices.getStatus()` and the `useAudioDeviceStatus()` hook.
 */
export type AudioDevicesState = {
  /** All currently available output devices. */
  devices: AudioDevice[];
  /** The id of the active device, matching one of `devices[].id` (when known). */
  selectedDeviceId?: string;
  /** The endpoint type of the active device. */
  currentEndpointType: AudioDeviceEndpointType;
};

/**
 * What `callManager` returns for a request. `success: false` comes with a message that says why
 * the request did not work, or worked only in part. The promise never rejects.
 */
export type CallManagerResult =
  { success: true } | { success: false; message: string };

export type AudioRole = 'communicator' | 'listener';
export type DeviceEndpointType = 'speaker' | 'earpiece';

export type IOSAudioInterruptionEvent = {
  source: 'callmanager' | 'callingx';
  phase: 'began' | 'ended';
  reason?: 'default' | 'builtInMicMuted' | 'routeDisconnected' | (string & {});
  shouldResume?: boolean;
};

/**
 * Compact snapshot of the iOS shared `AVAudioSession`.
 */
export type IOSAudioSessionState = {
  /** Category without the `AVAudioSessionCategory` prefix, e.g. `PlayAndRecord`. */
  category: string;
  /** Mode without the `AVAudioSessionMode` prefix, e.g. `VoiceChat`. */
  mode: string;
  /** `AVAudioSession.CategoryOptions` raw value. */
  options: number;
  isActive: boolean;
  isOtherAudioPlaying: boolean;
  callingxOwnsSession: boolean;
  /** Input port types `>` output port types, e.g. `MicrophoneBuiltIn>Speaker`. */
  route: string;
  /** Anything but `granted` makes the SDK use an output-only `.playback` session. */
  micPermission: 'granted' | 'denied' | 'undetermined' | (string & {});
};

/**
 * Emitted by the iOS in-call manager when it configures or activates the audio
 * session for a (non-CallKit) call, or when an audio device module call fails.
 * Failures would otherwise only be visible in the native device logs.
 */
export type IOSAudioSessionDiagnosticEvent = Partial<IOSAudioSessionState> & {
  event:
    | 'sessionActivated'
    | 'startError'
    | 'startNoAudioDeviceModule'
    | 'engineEnableApplied'
    | 'engineEnableError'
    | 'startPlayoutError'
    | 'setMuteModeError'
    | 'setRecordingAlwaysPreparedModeError'
    | (string & {});
  error?: string;
  /** `setMuteModeError` only. */
  muteMode?: number;
  /** `setRecordingAlwaysPreparedModeError` only. */
  enabled?: boolean;
  /** Native result code of the failed call. */
  result?: number;
};

export type StreamInCallManagerConfig =
  | {
      audioRole: 'communicator';
      deviceEndpointType?: DeviceEndpointType;
      /**
       * Joins the call with the microphone set to music (HiFi) when `true`, or to voice when
       * `false`. HiFi audio must be enabled for the call, otherwise the call joins in voice.
       * A profile picked with `call.microphone.setAudioBitrateProfile()` before the join wins.
       * To change it during the call, use `call.microphone.setAudioBitrateProfile()`.
       */
      musicMode?: boolean;
      /**
       * Asks for stereo playback in a call that also uses the microphone. Defaults to `false`.
       *
       * On Android, `true` plays the call as media instead of as a voice call. iOS ignores the
       * value and plays in mono. The phone's echo and noise filters stay on. Change it during
       * the call with `callManager.enableStereo()`.
       */
      enableStereo?: boolean;
    }
  | {
      audioRole: 'listener';
      /**
       * Plays the call in stereo when the host sends stereo audio, with the phone's echo and
       * noise filters off. Defaults to `true`.
       *
       * `false` plays the call like a voice call, with the filters on: in mono on iOS. On
       * Android it does not force mono, so stereo audio can still play in stereo. Change it
       * during the call with `callManager.enableStereo()`.
       */
      enableStereo?: boolean;
    };
