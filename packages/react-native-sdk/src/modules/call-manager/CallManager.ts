import { Platform } from 'react-native';
import type {
  AudioDeviceEndpointType,
  AudioDevicesState,
  CallManagerResult,
  IOSAudioInterruptionEvent,
  IOSAudioSessionDiagnosticEvent,
  IOSAudioSessionState,
  StreamInCallManagerConfig,
} from './types';
import type {
  AudioEndpoint as CallingxAudioEndpoint,
  AudioEndpointsSnapshot as CallingxAudioSnapshot,
} from '@stream-io/react-native-callingx';
import {
  type Call,
  SfuModels,
  videoLoggerSystem,
} from '@stream-io/video-client';
import { getCallingxLibIfAvailable } from '../../utils/push/libs';
import NativeManager from '../../native/NativeStreamInCallManager';

const CallingxModule = getCallingxLibIfAvailable();

const invariant = (condition: boolean, message: string) => {
  if (!condition) throw new Error(message);
};

/**
 * Runs a fire-and-forget native call, logging instead of throwing on a bridge
 * error so it can't crash the caller or an event-dispatch loop.
 */
const safeNativeCall = (label: string, fn: () => void): void => {
  try {
    fn();
  } catch (error) {
    videoLoggerSystem.getLogger('CallManager').warn(`${label} failed`, error);
  }
};

/**
 * On Android, whether the current call is managed by Telecom (via callingx).
 * In that mode, audio routing/mode is owned by Telecom and StreamInCallManager audio methods should not be used
 */
const isAndroidTelecomManaged = (): boolean => {
  if (Platform.OS !== 'android' || !CallingxModule) {
    return false;
  }
  return (
    CallingxModule.isSetup &&
    CallingxModule.isTelecomBacked &&
    (CallingxModule.hasRegisteredCall() || CallingxModule.isOngoingCallsEnabled)
  );
};

/**
 * When the current call is Telecom-managed, returns the callingx module and the
 * registered callId. Centralizes the guard so call sites don't repeat the module /
 * callId checks — `isAndroidTelecomManaged()` already implies the module exists, but
 * the extra narrowing here is what makes that provable to the type-checker.
 */
const getTelecomContext = ():
  { cx: NonNullable<typeof CallingxModule>; callId: string } | undefined => {
  if (!isAndroidTelecomManaged() || !CallingxModule) {
    return undefined;
  }
  const callId = CallingxModule.getRegisteredCallIds()[0];
  if (!callId) {
    return undefined;
  }
  return { cx: CallingxModule, callId };
};

/** Logs why a request did not fully work, and returns it for the caller. */
const failure = (message: string, error?: unknown): CallManagerResult => {
  const logger = videoLoggerSystem.getLogger('CallManager');
  if (error === undefined) logger.warn(message);
  else logger.warn(message, error);
  return { success: false, message };
};

/**
 * Android plays a stereo call as media, and it sends media to a connected
 * Bluetooth headset, even when the speaker or the earpiece is selected. The
 * microphone does follow the selection, so it moves to the phone.
 *
 * @param config the config given to `callManager.start()`.
 * @param getEndpoint picks the endpoint to check; defaults to the current one.
 */
const checkPlaybackEndpoint = async (
  config: StreamInCallManagerConfig | undefined,
  getEndpoint = (status: AudioDevicesState) =>
    status.currentEndpointType as AudioDeviceEndpointType | undefined,
): Promise<CallManagerResult> => {
  if (
    Platform.OS !== 'android' ||
    config?.audioRole !== 'communicator' ||
    !config.enableStereo
  ) {
    return { success: true };
  }
  try {
    const status = await NativeManager.getAudioDeviceStatus();
    const endpoint = getEndpoint(status);
    if (
      (endpoint === 'Speaker' || endpoint === 'Earpiece') &&
      status.devices.some((d) => d.type === 'Bluetooth Device')
    ) {
      return failure(
        `The selected endpoint (${endpoint}) cannot be used for audio playback while a Bluetooth headset is connected and stereo playback is on. ` +
          `The sound plays on the headset, but the microphone has moved to the phone.`,
      );
    }
  } catch (error) {
    // The request itself was sent, only this check is missing.
    videoLoggerSystem
      .getLogger('CallManager')
      .warn('could not read the audio device status', error);
  }
  return { success: true };
};

