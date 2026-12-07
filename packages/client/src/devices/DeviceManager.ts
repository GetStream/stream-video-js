import {
  BehaviorSubject,
  combineLatest,
  firstValueFrom,
  map,
  Observable,
  pairwise,
} from 'rxjs';
import { Call } from '../Call';
import type { DeviceDisconnectedEvent } from '../coordinator/connection/types';
import { TrackPublishOptions } from '../rtc';
import { CallingState } from '../store';
import {
  createSubscription,
  getCurrentValue,
  setCurrentValue,
} from '../store/rxUtils';
import {
  DeviceManagerState,
  type InputDeviceStatus,
} from './DeviceManagerState';
import { isMobile } from '../helpers/compatibility';
import { isIOS, isWebKit } from '../helpers/browsers';
import { sharedAudioContext } from '../helpers/SharedAudioContext';
import { USER_GESTURE_EVENTS } from '../helpers/userGestures';
import { getCallExtraOpts } from '../helpers/extraOpts';
import { isReactNative } from '../helpers/platforms';
import { ScopedLogger, videoLoggerSystem } from '../logger';
import { TrackType } from '../gen/video/sfu/models/models';
import { deviceIds$ } from './devices';
import {
  hasPending,
  settled,
  withCancellation,
  withoutConcurrency,
} from '../helpers/concurrency';
import {
  MediaStreamFilter,
  MediaStreamFilterEntry,
  MediaStreamFilterOptions,
  MediaStreamFilterRegistrationResult,
} from './filters';
import { pushToIfMissing, removeFromIfPresent } from '../helpers/array';
import {
  createSyntheticDevice,
  defaultDeviceId,
  DevicePersistenceOptions,
  DevicePreferenceKey,
  readPreferences,
  toPreferenceList,
  writePreferences,
} from './devicePersistence';
import {
  ActiveVirtualSession,
  VirtualDevice,
  VirtualDeviceEntry,
  VirtualDeviceHandle,
} from './VirtualDevice';
import { generateUUIDv4 } from '../coordinator/connection/utils';
import { InterruptedTrackRecovery } from './InterruptedTrackRecovery';

export abstract class DeviceManager<
  S extends DeviceManagerState<C>,
  C = MediaTrackConstraints,
