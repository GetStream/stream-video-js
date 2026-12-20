import { DeviceManager } from './DeviceManager';
import { AudioDeviceManagerState } from './AudioDeviceManagerState';
import { AudioBitrateProfile } from '../gen/video/sfu/models/models';
import { TrackPublishOptions } from '../rtc';
import { isReactNative } from '../helpers/platforms';
import { isReactNativeAndroid } from '../helpers/client-details';

/**
 * Base class for High Fidelity enabled Device Managers.
 */
export abstract class AudioDeviceManager<
  S extends AudioDeviceManagerState<C>,
  C = MediaTrackConstraints,
> extends DeviceManager<S, C> {
  /**
   * Sets the audio bitrate profile and stereo mode.
   *
   * If the mic is on and capturing it with the new profile fails, the
   * mic stays off and the error is thrown. On React Native Android, the
   * previous profile is also put back, so turning the mic on again uses it.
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
    const previous = this.state.audioBitrateProfile;
    this.doSetAudioBitrateProfile(profile);
    this.state.setAudioBitrateProfile(profile);
    if (!readyToApply || !this.enabled) return; // before join: saved above, join applies it
    try {
      await this.applySettingsToStream();
    } catch (error) {
      // React Native Android only (the platform where native code switches
      // the capture): put the previous profile back, so turning the device on
      // again uses it. Skipped when a newer call has already set another profile.
      if (
        isReactNativeAndroid() &&
        this.state.audioBitrateProfile === profile
      ) {
        this.doSetAudioBitrateProfile(previous);
        this.state.setAudioBitrateProfile(previous);
      }
      throw error;
    }
  }

  private isReadyToApplyAudioBitrateProfile(): boolean {
    if (!isReactNative()) return true;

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
