import type { Observable } from 'rxjs';
import { BehaviorSubject, distinctUntilChanged, of, shareReplay } from 'rxjs';
import { RxUtils } from '../store';
import type {
  BrowserPermission,
  BrowserPermissionState,
} from './BrowserPermission';

export type InputDeviceStatus = 'enabled' | 'disabled' | undefined;
export type TrackDisableMode = 'stop-tracks' | 'disable-tracks';

export abstract class DeviceManagerState<C = MediaTrackConstraints> {
  protected statusSubject = new BehaviorSubject<InputDeviceStatus>(undefined);
  protected optimisticStatusSubject = new BehaviorSubject<InputDeviceStatus>(
    undefined,
  );
  protected mediaStreamSubject = new BehaviorSubject<MediaStream | undefined>(
    undefined,
  );
  protected rootMediaStreamSubject = new BehaviorSubject<
    MediaStream | undefined
  >(undefined);
  protected selectedDeviceSubject = new BehaviorSubject<string | undefined>(
    undefined,
  );
  protected defaultConstraintsSubject = new BehaviorSubject<C | undefined>(
    undefined,
  );
  protected errorSubject = new BehaviorSubject<Error | undefined>(undefined);

  /**
   * @internal
   */
  prevStatus: InputDeviceStatus;

  /**
   * An Observable that emits the current media stream, or `undefined` if the device is currently disabled.
   */
  mediaStream$ = this.mediaStreamSubject.asObservable();

  /**
   * An Observable that emits the raw device media stream (before any filters are applied),
   * or `undefined` if the device is currently disabled. When no filters are active, this
   * emits the same stream as `mediaStream$`.
   */
  rootMediaStream$ = this.rootMediaStreamSubject.asObservable();

  /**
   * An Observable that emits the currently selected device
   */
  selectedDevice$ = this.selectedDeviceSubject
    .asObservable()
    .pipe(distinctUntilChanged());

  /**
   * An Observable that emits the device status
   */
  status$ = this.statusSubject.asObservable().pipe(distinctUntilChanged());

  /**
   * An Observable the reflects the requested device status. Useful for optimistic UIs
   */
  optimisticStatus$ = this.optimisticStatusSubject
    .asObservable()
    .pipe(distinctUntilChanged());

  /**
   * The default constraints for the device.
   */
  defaultConstraints$ = this.defaultConstraintsSubject.asObservable();

  /**
   * An Observable that emits the error of the last failed attempt to start
   * the device (e.g. the device is in use by another app), or `undefined`.
   * For screen share, this includes the user dismissing the picker.
   * Cleared when the device is started again or disabled.
   */
  error$ = this.errorSubject.asObservable().pipe(distinctUntilChanged());

  /**
   * An observable that will emit `true` if browser/system permission
   * is granted (or at least hasn't been denied), `false` otherwise.
   */
  hasBrowserPermission$: Observable<boolean>;

  /**
   * An observable that emits with browser permission state changes.
   * Gives more granular visiblity than hasBrowserPermission$.
   */
  browserPermissionState$: Observable<BrowserPermissionState>;

  /**
   * Emits `true` only when the browser itself reports the permission as
   * denied, so asking again can't succeed. A denial recorded from a failed
   * request emits `false`, since starting the device asks again.
   *
   * @internal used by the SDK's toggle buttons.
   */
  isBrowserPermissionBlocked$: Observable<boolean>;

  /**
   * An observable that emits `true` when SDK is prompting for browser permission
   * (i.e. browser's UI for allowing or disallowing device access is visible)
   */
  isPromptingPermission$: Observable<boolean>;

  readonly disableMode: TrackDisableMode;

