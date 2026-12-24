import { DeviceManager } from './DeviceManager';
import { AudioDeviceManagerState } from './AudioDeviceManagerState';
import { AudioBitrateProfile, TrackType } from '../gen/video/sfu/models/models';
import { TrackPublishOptions } from '../rtc';
import { isReactNative } from '../helpers/platforms';
import { isReactNativeAndroid } from '../helpers/client-details';
import { CallingState } from '../store';

/**
 * Base class for High Fidelity enabled Device Managers.
 */
export abstract class AudioDeviceManager<
  S extends AudioDeviceManagerState<C>,
  C = MediaTrackConstraints,
> extends DeviceManager<S, C> {
  /**
   * Counts setAudioBitrateProfile() calls, so a failed call can tell whether
   * a newer call came after it.
   */
  private audioBitrateProfileRequest = 0;

  /**
   * The last status change asked for: set by enable() and disable(), and by
   * MicrophoneManager's enable(), disable() and toggle() before join (lobby).
   *
   * Why: when a music capture fails, fallBackToVoice() turns the mic on again
   * in voice. If the user muted while that capture was running, their
   * disable() is already queued, so the retry would run after it and turn the
   * mic back on. The device state can't tell a mute apart from a failed
   * enable() (both end 'disabled'), so this field remembers the mute.
   * (main has no voice retry, so it doesn't need this.)
   *
   *   user mutes during the capture:
   *     enable()    → 'enable'    music capture starts
   *     disable()   → 'disable'   queued behind the capture
   *     capture fails → fallBackToVoice() sees 'disable' → no retry, mic off
   *
   *   no mute:
   *     enable()    → 'enable'    music capture starts
   *     capture fails → fallBackToVoice() sees 'enable' → mic on in voice
   */
  protected lastStatusRequest: 'enable' | 'disable' | undefined;

  /**
   * True when the app picked a profile before the join (React Native). That
   * choice wins over `callManager.start({ musicMode })`. The join clears it
   * once the call's media engine exists, so a retried join keeps the choice.
   *
   * @internal
   */
  profilePickedBeforeJoin = false;

  /**
   * Sets the audio bitrate profile and stereo mode.
   *
   * If the mic is on and capturing it with the new profile fails, the error
   * is thrown. On the web the mic stays off with the new profile. On React
   * Native Android the call ends in voice (see the failure rules on
   * fallBackToVoice()).
   *
   * On React Native Android, music mode cannot work while the call is handled
   * by Android Telecom (the system calling service), because Telecom keeps the
   * phone in call mode with its call filters. Changing the profile during such
   * a call throws. Ringing calls always use Telecom. Other calls use it only
   * when `enableOngoingCalls` is on, so set `enableOngoingCalls: false` for calls
   * that use music mode, such as a livestream joined from a lobby.
   */
  async setAudioBitrateProfile(profile: AudioBitrateProfile) {
    if (!this.call.state.settings?.audio.hifi_audio_enabled) {
      throw new Error('High Fidelity audio is not enabled for this call');
    }
    const readyToApply = this.isReadyToApplyAudioBitrateProfile(); // throws first, nothing saved yet
    const request = ++this.audioBitrateProfileRequest;
    this.doSetAudioBitrateProfile(profile);
    this.state.setAudioBitrateProfile(profile);
    if (!readyToApply) {
      this.profilePickedBeforeJoin = true;
      return; // before join: saved above, join applies it
    }
    // Race: the mic is turning on. enable() has already read the old profile,
    // but `enabled` is still false until it finishes, so returning here would
    // leave the new mic on the old profile. Wait for enable() to finish, then
    // restart the mic below with the new profile. Waiting queues nothing, so it
    // can't cancel an enable() that hasn't started yet (queuing a restart would).
    if (!this.enabled) {
      // a failed enable() already reached its own caller
      await this.statusChangeSettled().catch(() => {});
      if (!this.enabled) return; // still off: the next enable() uses the new profile
    }
    try {
      await this.applySettingsToStream();
    } catch (error) {
      // React Native Android only (the platform where native code switches
      // the capture): the failure rules on fallBackToVoice().
      // Race: with quick taps (music, voice, music), the first call can fail
      // after the last one has set music again. Comparing profiles would see
      // "music === music" and put voice over the newest call. So we compare
      // request numbers: only the newest call falls back.
      if (
        isReactNativeAndroid() &&
        request === this.audioBitrateProfileRequest
      ) {
        await this.fallBackToVoice(profile);
      }
      throw error;
    }
  }

  /**
   * Turns the mic on. On React Native Android, if capturing in music fails,
   * the mic is turned on in voice instead; see the failure rules on
   * fallBackToVoice().
   */
  override async enable() {
    this.lastStatusRequest = 'enable';
    return this.withVoiceFallback(() => super.enable());
  }

  /**
   * Runs a capture that turns the mic on, and applies the failure rules
   * (fallBackToVoice()) when it fails. Used by enable() and by
   * MicrophoneManager.apply() at join, where React Native opens the mic picked
   * in the lobby without enable(). The retry runs after the capture has left
   * the status queue, so it never waits on itself.
   */
  protected async withVoiceFallback(capture: () => Promise<void>) {
    const request = this.audioBitrateProfileRequest;
    const profile = this.state.audioBitrateProfile;
    try {
      await capture();
    } catch (error) {
      const musicFailed =
        isReactNativeAndroid() &&
        profile === AudioBitrateProfile.MUSIC_HIGH_QUALITY &&
        // a profile change made meanwhile owns the profile
        request === this.audioBitrateProfileRequest;
      if (!musicFailed) throw error;
      const micOnInVoice = await this.fallBackToVoice(profile);
      if (!micOnInVoice) throw error;
      this.logger.warn(
        'Music capture failed, so the mic is on in voice',
        error,
      );
    }
  }

  override disable(options: { forceStop?: boolean }): Promise<void>;
  override disable(forceStop?: boolean): Promise<void>;
  override disable(
    forceStopOrOptions?: boolean | { forceStop?: boolean },
  ): Promise<void> {
    this.lastStatusRequest = 'disable';
    // forward verbatim to the base, narrowing so the right overload is selected
    if (forceStopOrOptions === undefined) return super.disable();
    if (typeof forceStopOrOptions === 'boolean') {
      return super.disable(forceStopOrOptions);
    }
    return super.disable(forceStopOrOptions);
  }

  /**
   * Failure rules on React Native Android, when capturing the mic fails,
   * either switching the profile mid-call or turning the mic on:
   * 1. Music fails: go back to voice, and turn the mic on again in voice once.
   * 2. Voice fails: the mic stays off, as on main (DeviceManager doesn't turn
   *    it on again).
   * Either way the call ends in voice. Native follows the same rules: turning
   * the mic on in voice sends voice to native (MicrophoneManager.getStream()),
   * and when the native switch itself fails, the native module goes back to
   * voice (StreamInCallManagerModule.setMicrophoneMusicMode).
   *
   * The mic is turned on again only in a joined call, so a capture that fails
   * while the call leaves can't open the mic after leave, and only when the
   * last status change asked for wasn't disable(), so the user's mute wins. Only the mic has these rules: native code switches only the
   * mic, and a second screen share capture would show its prompt again.
   *
   * @returns true when the mic is on again in voice.
   */
  private async fallBackToVoice(
    failedProfile: AudioBitrateProfile,
  ): Promise<boolean> {
    if (this.trackType !== TrackType.AUDIO) return false;
    const voice = AudioBitrateProfile.VOICE_STANDARD_UNSPECIFIED;
    this.doSetAudioBitrateProfile(voice);
    this.state.setAudioBitrateProfile(voice);
    if (
      failedProfile !== AudioBitrateProfile.MUSIC_HIGH_QUALITY ||
      this.call.state.callingState !== CallingState.JOINED ||
      this.lastStatusRequest === 'disable'
    ) {
      return false;
    }
    try {
      await this.enable();
      return true;
    } catch (err) {
      this.logger.warn('Turning the mic on in voice failed too', err);
      return false;
    }
  }

  /**
   * React Native: applies the `musicMode` given to `callManager.start()`. The
   * join calls it once, before the call's media engine exists, so a reconnect
   * doesn't undo a switch made during the call. When music can't be used (for
   * example HiFi audio is not enabled), the call joins with its current profile.
   *
   * @internal
   */
  applyMusicModeAtJoin = async (musicMode: boolean | undefined) => {
    const { MUSIC_HIGH_QUALITY, VOICE_STANDARD_UNSPECIFIED } =
      AudioBitrateProfile;
    const isMusic = this.state.audioBitrateProfile === MUSIC_HIGH_QUALITY;
    try {
      if (musicMode === undefined || musicMode === isMusic) return;
      if (this.profilePickedBeforeJoin) return;
      await this.setAudioBitrateProfile(
        musicMode ? MUSIC_HIGH_QUALITY : VOICE_STANDARD_UNSPECIFIED,
      );
      // The line above marks this as the user's pick, but it came from
      // `musicMode`. Without this, if the join fails, a later join with a
      // different `musicMode` would be ignored.
      this.profilePickedBeforeJoin = false;
    } catch (err) {
      this.logger.warn(`callManager.start: musicMode not applied`, err);
    }
  };

  private isReadyToApplyAudioBitrateProfile(): boolean {
    if (!isReactNative()) return true;
    if (this.trackType !== TrackType.AUDIO) {
      // Only the mic switches during a call (native code switches only the
      // mic). Others, like screen share, keep main's rule: before join only.
      if (this.call.hasMediaEngine) {
        throw new Error(
          'setAudioBitrateProfile must be called before joining the call.',
        );
      }
      return false;
    }

    if (!isReactNativeAndroid() && this.call.hasMediaEngine) {
      throw new Error(
        'setAudioBitrateProfile must be called before joining the call.',
      );
    }
    const callHandledByTelecom =
      globalThis.streamRNVideoSDK?.callManager.canSwitchMicrophoneMusicMode?.(
        this.call.cid,
      ) === false;
    if (callHandledByTelecom) {
      throw new Error(
        'setAudioBitrateProfile cannot work in calls handled by Telecom; set enableOngoingCalls: false.',
      );
    }
    return this.call.hasMediaEngine; // false before join: only save, don't touch the mic
  }

  /**
   * Overrides the default `publishStream` method to inject the audio bitrate profile.
   */
  protected override publishStream(
    stream: MediaStream,
    options?: TrackPublishOptions,
  ): Promise<void> {
    return super.publishStream(stream, {
      audioBitrateProfile: this.state.audioBitrateProfile,
      ...options,
    });
  }

  /**
   * Applies Device Manager's specific audio profile settings.
   */
  protected abstract doSetAudioBitrateProfile(
    profile: AudioBitrateProfile,
  ): void;
}

/**
 * Prepares a new MediaTrackConstraints set based on the provided arguments.
 */
export const createAudioConstraints = (
  profile: AudioBitrateProfile,
): MediaTrackConstraints => {
  const stereo = profile === AudioBitrateProfile.MUSIC_HIGH_QUALITY;
  return {
    echoCancellation: !stereo,
    noiseSuppression: !stereo,
    autoGainControl: !stereo,
    channelCount: { ideal: stereo ? 2 : 1 },
  };
};
