import { TurboModuleRegistry, type TurboModule } from 'react-native';

import type { EventEmitter } from 'react-native/Libraries/Types/CodegenTypes';

/**
 * Android implementation is [StreamInCallManagerModule.kt]
 */

export interface Spec extends TurboModule {
  /** `'communicator'` or `'listener'`. Must be set before `start()`. */
  setAudioRole(role: string): void;

  /** `'speaker'` or `'earpiece'`. Must be set before `start()`. */
  setDefaultAudioDeviceEndpointType(type: string): void;

  /** Android only. Must be set before `start()`. */
  setTelecomManagedMode(enabled: boolean): void;

  /** Android only. Sticky for the process lifetime. */
  setDisableCommunicationModeWorkaround(disabled: boolean): void;

  /**
   * Turns stereo playback on or off. Before `start()` it sets the playback for the call. After
   * `start()` it switches the running call.
   *
   * On Android it switches how the call is played: as media when on, as a voice call when off.
   * The WebRTC layer asks for stereo output in both cases, because the `PeerConnectionFactory`
   * is always built with `setUseStereoOutput(true)`. iOS <TODO Artem>
   */
  setEnableStereoAudioOutput(enable: boolean): void;

  /**
   * Android only. Switches the live call ADM between voice and music capture:
   * the `AudioRecord` source, the hardware AEC/NS and the phone's audio mode.
   * Takes effect without recreating the ADM. Does nothing when a running call
   * is already in that mode, or in a listener call.
   *
   * Called from two places, both during a join:
   * - `callManager.start()` (`registerSDKGlobals.ts`), once, before `start()`, so the call
   *   opens in the right audio mode, also when the mic is off at join. It sends voice
   *   too, so a music request left by an earlier call that never started is replaced.
   * - `MicrophoneManager.getStream()`, before every mic capture. This is what switches
   *   the mode during a call. At join it comes after `start()` with the same value, so
   *   native code skips it.
   */
  setMicrophoneMusicMode(music: boolean): Promise<void>;

  /** iOS only. The `AudioEngineMuteMode` value. */
  setMuteMode(mode: number): void;

  /** iOS only. */
  setRecordingAlwaysPreparedMode(enabled: boolean): void;

  /**
   * Fire-and-forget. iOS: gates the call's audio engine, configures and
   * activates the SDK-owned audio session on its own queue, then opens the
   * gate; a mic publish that lands before the gate opens is replayed by
   * WebRTC, so no ordering with the publish is needed.
   */
  start(): void;
  stop(): void;

  /**
   * iOS only. Re-activates the SDK-owned audio session when iOS cleared it
   * (interruption). Resolves whether the session is active afterwards, rejects
   * with the AVAudioSession error code (e.g. `'561017449'` while another app
   * owns the audio). Resolves `false` on Android.
   */
  reactivateAudioSession(): Promise<boolean>;
  /** iOS only. */
  showAudioRoutePicker(): void;

  getAudioDeviceStatus(): Promise<{
    devices: { id: string; name: string; type: string }[];
    selectedDeviceId?: string;
    currentEndpointType: string;
  }>;

  chooseAudioDeviceEndpoint(deviceId: string): void;

  /** iOS only. */
  reapplyAudioRoute(): void;

  setForceSpeakerphoneOn(enable: boolean): void;

  logAudioState(): void;

  getAudioStateLog(): string;

  /** iOS only. Snapshot of the shared `AVAudioSession`; empty on Android. */
  getAudioSessionState(): {
    category?: string;
    mode?: string;
    options?: number;
    isActive?: boolean;
    isOtherAudioPlaying?: boolean;
    callingxOwnsSession?: boolean;
    route?: string;
    micPermission?: string;
  };

  /** `playIfMuted` is Android only. */
  playSound(soundName: string, playIfMuted: boolean): void;
  stopSound(): void;

  muteAudioOutput(): void;
  unmuteAudioOutput(): void;

  /** SDK-managed route changes (not emitted for Telecom-managed calls). */
  readonly onAudioDeviceChanged: EventEmitter<{
    devices: { id: string; name: string; type: string }[];
    selectedDeviceId?: string;
    currentEndpointType: string;
  }>;

  /** iOS only. */
  readonly onAudioInterruption: EventEmitter<{
    source: string;
    phase: string;
    reason?: string;
    shouldResume?: boolean;
  }>;

  /** iOS only. In-call manager audio session configuration/activation results. */
  readonly onAudioSessionDiagnostic: EventEmitter<{
    event: string;
    error?: string;
    muteMode?: number;
    enabled?: boolean;
    result?: number;
    category?: string;
    mode?: string;
    options?: number;
    isActive?: boolean;
    isOtherAudioPlaying?: boolean;
    callingxOwnsSession?: boolean;
    route?: string;
    micPermission?: string;
  }>;
}

export default TurboModuleRegistry.getEnforcing<Spec>('StreamInCallManager');