/** Map a generic Telecom endpoint type to the SDK's endpoint type. */
const endpointTypeToDisplayName = (type: string): AudioDeviceEndpointType => {
  switch (type) {
    case 'earpiece':
      return 'Earpiece';
    case 'speaker':
      return 'Speaker';
    case 'wired_headset':
      return 'Wired Headset';
    case 'bluetooth':
      return 'Bluetooth Device';
    default:
      return 'Unknown';
  }
};

/** Adapt a callingx endpoints snapshot to the SDK's {@link AudioDevicesState}. */
const snapshotToState = (
  snapshot: CallingxAudioSnapshot,
): AudioDevicesState => ({
  // callingx endpoint ids are stable and unique — use them directly as the
  // device id, so `select(device.id)` maps straight back to a Telecom endpoint.
  devices: snapshot.endpoints.map((e) => ({
    id: e.id,
    name: e.name,
    type: endpointTypeToDisplayName(e.type),
  })),
  selectedDeviceId: snapshot.currentEndpoint?.id,
  currentEndpointType: snapshot.currentEndpoint
    ? endpointTypeToDisplayName(snapshot.currentEndpoint.type)
    : 'Unknown',
});

/**
 * Cross-platform audio output device picker.
 */
class AudioDevicesManager {
  private getConfig: () => StreamInCallManagerConfig | undefined;
  private interruptionReassertSetup = false;

  constructor(getConfig: () => StreamInCallManagerConfig | undefined) {
    this.getConfig = getConfig;
  }

  /**
   * iOS + callingx only: re-assert the user's output pick after an interruption ends.
   *
   * On interruption-end iOS clears the ephemeral route override (`setPreferredInput` /
   * `overrideOutputAudioPort`) and doesn't restore it, and callingx re-applies its config
   * only on engine-enable — not the engine-restart of interruption recovery.
   */
  private ensureInterruptionReassert = () => {
    if (this.interruptionReassertSetup) return; // subscibed once per app lifetime
    if (Platform.OS !== 'ios' || !CallingxModule) return;
    this.interruptionReassertSetup = true;
    CallingxModule.addEventListener('didAudioInterruption', (event) => {
      if (event.phase === 'ended') {
        safeNativeCall('reapplyAudioRoute', () =>
          NativeManager.reapplyAudioRoute(),
        );
      }
    });
  };

  /**
   * Get the current audio device state (available devices + the selected one).
   * Read directly from the audio session, so it works on every path.
   */
  getStatus = async (): Promise<AudioDevicesState> => {
    // Android Telecom owns routing: read the endpoint snapshot from callingx.
    const tc = getTelecomContext();
    if (tc) {
      const snapshot = tc.cx.getAvailableAudioEndpoints(tc.callId);
      return snapshotToState(snapshot);
    }
    return NativeManager.getAudioDeviceStatus();
  };

  /**
   * Switch the audio output to the device with the given id.
   *
   * @param deviceId the stable {@link AudioDevice.id} (not the display name).
   * @returns whether the device can play the call, and a message when it can't: for example
   * with stereo playback on, a connected Bluetooth headset keeps playing the call.
   */
  select = async (deviceId: string): Promise<CallManagerResult> => {
    // Android Telecom owns routing: the device id is the callingx endpoint id,
    // so route by it directly (no name lookup needed).
    const tc = getTelecomContext();
    if (tc) {
      const { cx, callId } = tc;
      try {
        cx.requestAudioEndpointChange(callId, deviceId);
        return { success: true };
      } catch (error) {
        return failure(
          `select: failed to route to "${deviceId}" for call ${callId} via Telecom`,
          error,
        );
      }
    }
    this.ensureInterruptionReassert();
    try {
      NativeManager.chooseAudioDeviceEndpoint(deviceId);
    } catch (error) {
      return failure('chooseAudioDeviceEndpoint failed', error);
    }
    return checkPlaybackEndpoint(
      this.getConfig(),
      ({ devices }) => devices.find((d) => d.id === deviceId)?.type,
    );
  };