> {
  /**
   * if true, stops the media stream when call is left
   */
  stopOnLeave = true;
  /**
   * When `true`, the device is turned on again once an interruption that
   * made the system end its track is over (e.g. a phone call or Siri on
   * iOS). When `false`, the device stays off until the user turns it on
   * again, so nothing is captured without a user action.
   *
   * Left unset, the call settings decide, and without a value there the
   * device stays off.
   *
   * Only applies to the camera and the microphone on iOS browsers and
   * WebViews.
   */
  resumeAfterInterruption: boolean | undefined = undefined;
  logger: ScopedLogger;

  state: S;

  private captureWindow: Window | undefined;

  /**
   * Captures camera/microphone through the given window's
   * `navigator.mediaDevices` (for example a Document Picture-in-Picture window)
   * instead of the current window's, including permission probes.
   * The window is only used while it has focus (Firefox hangs capture requests
   * from an unfocused window); otherwise, or once it is closed, capture falls
   * back to the current window.
   * Web only. Pass undefined to restore the default.
   * Applies to future captures; existing streams are not restarted.
   * Streams belong to the window that captured them: their sources stop when
   * that window closes.
   */
  setCaptureWindow = (win: Window | undefined): void => {
    if (
      isReactNative() ||
      (this.trackType !== TrackType.AUDIO && this.trackType !== TrackType.VIDEO)
    ) {
      throw new Error(
        'Custom capture windows are only supported for web camera and microphone managers.',
      );
    }
    this.captureWindow = win;
  };

  protected getCaptureMediaDevices = (): MediaDevices | undefined => {
    const win = this.captureWindow;
    return win && !win.closed && win.document.hasFocus()
      ? win.navigator.mediaDevices
      : undefined;
  };

  protected readonly call: Call;
  protected readonly trackType: TrackType;
  protected subscriptions: (() => void)[] = [];
  protected currentStreamCleanups: (() => void)[] = [];
  protected devicePersistence: Required<DevicePersistenceOptions>;
  protected areSubscriptionsSetUp = false;
  private isTrackStoppedDueToTrackEnd = false;
  // the stream was enabled while the call wasn't JOINED, so it isn't published
  private publishDeferred = false;
  private interruptedTrackRecovery: InterruptedTrackRecovery;
  private isRecoveringInterruptedTrack = false;
  private filter: MediaStreamFilterEntry | undefined;
  // the stop() of filter tracks before chainWith made it stop the parent too
  private unchainedTrackStops = new WeakMap<MediaStreamTrack, () => void>();
  private virtualDevicesSubject = new BehaviorSubject<VirtualDeviceEntry<C>[]>(
    [],
  );
  private activeVirtualSession: ActiveVirtualSession | undefined;
  private virtualDeviceConcurrencyTag = Symbol('virtualDeviceConcurrencyTag');
  private statusChangeConcurrencyTag = Symbol('statusChangeConcurrencyTag');
  private filterRegistrationConcurrencyTag = Symbol(
    'filterRegistrationConcurrencyTag',
  );

  protected constructor(
    call: Call,
    state: S,
    trackType: TrackType,
    devicePersistence: Required<DevicePersistenceOptions>,
  ) {
    this.call = call;
    this.state = state;
    this.trackType = trackType;
    this.devicePersistence = devicePersistence;
    this.logger = videoLoggerSystem.getLogger(
      `${TrackType[trackType].toLowerCase()} manager`,
    );
    this.interruptedTrackRecovery = new InterruptedTrackRecovery({
      recover: this.recoverInterruptedTrack,
      isInterrupted: this.isCaptureInterrupted,
      watch: this.watchInterruptionEnd,
      trace: (phase, attempt) =>
        this.call.tracer.trace('navigator.mediaDevices.trackEnded.recovery', {
          trackType: TrackType[this.trackType],
          phase,
          attempt,
        }),
    });
    this.setup();
  }

  setup() {
    if (this.areSubscriptionsSetUp) return;
    this.areSubscriptionsSetUp = true;

    if (
      deviceIds$ &&
      !isReactNative() &&
      (this.trackType === TrackType.AUDIO || this.trackType === TrackType.VIDEO)
    ) {
      this.handleDisconnectedOrReplacedDevices();
    }

    if (this.devicePersistence.enabled) {
      this.subscriptions.push(
        createSubscription(
          combineLatest([
            this.state.selectedDevice$,
            this.state.status$,
            this.state.browserPermissionState$,
          ]),
          ([selectedDevice, status, browserPermissionState]) => {
            if (
              !status ||
              (this.isTrackStoppedDueToTrackEnd && status === 'disabled') ||
              browserPermissionState !== 'granted'
            )
              return;

            this.persistPreference(selectedDevice, status);
          },
        ),
      );
    }
  }

  /**
   * Lists the available audio/video devices
   *
   * Note: It prompts the user for a permission to use devices (if not already granted)
   *
   * @returns an Observable that will be updated if a device is connected or disconnected
   */
  listDevices(): Observable<MediaDeviceInfo[]> {
    return combineLatest([this.getDevices(), this.virtualDevicesSubject]).pipe(
      map(([real, virtual]) => [
        ...real,
        ...virtual.map((d) =>
          createSyntheticDevice(d.deviceId, d.kind, d.label),
        ),
      ]),
    );
  }

  /**
   * Registers a virtual camera or microphone backed by a caller-supplied
   * stream factory. The device appears in `listDevices()` and can be selected
   * via `select()` like any real device.
   *
   * Web only. React Native is not supported.
   *
   * Only supported for camera and microphone managers; calling on any other
   * manager throws.
   */
  registerVirtualDevice(virtualDevice: VirtualDevice<C>): VirtualDeviceHandle {
    if (isReactNative()) {
      throw new Error('Virtual devices are not supported on React Native.');
    }
    if (
      this.trackType !== TrackType.AUDIO &&
      this.trackType !== TrackType.VIDEO
    ) {
      throw new Error(
        'Virtual devices are only supported for camera and microphone.',
      );
    }

    const deviceId = `stream-virtual:${generateUUIDv4()}`;
    const entry: VirtualDeviceEntry<C> = {
      deviceId,
      kind: this.mediaDeviceKind,
      ...virtualDevice,
    };

    setCurrentValue(this.virtualDevicesSubject, (current) => [
      ...current,
      entry,
    ]);

    return {
      deviceId: entry.deviceId,
      unregister: async () => {
        await withoutConcurrency(this.virtualDeviceConcurrencyTag, async () => {
          setCurrentValue(this.virtualDevicesSubject, (current) =>
            current.filter((d) => d !== entry),
          );
          if (this.activeVirtualSession?.deviceId === deviceId) {
            await this.stopActiveVirtualSession();
          }
        });

        if (this.state.selectedDevice === deviceId) {
          await this.statusChangeSettled();

          await this.disable({ forceStop: true });
          await this.select(undefined);
        }
      },
    };
  }

  protected sanitizeVirtualStream(stream: MediaStream): MediaStream {
    stream.getTracks().forEach((track) => {
      const originalGetSettings = track.getSettings.bind(track);
      track.getSettings = () => {
        const settings = originalGetSettings();
        // eslint-disable-next-line @typescript-eslint/no-unused-vars
        const { deviceId, ...rest } = settings;
        return rest;
      };
    });

    return stream;
  }

  protected findVirtualDevice(deviceId: string | undefined) {
    if (!deviceId) return undefined;
    return getCurrentValue(this.virtualDevicesSubject).find(
      (d) => d.deviceId === deviceId,
    );
  }

  private async stopActiveVirtualSession() {
    const session = this.activeVirtualSession;
    this.activeVirtualSession = undefined;
    await session?.stop?.();
  }

  protected async getSelectedStream(constraints: C): Promise<MediaStream> {
    const deviceId = this.state.selectedDevice;
    if (!deviceId?.startsWith('stream-virtual')) {
      return this.getStream(constraints);
    }

    return withoutConcurrency(this.virtualDeviceConcurrencyTag, async () => {
      const virtualDevice = this.findVirtualDevice(deviceId);
      if (!virtualDevice) {
        throw new Error(`Virtual device is not registered: ${deviceId}`);
      }

      await this.stopActiveVirtualSession();
      const { stream, stop } = await virtualDevice.getUserMedia(constraints);
      this.activeVirtualSession = { deviceId, stop };

      return this.sanitizeVirtualStream(stream);
    });
  }

  /**
   * Returns `true` when this device is in enabled state.
   */
  get enabled() {
    return this.state.status === 'enabled';
  }

  /**
   * Starts stream.
   */
  async enable() {
    this.cancelInterruptedTrackRecovery();
    this.state.prevStatus = this.state.optimisticStatus;
    if (this.state.optimisticStatus === 'enabled') {
      return;
    }
    this.state.setPendingStatus('enabled');

    await withCancellation(this.statusChangeConcurrencyTag, async (signal) => {
      try {
        await this.unmuteStream();
        this.state.setStatus('enabled');
      } finally {
        if (!signal.aborted) {
          this.state.setPendingStatus(this.state.status);
        }
      }
    });
  }

  /**
   * Stops or pauses the stream based on state.disableMode
   */
  async disable(options: { forceStop?: boolean }): Promise<void>;
  async disable(forceStop?: boolean): Promise<void>;
  async disable(forceStopOrOptions?: boolean | { forceStop?: boolean }) {
    const forceStop =
      typeof forceStopOrOptions === 'boolean'
        ? forceStopOrOptions
        : (forceStopOrOptions?.forceStop ?? false);

    this.cancelInterruptedTrackRecovery();
    this.state.prevStatus = this.state.optimisticStatus;
    this.state.setError(undefined);
    if (!forceStop && this.state.optimisticStatus === 'disabled') {
      return;
    }

    this.state.setPendingStatus('disabled');

    await withCancellation(this.statusChangeConcurrencyTag, async (signal) => {
      try {
        const stopTracks =
          forceStop || this.state.disableMode === 'stop-tracks';
        await this.muteStream(stopTracks);
        this.state.setStatus('disabled');
        this.state.setError(undefined);
      } finally {
        if (!signal.aborted) {
          this.state.setPendingStatus(this.state.status);
        }
      }
    });
  }

  /**
   * Returns a promise that resolves when all pe
   */
  async statusChangeSettled() {
    await settled(this.statusChangeConcurrencyTag);
  }

  /**
   * If status was previously enabled, it will re-enable the device.
   */
  async resume() {
    if (
      this.state.prevStatus === 'enabled' &&
      this.state.status !== 'enabled'
    ) {
      await this.enable();
    }
  }

  /**
   * If the current device status is disabled, it will enable the device,
   * else it will disable it.
   */
  async toggle() {
    if (this.interruptedTrackRecovery.isArmed()) {
      // the device shows as off while its recovery waits: a toggle turns it
      // on, also when the same tap just started a recovery attempt
      return await this.enable();
    }
    if (this.state.optimisticStatus === 'enabled') {
      return await this.disable();
    } else {
      return await this.enable();
    }
  }

  /**
   * Registers the filter applied to the stream. A device runs one filter at
   * a time: registering a filter replaces the one that runs, if any.
   *
   * The filter gets the device stream, and it should return a new stream
   * with the filter applied. The filter is swapped on the live stream,
   * without restarting the device, unless the new or the replaced filter
   * needs its own capture constraints.
   *
   * @param filter the filter to register.
   * @param options the capture constraints the filter needs, if any.
   * @returns `registered` resolves once the filter is applied, and
   * `unregister` removes it. Unregistering a filter that a newer one
   * replaced does nothing.
   */
  registerFilter(
    filter: MediaStreamFilter,
    options: MediaStreamFilterOptions = {},
  ): MediaStreamFilterRegistrationResult {
    const entry: MediaStreamFilterEntry = {
      start: filter,
      constraints: options.constraints,
      stop: undefined,
    };
    this.call.tracer.trace(`registerFilter.${TrackType[this.trackType]}`, null);
    const registered = withoutConcurrency(
      this.filterRegistrationConcurrencyTag,
      async () => {
        await settled(this.statusChangeConcurrencyTag);
        await this.setFilter(entry);
      },
    );

    return {
      registered,
      unregister: () =>
        withoutConcurrency(this.filterRegistrationConcurrencyTag, async () => {
          await settled(this.statusChangeConcurrencyTag);
          // a newer filter replaced this one
          if (this.filter !== entry) return;
          await this.setFilter(undefined);
          this.call.tracer.trace(
            `unregisterFilter.${TrackType[this.trackType]}`,
            null,
          );
        }),
    };
  }

  /**
   * Replaces the filter that runs: on the live stream when it can, and by
   * restarting the device otherwise.
   */
  private setFilter = async (next: MediaStreamFilterEntry | undefined) => {
    const previous = this.filter;
    this.filter = next;
    if (await this.swapFilterInPlace(previous, next)) return;
    this.stopFilter(previous);
    await this.applySettingsToStream();
  };

  /**
   * Starts the filter on the device stream. Resolves with the device stream
   * itself when there is no filter, or when the filter fails to start.
   */
  private startFilter = async (
    entry: MediaStreamFilterEntry | undefined,
    rootStream: MediaStream,
  ): Promise<MediaStream> => {
    if (!entry) return rootStream;
    try {
      const { output, stop } = entry.start(rootStream);
      entry.stop = stop;
      return await output;
    } catch (error) {
      this.logger.warn('Filter failed to start and will be ignored', error);
      return rootStream;
    }
  };

  /**
   * Runs the cleanup of the filter, once per start.
   */
  private stopFilter = (entry: MediaStreamFilterEntry | undefined) => {
    const stop = entry?.stop;
    if (!entry || !stop) return;
    entry.stop = undefined;
    stop();
  };

  /**
   * The constraints to capture the device with: the default ones, and the
   * ones the registered filter needs.
   *
   * @param deviceId the device to capture.
   */
  protected getCaptureConstraints = (deviceId: string | undefined): C =>
    this.getResolvedConstraints({
      ...this.state.defaultConstraints,
      ...this.filter?.constraints,
      deviceId: deviceId ? { exact: deviceId } : undefined,
    } as C);

  /**
   * Whether the filter can be swapped on the live stream: the device is on,
   * its tracks are live, and neither filter needs its own capture
   * constraints, which only apply to a new stream.
   */
  private canSwapFilterInPlace = (
    previous: MediaStreamFilterEntry | undefined,
    next: MediaStreamFilterEntry | undefined,
  ): boolean => {
    const { mediaStream, rootMediaStream } = this.state;
    if (!this.enabled || !mediaStream || !rootMediaStream) return false;
    const tracks = [...mediaStream.getTracks(), ...rootMediaStream.getTracks()];
    if (!tracks.every((t) => t.readyState === 'live')) return false;
    return !previous?.constraints && !next?.constraints;
  };

  /**
   * Swaps the filter on the live device stream, and publishes its output,
   * or the device stream when there is no filter. Returns `false` when it
   * can't, and the device should be restarted instead.
   */
  private swapFilterInPlace = async (
    previous: MediaStreamFilterEntry | undefined,
    next: MediaStreamFilterEntry | undefined,
  ): Promise<boolean> => {
    const result = await withCancellation(
      this.statusChangeConcurrencyTag,
      async () => {
        const rootStream = this.state.rootMediaStream;
        const current = this.state.mediaStream;
        if (
          !rootStream ||
          !current ||
          !this.canSwapFilterInPlace(previous, next)
        ) {
          return false;
        }

        const output = await this.startFilter(next, rootStream);
        if (this.call.state.callingState === CallingState.JOINED) {
          try {
            await this.publishStream(output);
          } catch (error) {
            this.logger.warn('Failed to publish the filtered stream', error);
            if (output !== rootStream) {
              output.getTracks().forEach((track) => track.stop());
            }
            this.stopFilter(next);
            return false;
          }
        }
        if (output !== rootStream) this.chainWith(rootStream, output);

        // stop the previous filter, but keep the device tracks running: undo
        // chainWith first, as the filter cleanup may stop its own output
        const previousOutput = current !== rootStream ? current : undefined;
        previousOutput?.getTracks().forEach((track) => {
          const stop = this.unchainedTrackStops.get(track);
          if (stop) track.stop = stop;
        });
        this.stopFilter(previous);
        previousOutput?.getTracks().forEach((track) => track.stop());
        this.state.setMediaStream(output, rootStream);
        return true;
      },
    );
    // 'canceled': a newer status change is queued, restart after it
    return result === true;
  };

  /**
   * Will set the default constraints for the device.
   *
   * @param constraints the constraints to set.
   */
  setDefaultConstraints(constraints: C) {
    this.state.setDefaultConstraints(constraints);
  }

  /**
   * Selects a device.
   *
   * Note: This method is not supported in React Native
   * @param deviceId the device id to select.
   */
  async select(deviceId: string | undefined) {
    if (isReactNative()) {
      throw new Error('This method is not supported in React Native.');
    }
    this.cancelInterruptedTrackRecovery();
    const prevDeviceId = this.state.selectedDevice;
    if (deviceId === prevDeviceId) {
      return;
    }
    const wasEnabled = this.enabled;
    try {
      this.state.setDevice(deviceId);
      await this.applySettingsToStream();
    } catch (error) {
      this.state.setDevice(prevDeviceId);
      await this.restorePreviousDevice(wasEnabled);
      throw error;
    }
  }

  /**
   * A failed switch has already stopped the previous stream. Starts it
   * again, unless a newer status change is queued and decides the outcome.
   */
  private restorePreviousDevice = async (wasEnabled: boolean) => {
    if (!wasEnabled || this.state.status !== 'disabled') return;
    if (hasPending(this.statusChangeConcurrencyTag)) return;
    try {
      await this.enable();
    } catch (err) {
      this.logger.warn('Failed to restore the previous device', err);
    }
  };

  /**
   * Disposes the manager.
   *
   * @internal
   */
  dispose = () => {
    this.interruptedTrackRecovery.cancel();
    this.runCurrentStreamCleanups();
    this.subscriptions.forEach((s) => s());
    this.subscriptions = [];
    this.areSubscriptionsSetUp = false;
    this.virtualDevicesSubject.next([]);
  };

  private runCurrentStreamCleanups = () => {
    this.currentStreamCleanups.forEach((c) => c());
    this.currentStreamCleanups = [];
  };

  /**
   * Restarts the stream so it picks up the current settings (device,
   * constraints, filters). A restart doesn't change the status: the device
   * stays enabled while its stream is replaced, and reads as disabled only
   * when the new stream can't be started.
   */
  protected async applySettingsToStream() {
    // Queuing a restart cancels a status change that hasn't started yet.
    // A pending disable() makes the restart moot, and the next enable()
    // starts the stream with the current settings.
    if (this.state.optimisticStatus === 'disabled') return;

    await withCancellation(this.statusChangeConcurrencyTag, async (signal) => {
      if (!this.enabled) return;
      try {
        await this.muteStream();
        // the queued status change takes over from the stopped stream
        if (signal.aborted) return;
        try {
          await this.unmuteStream();
        } catch (err) {
          this.state.setStatus('disabled');
          throw err;
        }
      } finally {
        if (!signal.aborted) {
          this.state.setPendingStatus(this.state.status);
        }
      }
    });
  }

  protected abstract getDevices(): Observable<MediaDeviceInfo[]>;

  protected getResolvedConstraints(constraints: C): C {
    return constraints;
  }

  protected abstract getStream(constraints: C): Promise<MediaStream>;

  protected publishStream(
    stream: MediaStream,
    options?: TrackPublishOptions,
  ): Promise<void> {
    this.publishDeferred = false;
    return this.call.publish(stream, this.trackType, options);
  }

  protected stopPublishStream(): Promise<void> {
    return this.call.stopPublish(...this.getPublishedTrackTypes());
  }

  /**
   * The track types this device publishes its stream as.
   */
  protected getPublishedTrackTypes = (): TrackType[] => [this.trackType];

  /**
   * Publishes the stream enabled while the call wasn't JOINED, after a
   * reconnect that kept the publisher as it was before.
   *
   * @internal
   */
  syncPublishedStream = async () => {
    await this.statusChangeSettled();
    if (this.call.state.callingState !== CallingState.JOINED) return;
    if (!this.publishDeferred) return;
    this.publishDeferred = false;
    const { mediaStream } = this.state;
    if (!this.enabled || !mediaStream) return;
    if (this.call.publisher?.isPublishing(this.trackType)) return;
    if (!this.call.permissionsContext.canPublish(this.trackType)) return;
    await this.publishStream(mediaStream);
  };

  protected getTracks(): MediaStreamTrack[] {
    return this.state.mediaStream?.getTracks() ?? [];
  }

  protected async muteStream(stopTracks: boolean = true) {
    const mediaStream = this.state.mediaStream;
    if (!mediaStream) return;
    this.logger.debug(`${stopTracks ? 'Stopping' : 'Disabling'} stream`);
    this.publishDeferred = false;
    await this.stopPublishStream();
    this.muteLocalStream(stopTracks);
    const allEnded = this.getTracks().every((t) => t.readyState === 'ended');
    if (allEnded) {
      try {
        await this.releaseStream(mediaStream);
      } finally {
        this.state.setMediaStream(undefined, undefined);
        this.setLocalInterrupted(false);
      }
    }
  }

  /**
   * Releases what the device holds on to for a stream whose tracks ended:
   * the virtual device session, the React Native stream, the listeners
   * and the filter.
   */
  private releaseStream = async (mediaStream: MediaStream) => {
    try {
      await this.stopActiveVirtualSession();
    } finally {
      // @ts-expect-error release() is present in react-native-webrtc
      if (typeof mediaStream.release === 'function') {
        // @ts-expect-error called to dispose the stream in RN
        mediaStream.release();
      }
      this.runCurrentStreamCleanups();
      this.stopFilter(this.filter);
    }
  };

  /**
   * Stops and releases a stream captured for a publish that failed. It never
   * reached the device state, so `disable()` can't stop it later.
   */
  private releaseUnpublishedStream = async (
    stream: MediaStream,
    rootStream: MediaStream | undefined,
  ) => {
    const tracks = [...stream.getTracks(), ...(rootStream?.getTracks() ?? [])];
    for (const track of tracks) {
      if (track.readyState === 'live') track.stop();
    }
    await this.releaseStream(stream).catch((err) => {
      this.logger.warn('Failed to release the unpublished stream', err);
    });
  };

  protected reconcileOptimisticStatus = async (): Promise<void> => {
    const target = this.state.optimisticStatus;
    await withCancellation(this.statusChangeConcurrencyTag, async (signal) => {
      try {
        if (
          target === 'enabled' &&
          (this.state.status !== 'enabled' || !this.state.mediaStream)
        ) {
          await this.unmuteStream();
          if (!signal.aborted) this.state.setStatus('enabled');
        } else if (target === 'disabled' && this.state.status === 'enabled') {
          // mirror whatever disable() does to stop/pause the track per disableMode
          if (!signal.aborted) this.state.setStatus('disabled');
        }
      } finally {
        if (!signal.aborted) this.state.setPendingStatus(this.state.status);
      }
    });
  };

  private disableTracks() {
    this.getTracks().forEach((track) => {
      if (track.enabled) track.enabled = false;
    });
  }

  private enableTracks() {
    this.getTracks().forEach((track) => {
      if (!track.enabled) track.enabled = true;
    });
  }

  private stopTracks() {
    this.getTracks().forEach((track) => {
      if (track.readyState === 'live') track.stop();
    });
  }

  private muteLocalStream(stopTracks: boolean) {
    if (!this.state.mediaStream) {
      return;
    }
    if (stopTracks) {
      this.stopTracks();
    } else {
      this.disableTracks();
    }
  }

  /**
   * Chains the filter stream to the device stream it is derived from.
   *
   * Once a filter's track is stopped, the tracks of the device stream
   * aren't automatically stopped. This leads to a situation where the
   * camera indicator light is still on even though the user stopped
   * publishing video.
   *
   * This function works around this issue by patching the stop() method of
   * the filter's tracks to also stop the device tracks of the same kind.
   * Here we assume that the device stream has only one track of each kind.
   *
   * @param parent the device stream.
   * @param filterStream the stream the filter returned.
   */
  private chainWith = (parent: MediaStream, filterStream: MediaStream) => {
    // TODO OL: take care of track.enabled property as well
    filterStream.getTracks().forEach((track) => {
      const originalStop = track.stop;
      this.unchainedTrackStops.set(track, originalStop);
      track.stop = function stop() {
        originalStop.call(track);
        parent.getTracks().forEach((parentTrack) => {
          if (parentTrack.kind === track.kind) {
            parentTrack.stop();
          }
        });
      };
    });

    parent.getTracks().forEach((parentTrack) => {
      // When the parent stream abruptly ends, we propagate the event
      // to the filter stream.
      // This usually happens when the camera/microphone permissions
      // are revoked or when the device is disconnected.
      const handleParentTrackEnded = () => {
        filterStream.getTracks().forEach((track) => {
          if (parentTrack.kind !== track.kind) return;
          track.stop();
          track.dispatchEvent(new Event('ended')); // propagate the event
        });
      };
      parentTrack.addEventListener('ended', handleParentTrackEnded);
      this.currentStreamCleanups.push(() => {
        parentTrack.removeEventListener('ended', handleParentTrackEnded);
      });
    });
  };

  protected async unmuteStream() {
    this.logger.debug('Starting stream');
    let stream: MediaStream;
    let rootStreamPromise: Promise<MediaStream> | undefined;
    if (
      this.state.mediaStream &&
      this.getTracks().every((t) => t.readyState === 'live')
    ) {
      stream = this.state.mediaStream;
      this.enableTracks();
    } else {
      // We are about to acquire a new root stream and start the filter on
      // it. Drop any listeners bound to the previous root stream before
      // chainWith below registers new ones for the new one.
      this.runCurrentStreamCleanups();

      const constraints = this.getCaptureConstraints(this.state.selectedDevice);

      // the rootStream represents the stream coming from the actual device
      // e.g. camera or microphone stream
      this.state.setError(undefined);
      rootStreamPromise = this.getSelectedStream(constraints as C);
      rootStreamPromise.catch((error) => {
        this.state.setError(error);
      });
      // we publish the filter output, or the device stream without a filter
      const rootStream = await rootStreamPromise;
      stream = await this.startFilter(this.filter, rootStream);
      if (stream !== rootStream) this.chainWith(rootStream, stream);
    }
    if (this.call.state.callingState === CallingState.JOINED) {
      try {
        await this.publishStream(stream);
      } catch (err) {
        if (this.state.mediaStream === stream) {
          // the device keeps the reused stream: leave it as it was
          this.disableTracks();
        } else {
          await this.releaseUnpublishedStream(stream, await rootStreamPromise);
        }
        throw err;
      }
    } else {
      this.publishDeferred = true;
    }
    if (this.state.mediaStream !== stream) {
      const rootStream = await rootStreamPromise;
      this.state.setMediaStream(stream, rootStream);
      if (rootStream) {
        const handleTrackEnded = async () => {
          this.call.tracer.trace('navigator.mediaDevices.trackEnded', {
            trackType: TrackType[this.trackType],
          });
          const endedByInterruption = this.isEndedByInterruption();
          this.setLocalInterrupted(false);
          await this.statusChangeSettled();
          if (this.enabled) {
            this.isTrackStoppedDueToTrackEnd = true;
            setTimeout(() => {
              this.isTrackStoppedDueToTrackEnd = false;
            }, 2000);
            await this.disable();
            if (endedByInterruption) this.interruptedTrackRecovery.arm();
          }
        };
        const createTrackMuteHandler = (muted: boolean) => () => {
          this.setLocalInterrupted(muted);

          // WebKit's RTCRtpSender encoder can stay stalled after an iOS /
          // macOS audio session interruption even though the track is
          // unmuted. Re-arm the sender on every unmute for any WebKit
          // runtime (Safari + plain iOS WKWebViews). Skipped when the
          // page is hidden because the encoder won't resume until
          // foreground anyway.
          if (!muted && isWebKit() && document.visibilityState !== 'hidden') {
            this.call.refreshPublishedTrack(this.trackType).catch((err) => {
              this.logger.warn('Failed to refresh track on system unmute', err);
            });
          }

          // report all tracks on mobile, and only Video on desktop browsers
          if (isMobile() || this.trackType == TrackType.VIDEO) {
            this.call.tracer.trace('navigator.mediaDevices.muteStateUpdated', {
              trackType: TrackType[this.trackType],
              muted,
            });
            this.call
              .notifyTrackMuteState(muted, this.trackType)
              .catch((err) => {
                this.logger.warn('Error while notifying track mute state', err);
              });
          }
        };
        rootStream.getTracks().forEach((track) => {
          const muteHandler = createTrackMuteHandler(true);
          const unmuteHandler = createTrackMuteHandler(false);
          track.addEventListener('mute', muteHandler);
          track.addEventListener('unmute', unmuteHandler);
          track.addEventListener('ended', handleTrackEnded);
          this.currentStreamCleanups.push(() => {
            track.removeEventListener('mute', muteHandler);
            track.removeEventListener('unmute', unmuteHandler);
            track.removeEventListener('ended', handleTrackEnded);
          });
        });
        const initialMuted = rootStream.getTracks().some((t) => t.muted);
        this.setLocalInterrupted(initialMuted);
      } else {
        this.setLocalInterrupted(false);
      }
    }
  }

  /**
   * Whether the system, not the user or a removed device, is the likely
   * reason a track of this manager ended just now. iOS ends the capture
   * tracks of a page that loses the microphone or camera to a phone call,
   * Siri or another app, and doesn't restart them afterwards.
   */
  private isEndedByInterruption = () => {
    if (!this.shouldResumeAfterInterruption()) return false;
    if (isReactNative() || !isIOS()) return false;
    if (
      this.trackType !== TrackType.AUDIO &&
      this.trackType !== TrackType.VIDEO
    ) {
      return false;
    }
    const { localParticipant } = this.call.state;
    return (
      !!localParticipant?.interruptedTracks?.includes(this.trackType) ||
      this.isCaptureInterrupted()
    );
  };

  /**
   * The value the app set wins, then `resume_after_interruption` of this
   * device kind in the call settings (`extra_opts.audio` or
   * `extra_opts.video`). Off without either.
   */
  private shouldResumeAfterInterruption = () => {
    if (this.resumeAfterInterruption !== undefined) {
      return this.resumeAfterInterruption;
    }
    const extraOpts = getCallExtraOpts(this.call.state.settings);
    const group =
      this.trackType === TrackType.AUDIO ? extraOpts.audio : extraOpts.video;
    return group?.resume_after_interruption === true;
  };

  private isCaptureInterrupted = () => {
    if (typeof document === 'undefined') return false;
    return document.hidden || sharedAudioContext.isInterrupted();
  };

  /**
   * Invokes `onMaybeOver` when the page becomes visible, the shared audio
   * context reports the end of an interruption, or the user interacts with
   * the page.
   */
  private watchInterruptionEnd = (onMaybeOver: () => void) => {
    const controller = new AbortController();
    const { signal } = controller;
    document.addEventListener('visibilitychange', onMaybeOver, { signal });
    const options = { capture: true, passive: true, signal };
    USER_GESTURE_EVENTS.forEach((type) =>
      document.addEventListener(type, onMaybeOver, options),
    );
    const unwatchAudio = sharedAudioContext.watchInterruptions(
      (interrupted) => {
        if (!interrupted) onMaybeOver();
      },
    );
    return () => {
      controller.abort();
      unwatchAudio();
    };
  };

  /**
   * Enables the device again without counting as a user action, which
   * would cancel the recovery in progress.
   */
  private recoverInterruptedTrack = async () => {
    this.isRecoveringInterruptedTrack = true;
    let enabling: Promise<void>;
    try {
      enabling = this.enable();
    } finally {
      this.isRecoveringInterruptedTrack = false;
    }
    await enabling;
    if (!this.enabled) throw new Error('The device is still disabled');
  };

  private cancelInterruptedTrackRecovery = () => {
    if (this.isRecoveringInterruptedTrack) return;
    this.interruptedTrackRecovery.cancel();
  };

  private setLocalInterrupted = (interrupted: boolean) => {
    const localParticipant = this.call.state.localParticipant;
    if (!localParticipant) return;
    this.call.state.updateParticipant(localParticipant.sessionId, (p) => {
      const current = p.interruptedTracks ?? [];
      const has = current.includes(this.trackType);
      if (interrupted === has) return {};
      const next = interrupted
        ? pushToIfMissing([...current], this.trackType)
        : removeFromIfPresent([...current], this.trackType);
      return { interruptedTracks: next };
    });
  };

  private get mediaDeviceKind(): 'audioinput' | 'videoinput' {
    if (this.trackType === TrackType.AUDIO) return 'audioinput';
    if (this.trackType === TrackType.VIDEO) return 'videoinput';
    throw new Error('Invalid track type');
  }

  private handleDisconnectedOrReplacedDevices() {
    this.subscriptions.push(
      createSubscription(
        combineLatest([
          deviceIds$!.pipe(pairwise()),
          this.state.selectedDevice$,
        ]),
        async ([[prevDevices, currentDevices], deviceId]) => {
          try {
            if (!deviceId) return;
            await this.statusChangeSettled();

            let isDeviceDisconnected = false;
            let isDeviceReplaced = false;
            const currentDevice = this.findDevice(currentDevices, deviceId);
            const prevDevice = this.findDevice(prevDevices, deviceId);
            if (!currentDevice && prevDevice) {
              isDeviceDisconnected = true;
            } else if (
              currentDevice &&
              prevDevice &&
              currentDevice.deviceId === prevDevice.deviceId &&
              currentDevice.groupId !== prevDevice.groupId
            ) {
              isDeviceReplaced = true;
            }

            if (isDeviceDisconnected) {
              this.dispatchDeviceDisconnectedEvent(prevDevice!);
              await this.disable();
              await this.select(undefined);
            }
            if (isDeviceReplaced) {
              if (
                this.isTrackStoppedDueToTrackEnd &&
                this.state.status === 'disabled'
              ) {
                await this.enable();
                this.isTrackStoppedDueToTrackEnd = false;
              } else if (!hasPending(this.statusChangeConcurrencyTag)) {
                await this.applySettingsToStream();
              }
            }
          } catch (err) {
            this.logger.warn(
              'Unexpected error while handling disconnected or replaced device',
              err,
            );
          }
        },
      ),
    );
  }

  protected findDevice(devices: MediaDeviceInfo[], deviceId: string) {
    const kind = this.mediaDeviceKind;
    return devices.find((d) => d.deviceId === deviceId && d.kind === kind);
  }

  private dispatchDeviceDisconnectedEvent(device: MediaDeviceInfo) {
    const event: DeviceDisconnectedEvent = {
      type: 'device.disconnected',
      call_cid: this.call.cid,
      status: this.isTrackStoppedDueToTrackEnd
        ? this.state.prevStatus
        : this.state.status,
      deviceId: device.deviceId,
      label: device.label,
      kind: device.kind,
    };

    this.call.tracer.trace('device.disconnected', event);
    this.call.streamClient.dispatchEvent(event);
  }

  private persistPreference(
    selectedDevice: string | undefined,
    status: InputDeviceStatus,
  ) {
    const deviceKind = this.mediaDeviceKind;
    const deviceKey = deviceKind === 'audioinput' ? 'microphone' : 'camera';
    const muted =
      status === 'disabled' ? true : status === 'enabled' ? false : undefined;

    const { storageKey } = this.devicePersistence;
    if (!selectedDevice) {
      writePreferences(undefined, deviceKey, muted, storageKey);
      return;
    }

    const devices = getCurrentValue(this.listDevices()) || [];
    const currentDevice =
      this.findDevice(devices, selectedDevice) ??
      createSyntheticDevice(
        selectedDevice,
        deviceKind,
        this.getActiveTrackLabel(selectedDevice),
      );

    writePreferences(currentDevice, deviceKey, muted, storageKey);
  }

  /**
   * Returns the label of the active track if it was captured from the given
   * device. Used as a fallback when the device list hasn't been enumerated yet,
   * so the persisted preference still carries the device label.
   */
  private getActiveTrackLabel = (deviceId: string) => {
    const stream = this.state.rootMediaStream;
    const tracks =
      this.trackType === TrackType.AUDIO
        ? stream?.getAudioTracks()
        : stream?.getVideoTracks();
    const track = tracks?.find((t) => t.getSettings().deviceId === deviceId);
    return track?.label;
  };

  protected async applyPersistedPreferences(
    enabledInCallType: boolean,
    forceDisabled = false,
  ) {
    const deviceKey: DevicePreferenceKey =
      this.trackType === TrackType.AUDIO ? 'microphone' : 'camera';
    const preferences = readPreferences(this.devicePersistence.storageKey);
    const preferenceList = toPreferenceList(preferences[deviceKey]);

    if (preferenceList.length === 0) return false;

    let muted: boolean | undefined;
    let appliedDevice = false;
    let appliedMute = false;

    const devices = await firstValueFrom(this.listDevices());
    for (const preference of preferenceList) {
      muted ??= preference.muted;
      if (preference.selectedDeviceId === defaultDeviceId) break;

      const device =
        devices.find((d) => d.deviceId === preference.selectedDeviceId) ??
        devices.find((d) => d.label === preference.selectedDeviceLabel);

      if (device) {
        appliedDevice = true;
        if (!this.state.selectedDevice) {
          await this.select(device.deviceId);
        }
        muted = preference.muted;
        break;
      }
    }

    const canPublish = this.call.permissionsContext.canPublish(this.trackType);
    if (typeof muted === 'boolean' && enabledInCallType && canPublish) {
      await this.applyMutedState(muted, forceDisabled);
      appliedMute = true;
    }

    return appliedDevice || appliedMute;
  }

  private async applyMutedState(muted: boolean, forceDisabled: boolean) {
    if (forceDisabled || this.state.status !== undefined) return;
    if (muted) {
      await this.disable();
    } else {
      await this.enable();
    }
  }
}
