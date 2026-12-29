import type { Observable } from 'rxjs';
import { BehaviorSubject, distinctUntilChanged } from 'rxjs';
import type { AudioBitrateProfile } from '../gen/video/sfu/models/models';
import type { TrackDisableMode } from './DeviceManagerState';
import { DeviceManagerState } from './DeviceManagerState';
import { RxUtils } from './../store';
import type { BrowserPermission } from './BrowserPermission';

/**
 * Base state class for High Fidelity enabled device managers.
 */
export abstract class AudioDeviceManagerState<C> extends DeviceManagerState<C> {
  private readonly audioBitrateProfileSubject: BehaviorSubject<AudioBitrateProfile>;

  /** An Observable that emits the current audio bitrate profile. */
  audioBitrateProfile$: Observable<AudioBitrateProfile>;

  /**
   * Constructs a new AudioDeviceManagerState instance.
   */
  protected constructor(
    disableMode: TrackDisableMode,
    permission: BrowserPermission | undefined,
    profile: AudioBitrateProfile,
  ) {
    super(disableMode, permission);
    this.audioBitrateProfileSubject = new BehaviorSubject(profile);
    this.audioBitrateProfile$ = this.audioBitrateProfileSubject
      .asObservable()
      .pipe(distinctUntilChanged());
  }

  /**
   * Returns the current audio bitrate profile.
   */
  get audioBitrateProfile() {
    return RxUtils.getCurrentValue(this.audioBitrateProfile$);
  }

  /**
   * Sets the audio bitrate profile and stereo mode.
   */
  setAudioBitrateProfile(profile: AudioBitrateProfile) {
    RxUtils.setCurrentValue(this.audioBitrateProfileSubject, profile);
  }
}