  /**
   * Constructs a new InputMediaDeviceManagerState instance.
   *
   * @param disableMode the disable mode to use.
   * @param permission the BrowserPermission to use for querying.
   * `undefined` means no permission is required.
   */
  constructor(
    disableMode: TrackDisableMode,
    permission: BrowserPermission | undefined,
  ) {
    this.disableMode = disableMode;
    this.hasBrowserPermission$ = permission
      ? permission.asObservable().pipe(shareReplay(1))
      : of(true);

    this.browserPermissionState$ = permission
      ? permission.asStateObservable().pipe(shareReplay(1))
      : of('prompt');

    this.isBrowserPermissionBlocked$ = permission
      ? permission.asIsBlockedObservable().pipe(shareReplay(1))
      : of(false);

    this.isPromptingPermission$ = permission
      ? permission.getIsPromptingObservable().pipe(shareReplay(1))
      : of(false);
  }

  /**
   * The device status
   */
  get status() {
    return RxUtils.getCurrentValue(this.status$);
  }

  /**
   * The requested device status. Useful for optimistic UIs
   */
  get optimisticStatus() {
    return RxUtils.getCurrentValue(this.optimisticStatus$);
  }

  /**
   * The currently selected device
   */
  get selectedDevice() {
    return RxUtils.getCurrentValue(this.selectedDevice$);
  }

  /**
   * The current media stream, or `undefined` if the device is currently disabled.
   */
  get mediaStream() {
    return RxUtils.getCurrentValue(this.mediaStream$);
  }

  /**
   * The raw device media stream (before any filters are applied), or `undefined`
   * if the device is currently disabled. When no filters are active, this is the
   * same as `mediaStream`.
   */
  get rootMediaStream() {
    return RxUtils.getCurrentValue(this.rootMediaStream$);
  }

  /**
   * The error of the last failed attempt to start the device, or `undefined`.
   */
  get error() {
    return RxUtils.getCurrentValue(this.error$);
  }

  /**
   * @internal
   * @param error the error to set.
   */
  setError(error: Error | undefined) {
    RxUtils.setCurrentValue(this.errorSubject, error);
  }

  /**
   * @internal
   * @param status
   */
  setStatus(status: InputDeviceStatus) {
    RxUtils.setCurrentValue(this.statusSubject, status);
  }

  /**
   * @internal
   * @param pendingStatus
   */
  setPendingStatus(pendingStatus: InputDeviceStatus) {
    RxUtils.setCurrentValue(this.optimisticStatusSubject, pendingStatus);
  }

  /**
   * Puts the device back to "never touched", so the next join applies the
   * default (or persisted) device settings again.
   *
   * @internal
   */
  resetStatus = () => {
    this.setStatus(undefined);
    this.setPendingStatus(undefined);
  };

  /**
   * Updates the `mediaStream` state variable.
   *
   * @internal
   * @param stream the stream to set.
   * @param rootStream the root stream, applicable when filters are used
   * as this is the stream that holds the actual deviceId information.
   */
  setMediaStream(
    stream: MediaStream | undefined,
    rootStream: MediaStream | undefined,
  ) {
    RxUtils.setCurrentValue(this.mediaStreamSubject, stream);
    RxUtils.setCurrentValue(this.rootMediaStreamSubject, rootStream);
    if (rootStream) {
      const derived = this.getDeviceIdFromStream(rootStream);
      if (derived) {
        this.setDevice(derived);
      }
    }
  }

  /**
   * @internal
   * @param deviceId the device id to set.
   */
  setDevice(deviceId: string | undefined) {
    RxUtils.setCurrentValue(this.selectedDeviceSubject, deviceId);
  }

  /**
   * Gets the default constraints for the device.
   */
  get defaultConstraints() {
    return RxUtils.getCurrentValue(this.defaultConstraints$);
  }

  /**
   * Sets the default constraints for the device.
   *
   * @internal
   * @param constraints the constraints to set.
   */
  setDefaultConstraints(constraints: C | undefined) {
    RxUtils.setCurrentValue(this.defaultConstraintsSubject, constraints);
  }

  protected abstract getDeviceIdFromStream(
    stream: MediaStream,
  ): string | undefined;
}
