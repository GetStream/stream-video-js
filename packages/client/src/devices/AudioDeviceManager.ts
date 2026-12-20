import { DeviceManager } from './DeviceManager';
import { AudioDeviceManagerState } from './AudioDeviceManagerState';
import { AudioBitrateProfile } from '../gen/video/sfu/models/models';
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
    const request = ++this.audioBitrateProfileRequest;
    const previous = this.state.audioBitrateProfile;
    this.doSetAudioBitrateProfile(profile);
    this.state.setAudioBitrateProfile(profile);
    if (!readyToApply) return; // before join: saved above, join applies it
    // Race: the mic is turning on. enable() has already read the old profile,
    // but `enabled` is still false until it finishes, so returning here would
    // leave the new mic on the old profile. Wait for enable() to finish, then
    // restart the mic below with the new profile. Waiting queues nothing, so it
    // can't cancel an enable() that hasn't started yet (queuing a restart would).
    if (!this.enabled) {
      await this.statusChangeSettled();
      if (!this.enabled) return; // still off: the next enable() uses the new profile
    }
    try {
      await this.applySettingsToStream();
    } catch (error) {
      // React Native Android only (the platform where native code switches
      // the capture): put the previous profile back, so turning the device on
      // again uses it.
      // Race: with quick taps (music, voice, music), the first call can fail
      // after the last one has set music again. Comparing profiles would see
      // "music === music" and put back the old voice profile over the newest
      // call. So we compare request numbers: only the newest call puts back.
      if (
        isReactNativeAndroid() &&
        request === this.audioBitrateProfileRequest
      ) {
        this.doSetAudioBitrateProfile(previous);
        this.state.setAudioBitrateProfile(previous);
        // getStream() may have switched native to the new profile before the
        // capture failed: put native back too, only in a joined call. Before
        // the native call starts, start() sends the profile put back above;
        // after leave, the native call has stopped and the next join sends
        // the profile again.
        if (this.call.state.callingState === CallingState.JOINED) {
          globalThis.streamRNVideoSDK?.callManager
            .setMicrophoneMusicMode?.(
              previous === AudioBitrateProfile.MUSIC_HIGH_QUALITY,
            )
            .catch((err) =>
              this.logger.warn(
                'Could not put the native microphone mode back',
                err,
              ),
            );
        }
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