  /**
   * Register a listener for audio device changes. Returns an unsubscribe fn.
   *
   * @param onChange called with the latest {@link AudioDevicesState} on change.
   */
  addChangeListener = (
    onChange: (state: AudioDevicesState) => void,
  ): (() => void) => {
    let active = true;
    const unsubscribes: Array<() => void> = [];

    // callingx-owned route changes (Android Telecom + iOS CallKit/LiveCommunicationKit). The event is
    // signal-only, so re-read the current state — ignoring a resolve that lands
    // after unsubscribe, and swallowing bridge rejections.
    if (CallingxModule) {
      const cxSub = CallingxModule.addEventListener(
        'didChangeAudioRoute',
        () => {
          this.getStatus()
            .then((state) => {
              if (active) onChange(state);
            })
            .catch((error) => {
              videoLoggerSystem
                .getLogger('CallManager')
                .warn('addChangeListener: getStatus failed', error);
            });
        },
      );
      unsubscribes.push(() => cxSub.remove());
    }

    // SDK-managed route changes (non-callingx calls).
    const sdkSub = NativeManager.onAudioDeviceChanged(onChange);
    unsubscribes.push(() => sdkSub.remove());

    return () => {
      active = false;
      unsubscribes.forEach((unsubscribe) => unsubscribe());
    };
  };
}

class IOSCallManager {
  /**
   * Will trigger the iOS device selector.
   */
  showDeviceSelector = (): void => {
    invariant(Platform.OS === 'ios', 'Supported only on iOS');
    NativeManager.showAudioRoutePicker();
  };

  /**
   * Register a listener for iOS audio interruptions.
   *
   * @param onInterruption callback to be called when iOS reports an audio interruption.
   */
  addAudioInterruptionListener = (
    onInterruption: (event: IOSAudioInterruptionEvent) => void,
  ): (() => void) => {
    invariant(Platform.OS === 'ios', 'Supported only on iOS');
    const s = NativeManager.onAudioInterruption((event) =>
      onInterruption(event as IOSAudioInterruptionEvent),
    );
    return () => s.remove();
  };

  /**
   * Register a listener for iOS audio session diagnostics (configuration,
   * activation and engine start results of the in-call manager).
   *
   * @param onDiagnostic callback to be called for every diagnostic event.
   * @internal used by the SDK's audio session diagnostics tracer.
   */
  addAudioSessionDiagnosticListener = (
    onDiagnostic: (event: IOSAudioSessionDiagnosticEvent) => void,
  ): (() => void) => {
    invariant(Platform.OS === 'ios', 'Supported only on iOS');
    const s = NativeManager.onAudioSessionDiagnostic((event) =>
      onDiagnostic(event as IOSAudioSessionDiagnosticEvent),
    );
    return () => s.remove();
  };

  /**
   * Returns a snapshot of the shared iOS audio session.
   * Meant for debugging purposes.
   * @internal used by the SDK's audio session diagnostics tracer.
   */
  getAudioSessionState = (): IOSAudioSessionState => {
    invariant(Platform.OS === 'ios', 'Supported only on iOS');
    return NativeManager.getAudioSessionState() as IOSAudioSessionState;
  };

  /**
   * Re-activates the SDK-owned iOS audio session when iOS cleared it.
   * Resolves whether the session is active afterwards; rejects with the
   * AVAudioSession error (`code` is the OSStatus as a string, e.g.
   * `'561017449'` while another app owns the audio).
   * @internal used by the SDK's audio session diagnostics tracer.
   */
  reactivateAudioSession = (): Promise<boolean> => {
    invariant(Platform.OS === 'ios', 'Supported only on iOS');
    return NativeManager.reactivateAudioSession();
  };
}

class SpeakerManager {
  private getConfig: () => StreamInCallManagerConfig | undefined;

