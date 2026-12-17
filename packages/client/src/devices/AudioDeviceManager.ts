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
    if (
      isReactNative() &&
      this.call.hasMediaEngine &&
      !this.canSwitchProfileDuringCall()
    ) {
      throw new Error(
        'setAudioBitrateProfile must be called before joining the call.',
      );
    }
    // this call's ticket number (see profileChangeId)
    const changeId = ++this.profileChangeId;
    if (!this.enabled) {
      // nothing is capturing, so the profile is used at the next capture
      this.applyProfile(profile);
      return;
    }
    const previous = this.state.audioBitrateProfile;
    await this.switchWithRollback(
      () => this.applyProfile(profile),
      () => this.applyProfile(previous),
      // undo only if no newer profile change started after this one
      () => changeId === this.profileChangeId,
    );
  }

  private applyProfile(profile: AudioBitrateProfile) {
    this.doSetAudioBitrateProfile(profile);
    this.state.setAudioBitrateProfile(profile);
  }

  /**
   * Whether React Native can change this device's profile after the call's
   * native factory exists.
   */
  protected canSwitchProfileDuringCall(): boolean {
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
