import { DeviceManager } from './DeviceManager';
import { AudioDeviceManagerState } from './AudioDeviceManagerState';
import { AudioBitrateProfile } from '../gen/video/sfu/models/models';
import { TrackPublishOptions } from '../rtc';
import { isReactNative } from '../helpers/platforms';

/**
 * Base class for High Fidelity enabled Device Managers.
 */
export abstract class AudioDeviceManager<
  S extends AudioDeviceManagerState<C>,
  C = MediaTrackConstraints,
> extends DeviceManager<S, C> {
  /**
   * Counts the calls to `setAudioBitrateProfile`, like a ticket number.
   * Each call takes the next number. A call that fails may undo its change
   * only while its number is still the latest one, so it never undoes a
   * profile that someone chose after it.
   */
  private profileChangeId = 0;

  /**
   * Sets the audio bitrate profile and stereo mode.
   *
   * If the device is on and capturing it again fails, the previous profile
   * is restored and the device restarted with it before the error is thrown.
   */
  async setAudioBitrateProfile(profile: AudioBitrateProfile) {
    if (!this.call.state.settings?.audio.hifi_audio_enabled) {
      throw new Error('High Fidelity audio is not enabled for this call');
    }
    if (
      isReactNative() &&
      this.call.hasMediaEngine &&
      !(await this.canSwitchProfileDuringCall())
    ) {
      throw new Error(
        'setAudioBitrateProfile must be called before joining the call.',
      );
    }
    // the profile to go back to if this change fails
    const previous = this.state.audioBitrateProfile;
    // whether the microphone was on, so a failed change can turn it on again
    const wasEnabled = this.enabled;
    // this call's ticket number (see profileChangeId)
    const changeId = ++this.profileChangeId;
    this.doSetAudioBitrateProfile(profile);
    this.state.setAudioBitrateProfile(profile);
    if (!wasEnabled) return;
    try {
      await this.applySettingsToStream();
    } catch (err) {
      // undo only if no newer profile change started after this one
      if (changeId === this.profileChangeId) {
        this.doSetAudioBitrateProfile(previous);
        this.state.setAudioBitrateProfile(previous);
        await this.restartAfterFailedSwitch(wasEnabled);
      }
      throw err;
    }
  }

  /**
   * Whether the React Native media engine can change this device's profile
   * after the call's native factory exists.
   */
  protected async canSwitchProfileDuringCall(): Promise<boolean> {
    return false;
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