  constructor(getConfig: () => StreamInCallManagerConfig | undefined) {
    this.getConfig = getConfig;
  }

  /**
   * Mutes or unmutes the speaker.
   */
  setMute = (mute: boolean): void => {
    if (mute) {
      NativeManager.muteAudioOutput();
    } else {
      NativeManager.unmuteAudioOutput();
    }
  };

  /**
   * Forces speakerphone on/off.
   *
   * @returns whether the speaker can play the call, and a message when it can't (see
   * {@link AudioDevicesManager.select}).
   */
  setForceSpeakerphoneOn = async (
    force: boolean,
  ): Promise<CallManagerResult> => {
    const tc = getTelecomContext();
    if (tc) {
      const { cx, callId } = tc;
      // Telecom owns routing: map on -> speaker endpoint, off -> highest-priority
      // non-speaker endpoint (wired > bluetooth > earpiece), mirroring classic behavior.
      try {
        const snapshot = cx.getAvailableAudioEndpoints(callId);
        let target: CallingxAudioEndpoint | undefined;
        if (force) {
          target = snapshot.endpoints.find((e) => e.type === 'speaker');
        } else {
          // Priority for the "speakerphone off" fallback: prefer wired, then bluetooth, then earpiece.
          for (const type of ['wired_headset', 'bluetooth', 'earpiece']) {
            target = snapshot.endpoints.find((e) => e.type === type);
            if (target) break;
          }
        }
        if (!target) {
          return failure(
            `setForceSpeakerphoneOn(${force}): no audio endpoint to route to`,
          );
        }
        cx.requestAudioEndpointChange(callId, target.id);
        return { success: true };
      } catch (error) {
        return failure(
          `setForceSpeakerphoneOn(${force}): failed to route for call ${callId} via Telecom`,
          error,
        );
      }
    }
    try {
      NativeManager.setForceSpeakerphoneOn(force);
    } catch (error) {
      return failure(`setForceSpeakerphoneOn(${force}) failed`, error);
    }
    return force
      ? checkPlaybackEndpoint(this.getConfig(), () => 'Speaker')
      : { success: true };
  };
}

export class CallManager {
  audioDevices = new AudioDevicesManager(() => this.storedConfig);
  ios = new IOSCallManager();
  speaker = new SpeakerManager(() => this.storedConfig);

  /**
   * The audio config recorded via {@link start}. The SDK's internal call manager reads it at the
   * next join-time start and applies it before the native audio manager is activated.
   */
  private storedConfig?: StreamInCallManagerConfig;

  /**
   * The config recorded via {@link start}.
   *
   * @internal Read by the SDK's internal call manager at join; not intended for app use.
   */
  getStoredConfig = (): StreamInCallManagerConfig | undefined =>
    this.storedConfig;

  /**
   * Records the desired audio config for the call.
   *
   * This does NOT start the native audio manager — the SDK owns native start/stop and applies this
   * config at the next join-time start (before the audio manager is activated). Call it **before**
   * joining. Calling it mid-call only updates the stored config; it does not change the running
   * call's audio, and the new config takes effect on the next call/rejoin.
   *
   * @param config.audioRole The audio role to set. It can be one of the following:
   * - `'communicator'`: (Default) For use cases like video or voice calls.
   * It prioritizes low latency and allows manual audio device switching.
   * Audio routing is controlled by the SDK.
   * - `'listener'`: For use cases like livestream viewing.
   * Audio routing is controlled by the OS, and manual switching is not supported.
   * Playback is stereo unless `enableStereo` is `false`.
   *
   * @param config.enableStereo Whether to play the call in stereo. To change it during
   * the call, use {@link enableStereo}.
   * - `'listener'`: defaults to `true`, with the phone's echo and noise filters off. `false` plays
   * the call like a voice call: in mono on iOS, while Android can still play stereo audio in
   * stereo.
   * - `'communicator'`: defaults to `false`. On Android, `true` plays the call as media instead of
   * as a voice call; the phone's echo and noise filters stay on. iOS ignores it and plays in mono.
   *
   * @param config.musicMode `'communicator'` only. Joins the call with the microphone set to music
   * (HiFi) when `true`. HiFi audio must be enabled for the call. A profile picked with
   * `call.microphone.setAudioBitrateProfile()` before the join wins.
   *
   * @param config.deviceEndpointType Overrides the default audio device endpoint. When omitted,
   * the SDK uses the device derived from the call settings. It can be one of the following:
   * - `'speaker'`: For normal video or voice calls.
   * - `'earpiece'`: For voice-only mobile call type scenarios.
   */
  start = (config?: StreamInCallManagerConfig): void => {
    // the only place the stereo default is set
    if (!config) {
      this.storedConfig = undefined;
    } else if (config.audioRole === 'listener') {
      this.storedConfig = {
        ...config,
        enableStereo: config.enableStereo ?? true,
      };
    } else {
      // communicator
      this.storedConfig = {
        ...config,
        enableStereo: config.enableStereo ?? false,
      };
    }
    videoLoggerSystem
      .getLogger('CallManager')
      .debug('start: stored call manager config', {
        config: this.storedConfig,
      });
  };

