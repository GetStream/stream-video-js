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
import { TrackRecovery } from './TrackRecovery';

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
   * iOS). A track the system muted and didn't unmute after the interruption
   * is restarted too, and so is a microphone that was still muted when the
   * interruption ended. When `false`, the device stays off until the user
   * turns it on again, so nothing is captured without a user action.
   *
   * The end of an interruption is seen through the shared audio context.
   * When it isn't reported, a muted track stays muted and the device stays
   * listed in the local participant's `interruptedTracks`: show that state
   * so the user can turn the device off and on again.
   *
   * Left unset, the call settings decide: `resume_after_interruption: false`
   * in `extra_opts.audio` (microphone) or `extra_opts.video` (camera) turns
   * it off. Without a value there, the device is turned on again.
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
  private trackRecovery: TrackRecovery;
  private isEnablingEndedTrack = false;
  private filter: MediaStreamFilterEntry | undefined;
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
    this.trackRecovery = new TrackRecovery({
      isMicrophone: trackType === TrackType.AUDIO,
      canRecover: this.shouldResumeAfterInterruption,
      isEnabled: () => this.enabled,
      isMuted: this.isRootTrackMuted,
      getAudioTrack: this.getRootAudioTrack,
      enable: this.enableEndedTrack,
      restart: () => this.applySettingsToStream(),
      trace: (phase, attempt) =>
        this.call.tracer.trace('navigator.mediaDevices.trackRecovery', {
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

    this.subscriptions.push(
      createSubscription(this.state.status$, (status) => {
        if (status === 'enabled' && this.isTrackRecoverySupported()) {
          this.trackRecovery.start();
        } else {
          this.trackRecovery.stop();
        }
      }),
    );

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
    this.cancelTrackRecovery();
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

    this.cancelTrackRecovery();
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
    if (this.trackRecovery.isRecoveringEndedTrack()) {
      // the device shows as off while its recovery waits: a toggle turns it
      // on, also while a recovery attempt is in flight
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
   * @returns `registered` resolves once the filter is applied, and
   * `unregister` removes it without restoring an earlier filter.
   * Unregistering a filter that a newer one replaced does nothing.
   */
  registerFilter(
    filter: MediaStreamFilter,
  ): MediaStreamFilterRegistrationResult {
    return this.registerFilterWithConstraints(filter);
  }

  /** Registers a built-in filter with its required capture constraints. */
  protected registerFilterWithConstraints = (
    filter: MediaStreamFilter,
    constraints?: MediaTrackConstraints,
  ): MediaStreamFilterRegistrationResult => {
    const entry: MediaStreamFilterEntry = {
      start: filter,
      constraints,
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
          if (this.filter !== entry) return;
          await this.setFilter(undefined);
          this.call.tracer.trace(
            `unregisterFilter.${TrackType[this.trackType]}`,
            null,
          );
        }),
    };
  };

  protected hasRegisteredFilter = () => !!this.filter;

  /**
   * Sets or removes the filter on the live device stream. Restarts the
   * device when the stream cannot be reused.
   */
  private setFilter = async (next: MediaStreamFilterEntry | undefined) => {
    const previous = this.filter;
    this.filter = next;

    const swapped = await withoutConcurrency(
      this.statusChangeConcurrencyTag,
      async () => {
        const { mediaStream: output, rootMediaStream: source } = this.state;
        if (source && this.canSwapFilter(previous, next)) {
          try {
            await this.publishFiltered(source, next);
            this.stopFilter(previous, output, source);
            return true;
          } catch (error) {
            this.logger.warn('Failed to swap the filter', error);
          }
        }
        if (this.enabled && previous) {
          // cleaned up once the restart releases its stream
          this.currentStreamCleanups.push(() => this.stopFilter(previous));
        } else if (!this.enabled) {
          // a paused stream can't be resumed with the previous filter
          this.stopSource(previous);
        }
        return false;
      },
    );
    if (swapped) return;
    // the device is off: the next enable() starts it with the new filter.
    // Restarting would cancel an enable() waiting in the status queue.
    if (!this.enabled) return;
    const { mediaStream } = this.state;
    try {
      await this.applySettingsToStream();
    } catch (err) {
      // the previous filter's stream still runs (unpublishing failed): keep
      // it registered, so its unregister still works and can be retried
      const live = this.getTracks().some((t) => t.readyState === 'live');
      if (this.state.mediaStream === mediaStream && live) {
        this.filter = previous;
      }
      throw err;
    }
  };

  /**
   * Whether the filter can be swapped on the live device stream. The device
   * has to be restarted instead when it is off, its tracks ended, or a
   * filter needs its own capture constraints, which only apply to a new
   * stream.
   */
  private canSwapFilter = (
    previous: MediaStreamFilterEntry | undefined,
    next: MediaStreamFilterEntry | undefined,
  ) => {
    const { mediaStream, rootMediaStream } = this.state;
    if (!this.enabled || !mediaStream || !rootMediaStream) return false;
    if (!this.getTracks().every((t) => t.readyState === 'live')) return false;
    return !previous?.constraints && !next?.constraints;
  };

  /**
   * Starts the filter on the device stream and publishes its output, or the
   * device stream when there is no filter. When it can't be published, the
   * filter is stopped and an error is thrown.
   */
  private publishFiltered = async (
    source: MediaStream,
    filter: MediaStreamFilterEntry | undefined,
  ) => {
    const output = await this.startFilter(filter, source);
    // checked once the filter started: a reconnect may have begun meanwhile
    if (this.call.state.callingState === CallingState.JOINED) {
      try {
        await this.publishStream(output);
      } catch (err) {
        this.stopFilter(filter, output, source);
        throw err;
      }
    } else if (this.call.publisher?.isPublishing(this.trackType)) {
      // a deferred publish would keep the old sender
      this.stopFilter(filter, output, source);
      throw new Error('Reconnecting with the stream published');
    } else {
      this.publishDeferred = true;
    }
    this.state.setMediaStream(output, source);
  };

  /**
   * Starts the filter on the device stream. Resolves with its output, or
   * with the device stream when there is no filter or it fails to start.
   */
  private startFilter = async (
    filter: MediaStreamFilterEntry | undefined,
    source: MediaStream,
  ): Promise<MediaStream> => {
    if (!filter) return source;
    try {
      const { output, stop } = filter.start(source);
      filter.stop = stop;
      return await output;
    } catch (error) {
      this.logger.warn('Filter failed to start and will be ignored', error);
      this.stopFilter(filter);
      return source;
    }
  };

  /**
   * Runs the filter cleanup and stops its output tracks. The device tracks
   * it runs on keep running.
   */
  private stopFilter = (
    filter: MediaStreamFilterEntry | undefined,
    output?: MediaStream,
    source?: MediaStream,
  ) => {
    const stop = filter?.stop;
    if (filter) filter.stop = undefined;
    try {
      stop?.();
    } catch (error) {
      // the tracks still have to stop
      this.logger.warn('Filter cleanup failed', error);
    }
    const sourceTracks = source?.getTracks() ?? [];
    output?.getTracks().forEach((track) => {
      if (!sourceTracks.includes(track)) track.stop();
    });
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
    this.cancelTrackRecovery();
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
    this.trackRecovery.cancel();
    this.trackRecovery.stop();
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
   * Stops the filter and the device stream it runs on. The streams stay in
   * the state until they are released or replaced.
   */
  protected stopSource = (filter = this.filter) => {
    const { mediaStream, rootMediaStream: source } = this.state;
    this.stopFilter(filter, mediaStream, source);
    source?.getTracks().forEach((track) => {
      if (track.readyState === 'live') track.stop();
    });
  };

  /**
   * Releases what the device holds on to for a stream whose tracks ended:
   * the virtual device session, the React Native stream, the listeners
   * and the filters.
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
    this.stopSource();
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
      // We are about to acquire a new root stream. Drop any listeners
      // bound to the previous root stream before new ones are registered.
      this.runCurrentStreamCleanups();

      const constraints = this.getCaptureConstraints(this.state.selectedDevice);

      // the rootStream represents the stream coming from the actual device
      // e.g. camera or microphone stream
      this.state.setError(undefined);
      rootStreamPromise = this.getSelectedStream(constraints);
      rootStreamPromise.catch((error) => {
        this.state.setError(error);
      });
      // we publish the filter output, or the device stream without a filter
      stream = await this.startFilter(this.filter, await rootStreamPromise);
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
          // end the filter output with the device, so the stream reads as ended
          this.stopSource();
          this.setLocalInterrupted(false);
          await this.statusChangeSettled();
          if (this.enabled) {
            this.isTrackStoppedDueToTrackEnd = true;
            setTimeout(() => {
              this.isTrackStoppedDueToTrackEnd = false;
            }, 2000);
            await this.disable();
            if (endedByInterruption) this.trackRecovery.onTrackEnded();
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
    if (!this.isTrackRecoverySupported()) return false;
    const { localParticipant } = this.call.state;
    return (
      !!localParticipant?.interruptedTracks?.includes(this.trackType) ||
      this.isCaptureInterrupted()
    );
  };

  /**
   * The value the app set wins, then `resume_after_interruption` of this
   * device kind in the call settings (`extra_opts.audio` or
   * `extra_opts.video`). On without either.
   */
  private shouldResumeAfterInterruption = () => {
    if (this.resumeAfterInterruption !== undefined) {
      return this.resumeAfterInterruption;
    }
    const extraOpts = getCallExtraOpts(this.call.state.settings);
    const group =
      this.trackType === TrackType.AUDIO ? extraOpts.audio : extraOpts.video;
    return group?.resume_after_interruption !== false;
  };

  /**
   * Only iOS ends or mutes the capture of a page during an interruption
   * without restarting it afterwards.
   */
  private isTrackRecoverySupported = () =>
    !isReactNative() &&
    isIOS() &&
    (this.trackType === TrackType.AUDIO || this.trackType === TrackType.VIDEO);

  /**
   * Whether a live track of the raw device stream is muted. The published
   * stream can be a filter's output (e.g. noise cancellation) that keeps
   * running while the microphone underneath is muted.
   */
  private isRootTrackMuted = () => {
    const stream = this.state.rootMediaStream ?? this.state.mediaStream;
    return !!stream
      ?.getTracks()
      .some((t) => t.readyState === 'live' && t.muted);
  };

  /**
   * The raw microphone track, before any filter: noise cancellation keeps
   * producing output while the microphone underneath delivers nothing.
   */
  private getRootAudioTrack = () => {
    const stream = this.state.rootMediaStream ?? this.state.mediaStream;
    return stream?.getAudioTracks()[0];
  };

  private isCaptureInterrupted = () => {
    if (typeof document === 'undefined') return false;
    return document.hidden || sharedAudioContext.isInterrupted();
  };

  /**
   * Enables the device again without counting as a user action, which
   * would cancel the recovery in progress.
   */
  private enableEndedTrack = async () => {
    this.isEnablingEndedTrack = true;
    let enabling: Promise<void>;
    try {
      enabling = this.enable();
    } finally {
      this.isEnablingEndedTrack = false;
    }
    await enabling;
    if (!this.enabled) throw new Error('The device is still disabled');
  };

  private cancelTrackRecovery = () => {
    if (this.isEnablingEndedTrack) return;
    this.trackRecovery.cancel();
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
