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
  /** The call that owns the session: a regular call, a CallKit/LCK call, or none. */
  sessionOwner: 'sdk' | 'system' | 'none';
  /** An interruption (phone call, Siri, alarm) holds the owning call's audio. */
  isInterrupted: boolean;
  /** Input port types `>` output port types, e.g. `MicrophoneBuiltIn>Speaker`. */
  route: string;
  /** Anything but `granted` makes the SDK use an output-only `.playback` session. */
  micPermission: 'granted' | 'denied' | 'undetermined' | (string & {});
};

/**
 * Emitted by the iOS in-call manager when it configures, activates or
 * re-activates the audio session of a regular call, when a CallKit/LCK call's
 * session becomes active (`sessionActivated`), when a regular call's start or
 * release went through only after a CallKit/LCK call handed the session over
 * (`startDelayed` / `releaseDelayed`), when a regular call took its session
 * back after a CallKit/LCK call's takeover (`sessionReclaimed`), or when an
 * audio device module call fails. Failures would otherwise only be visible in the native device
 * logs.
 */
export type IOSAudioSessionDiagnosticEvent = Partial<IOSAudioSessionState> & {
  event:
    | 'sessionActivated'
    | 'sessionReactivated'
    | 'sessionReactivateError'
    | 'sessionReactivateRefused'
    | 'sessionTimeout'
    | 'startError'
    | 'startDelayed'
    | 'releaseDelayed'
    | 'sessionReclaimed'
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
  /**
   * `sessionReactivate*`: the signal that ran the re-activation.
   * `startDelayed` / `releaseDelayed` / `sessionReclaimed`: the signal it went
   * through on.
   */
  trigger?: string;
  /** `sessionReactivateError` only: failed re-activations in a row. */
  attempt?: number;
};

export type StreamInCallManagerConfig =
  | {
      audioRole: 'communicator';
      deviceEndpointType?: DeviceEndpointType;
    }
  | {
      audioRole: 'listener';
    };