  /**
   * Turns stereo playback on or off during the call. Before the join, it only records the choice
   * for the next call. Call {@link start} first: without it, this does nothing.
   *
   * On Android, `true` plays the call as media and `false` plays it like a voice call, which can
   * still play stereo audio in stereo. On iOS it works in a listener call only, and `false` plays
   * in mono.
   *
   * On Android, a connected Bluetooth headset plays a stereo call even when the speaker or the
   * earpiece is selected, while the microphone moves to the phone. The result says so then.
   *
   * @param enable `true` for stereo playback.
   * @returns whether the choice can take effect, and a message when it can't.
   */
  enableStereo = async (enable: boolean): Promise<CallManagerResult> => {
    if (!this.storedConfig) {
      return failure('enableStereo: ignored, call callManager.start() first');
    }
    this.storedConfig = {
      ...this.storedConfig,
      enableStereo: enable,
    };
    try {
      NativeManager.setEnableStereoAudioOutput(enable);
    } catch (error) {
      return failure('enableStereo failed', error);
    }
    if (enable && isAndroidTelecomManaged()) {
      return failure('enableStereo: ignored, Telecom manages the call');
    }
    return checkPlaybackEndpoint(this.storedConfig);
  };

  /**
   * Switches the microphone of the given call between music (HiFi) and voice, through
   * `call.microphone.setAudioBitrateProfile()`.
   *
   * Before the join, it saves the choice, and the join applies it. During the call it works on
   * Android only.
   *
   * The promise rejects when HiFi audio is not enabled for the call, on iOS after the join, when
   * Android Telecom handles the call, or when the microphone cannot be captured again.
   *
   * @param call The call whose microphone to switch.
   * @param enable `true` for music, `false` for voice.
   */
  setMicrophoneMusicMode = (call: Call, enable: boolean): Promise<void> =>
    call.microphone.setAudioBitrateProfile(
      enable
        ? SfuModels.AudioBitrateProfile.MUSIC_HIGH_QUALITY
        : SfuModels.AudioBitrateProfile.VOICE_STANDARD_UNSPECIFIED,
    );

  /**
   * Clears the stored audio config.
   */
  stop = (): void => {
    this.storedConfig = undefined;
    videoLoggerSystem
      .getLogger('CallManager')
      .debug('[public] stop(): cleared stored config');
  };

  /**
   * For debugging purposes, will emit a log event with the current audio state.
   * in the native layer.
   *
   * NOTE: This method might be called outside of the call JOIN/LEFT window,
   * so it may lead to default peer connection factory and adm being created.
   */
  logAudioState = (): void => NativeManager.logAudioState();

  /**
   * For debugging purposes, returns the current audio state as a string.
   *
   * NOTE: This method might be called outside of the call JOIN/LEFT window,
   * so it may lead to default peer connection factory and adm being created.
   *
   * @returns A string containing the current audio state information.
   */
  getAudioStateLog = (): string => NativeManager.getAudioStateLog();
}
