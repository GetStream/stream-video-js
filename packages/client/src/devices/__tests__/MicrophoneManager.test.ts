import { VideoApi } from '../../gen/coordinator/video/VideoApi';
import { ApiClient } from '../../coordinator/connection/api-client';
import { afterEach, beforeEach, describe, expect, it, Mock, vi } from 'vitest';
import { fromPartial } from '@total-typescript/shoehorn';
import { NoiseCancellationStub } from './NoiseCancellationStub';
import { Call } from '../../Call';
import { StreamClient } from '../../coordinator/connection/client';
import { sleep } from '../../coordinator/connection/utils';
import { OwnCapability } from '../../gen/coordinator';
import {
  AudioBitrateProfile,
  NoiseCancellationEngine,
  TrackType,
} from '../../gen/video/sfu/models/models';
import { CallingState, ClientState } from '../../store';
import {
  createLocalStorageMock,
  emitDeviceIds,
  mockAudioDevices,
  mockAudioStream,
  mockBrowserPermission,
  mockCall,
  mockDeviceIds$,
} from './mocks';
import { createAudioStreamForDevice } from './mediaStreamTestHelpers';
import { setupAudioContextMock } from './web-audio.mocks';
import { getAudioStream } from '../devices';
import { MicrophoneManager } from '../MicrophoneManager';
import { of } from 'rxjs';
import {
  createSoundDetector,
  SoundStateChangeHandler,
} from '../../helpers/sound-detector';
import {
  createNoAudioDetector,
  NoAudioDetectorOptions,
} from '../../helpers/no-audio-detector';
import { PermissionsContext } from '../../permissions';
import { Tracer } from '../../stats';
import { settled, withoutConcurrency } from '../../helpers/concurrency';
import {
  defaultDeviceId,
  readPreferences,
  toPreferenceList,
} from '../devicePersistence';
import { ClientEventReporter } from '../../reporting';
import { setOSInfo } from '../../helpers/client-details';
import type { OS } from '../../gen/video/sfu/models/models';

vi.mock('../devices.ts', () => {
  console.log('MOCKING devices API');
  return {
    disposeOfMediaStream: vi.fn(),
    getAudioDevices: vi.fn(() => {
      return of(mockAudioDevices);
    }),
    getAudioStream: vi.fn(() => Promise.resolve(mockAudioStream())),
    getAudioBrowserPermission: () => mockBrowserPermission,
    getVideoBrowserPermission: () => mockBrowserPermission,
    deviceIds$: mockDeviceIds$(),
    resolveDeviceId: (deviceId) => deviceId,
  };
});

vi.mock('../../helpers/sound-detector.ts', () => {
  console.log('MOCKING sound detector');
  return {
    createSoundDetector: vi.fn(() => () => {}),
  };
});

vi.mock('../../helpers/no-audio-detector.ts', () => {
  console.log('MOCKING no-audio detector');
  return {
    createNoAudioDetector: vi.fn(() => async () => {}),
  };
});

vi.mock('../../Call.ts', () => {
  console.log('MOCKING Call');
  return {
    Call: vi.fn(function () {
      return mockCall();
    }),
  };
});

vi.mock('../../reporting/ClientEventReporter', () => ({
  ClientEventReporter: vi.fn(function () {
    return {};
  }),
}));

describe('MicrophoneManager', () => {
  let manager: MicrophoneManager;
  let call: Call;

  beforeEach(() => {
    setupAudioContextMock();
    vi.spyOn(mockBrowserPermission, 'asStateObservable').mockReturnValue(
      of('granted'),
    );

    const streamClient = new StreamClient('abc123');
    call = new Call({
      id: '',
      type: '',
      streamClient,
      videoApi: new VideoApi(new ApiClient(streamClient)),
      clientEventReporter: new ClientEventReporter({ streamClient }),
      clientState: new ClientState(),
    });
    const devicePersistence = { enabled: false, storageKey: '' };
    manager = new MicrophoneManager(call, devicePersistence, 'disable-tracks');
  });
  it('keeps the microphone on when a second select() overlaps the first', async () => {
    await manager.enable();

    await Promise.all([
      manager.select(mockAudioDevices[1].deviceId),
      manager.select(mockAudioDevices[2].deviceId),
    ]);
    await manager.statusChangeSettled();

    expect(manager.state.status).toBe('enabled');
    expect(manager.state.optimisticStatus).toBe('enabled');
    expect(manager.state.mediaStream).toBeDefined();
    expect((getAudioStream as Mock).mock.lastCall[0]).toMatchObject({
      deviceId: { exact: mockAudioDevices[2].deviceId },
    });
  });

  it('keeps a queued disable when another microphone is selected', async () => {
    await manager.enable();
    const nextDeviceId = mockAudioDevices[2].deviceId;

    await Promise.all([
      manager.select(mockAudioDevices[1].deviceId),
      manager.disable(),
      manager.select(nextDeviceId),
    ]);
    await manager.statusChangeSettled();

    expect(manager.state.status).toBe('disabled');
    expect(manager.state.optimisticStatus).toBe('disabled');
    expect(manager.state.mediaStream).toBeUndefined();
    expect(manager.state.selectedDevice).toBe(nextDeviceId);
  });

  it('list devices', () => {
    const spy = vi.fn();
    manager.listDevices().subscribe(spy);

    expect(spy).toHaveBeenCalledWith(mockAudioDevices);
  });

  it('uses the capture window for future captures and supports resetting it', async () => {
    const mediaDevices = {} as MediaDevices;
    const win = {
      closed: false,
      document: { hasFocus: () => true },
      navigator: { mediaDevices },
    } as unknown as Window;
    manager.setCaptureWindow(win);
    await manager.enable();
    expect(getAudioStream).toHaveBeenLastCalledWith(
      expect.any(Object),
      expect.any(Tracer),
      mediaDevices,
    );

    await manager.disable({ forceStop: true });
    manager.setCaptureWindow(undefined);
    await manager.enable();
    expect(getAudioStream).toHaveBeenLastCalledWith(
      expect.any(Object),
      expect.any(Tracer),
      undefined,
    );
  });

  it('get stream', async () => {
    await manager.enable();

    expect(getAudioStream).toHaveBeenCalledWith(
      { deviceId: undefined },
      expect.any(Tracer),
      undefined,
    );
  });

  it('should get device id from stream', async () => {
    expect(manager.state.selectedDevice).toBeUndefined();

    await manager.enable();

    expect(manager.state.selectedDevice).toBeDefined();
  });

  it('publish stream', async () => {
    manager['call'].state.setCallingState(CallingState.JOINED);

    await manager.enable();

    expect(manager['call'].publish).toHaveBeenCalledWith(
      manager.state.mediaStream,
      TrackType.AUDIO,
      { audioBitrateProfile: AudioBitrateProfile.VOICE_STANDARD_UNSPECIFIED },
    );
  });

  it('stop publish stream', async () => {
    manager['call'].state.setCallingState(CallingState.JOINED);
    await manager.enable();

    await manager.disable();

    expect(manager['call'].stopPublish).toHaveBeenCalledWith(TrackType.AUDIO);
  });

  it('disable-enable mic should set track.enabled', async () => {
    await manager.enable();

    expect(manager.state.mediaStream!.getAudioTracks()[0].enabled).toBe(true);

    await manager.disable();

    expect(manager.state.mediaStream!.getAudioTracks()[0].enabled).toBe(false);
  });

  it('disable mic with forceStop should remove the stream', async () => {
    await manager.enable();

    expect(manager.state.mediaStream!.getAudioTracks()[0].enabled).toBe(true);

    await manager.disable();

    expect(manager.state.mediaStream!.getAudioTracks()[0].enabled).toBe(false);

    await manager.disable(true);

    expect(manager.state.mediaStream).toBeUndefined();
  });

  describe('Speaking While Muted', () => {
    it(`should start sound detection if mic is disabled`, async () => {
      await manager.enable();
      // @ts-expect-error private api
      const fn = vi.spyOn(manager, 'startSpeakingWhileMutedDetection');
      await manager.disable();

      await vi.waitUntil(() => fn.mock.calls.length > 0, { timeout: 100 });
      expect(fn).toHaveBeenCalled();
    });

    it('should not start sound detection if browser mic permission is denied', async () => {
      vi.spyOn(mockBrowserPermission, 'asStateObservable').mockReturnValue(
        of('denied'),
      );
      const devicePersistence = { enabled: false, storageKey: '' };
      const innerManager = new MicrophoneManager(
        call,
        devicePersistence,
        'disable-tracks',
      );
      // @ts-expect-error private api
      const fn = vi.spyOn(innerManager, 'startSpeakingWhileMutedDetection');

      await innerManager.enable();

      await sleep(25);
      expect(fn).not.toHaveBeenCalled();
    });

    it(`should stop sound detection if mic is enabled`, async () => {
      manager.state.setSpeakingWhileMuted(true);
      manager['soundDetectorCleanup'] = async () => {};

      await manager.enable();
      // @ts-expect-error private field
      const syncTag = manager.soundDetectorConcurrencyTag;
      await withoutConcurrency(syncTag, () => Promise.resolve());
      await settled(syncTag);

      await sleep(25);
      expect(manager.state.speakingWhileMuted).toBe(false);
    });

    it('should update speaking while muted state', async () => {
      const mock = createSoundDetector as Mock;
      let handler: SoundStateChangeHandler;
      const prevMockImplementation = mock.getMockImplementation();
      mock.mockImplementation((_: MediaStream, h: SoundStateChangeHandler) => {
        handler = h;
      });
      try {
        await manager['startSpeakingWhileMutedDetection']();

        expect(manager.state.speakingWhileMuted).toBe(false);

        handler!({ isSoundDetected: true, audioLevel: 2 });

        expect(manager.state.speakingWhileMuted).toBe(true);

        handler!({ isSoundDetected: false, audioLevel: 0 });

        expect(manager.state.speakingWhileMuted).toBe(false);
      } finally {
        mock.mockImplementation(prevMockImplementation!);
      }
    });

    it('should capture with the call settings constraints', async () => {
      call.state.updateFromCallResponse(
        fromPartial({
          egress: {},
          settings: {
            extra_opts: {
              audio: { media_constraints: { echo_cancellation: false } },
            },
          },
        }),
      );
      vi.mocked(getAudioStream).mockClear();
      vi.mocked(createSoundDetector).mockImplementationOnce(
        () => async () => {},
      );

      await manager['startSpeakingWhileMutedDetection']('device-1');

      expect(getAudioStream).toHaveBeenCalledWith(
        expect.objectContaining({
          echoCancellation: false,
          deviceId: { exact: 'device-1' },
        }),
        expect.any(Tracer),
        undefined,
      );
      await manager['stopSpeakingWhileMutedDetection']();
    });

    it('should not create duplicate sound detectors for the same device', async () => {
      const detectorMock = vi.mocked(createSoundDetector);
      const cleanup = vi.fn(async () => {});
      detectorMock.mockImplementationOnce(() => cleanup);

      await manager['startSpeakingWhileMutedDetection']('device-1');
      await manager['startSpeakingWhileMutedDetection']('device-1');

      expect(detectorMock).toHaveBeenCalledTimes(1);

      await manager['stopSpeakingWhileMutedDetection']();
      expect(cleanup).toHaveBeenCalledTimes(1);
    });

    it('should cleanup previous detector before starting a new device detector', async () => {
      const detectorMock = vi.mocked(createSoundDetector);
      const cleanupFirst = vi.fn(async () => {});
      const cleanupSecond = vi.fn(async () => {});
      detectorMock
        .mockImplementationOnce(() => cleanupFirst)
        .mockImplementationOnce(() => cleanupSecond);

      await manager['startSpeakingWhileMutedDetection']('device-1');
      await manager['startSpeakingWhileMutedDetection']('device-2');

      expect(detectorMock).toHaveBeenCalledTimes(2);
      expect(cleanupFirst).toHaveBeenCalledTimes(1);

      await manager['stopSpeakingWhileMutedDetection']();
      expect(cleanupSecond).toHaveBeenCalledTimes(1);
    });

    // --- this ---
    it('should stop speaking while muted notifications if user loses permission to send audio', async () => {
      await manager.enable();
      await manager.disable();

      // @ts-expect-error private api
      const fn = vi.spyOn(manager, 'stopSpeakingWhileMutedDetection');
      manager['call'].state.setOwnCapabilities([]);

      await vi.waitUntil(() => fn.mock.calls.length > 0, { timeout: 100 });
      expect(fn).toHaveBeenCalled();
    });

    // --- this ---
    it('should start speaking while muted notifications if user gains permission to send audio', async () => {
      await manager.enable();
      await manager.disable();

      manager['call'].state.setOwnCapabilities([]);

      // @ts-expect-error private api
      const fn = vi.spyOn(manager, 'startSpeakingWhileMutedDetection');
      manager['call'].state.setOwnCapabilities([OwnCapability.SEND_AUDIO]);

      await vi.waitUntil(() => fn.mock.calls.length > 0, { timeout: 100 });
      expect(fn).toHaveBeenCalled();
    });

    it(`disables speaking while muted notifications`, async () => {
      // @ts-expect-error - private api
      vi.spyOn(manager, 'startSpeakingWhileMutedDetection');
      // @ts-expect-error - private api
      vi.spyOn(manager, 'stopSpeakingWhileMutedDetection');
      await manager.disableSpeakingWhileMutedNotification();
      await manager.disable();
      expect(manager['stopSpeakingWhileMutedDetection']).toHaveBeenCalled();
      expect(
        manager['startSpeakingWhileMutedDetection'],
      ).not.toHaveBeenCalled();
    });

    it(`enables speaking while muted notifications`, async () => {
      // @ts-expect-error - private api
      vi.spyOn(manager, 'startSpeakingWhileMutedDetection');
      await manager.enableSpeakingWhileMutedNotification();
      await manager.disable();
      expect(manager['startSpeakingWhileMutedDetection']).toHaveBeenCalled();
    });

    describe('mute hand-off', () => {
      let micTrack: MediaStreamTrack;
      let clonedTrack: MediaStreamTrack;

      beforeEach(() => {
        vi.stubGlobal(
          'MediaStream',
          vi.fn(function (this: object, tracks: MediaStreamTrack[]) {
            Object.assign(this, { getTracks: () => tracks });
          }),
        );
        const stream = mockAudioStream();
        [micTrack] = stream.getAudioTracks();
        [clonedTrack] = mockAudioStream().getAudioTracks();
        micTrack.clone = vi.fn(() => clonedTrack);
        vi.mocked(getAudioStream).mockResolvedValueOnce(stream);
        manager.dispose();
        const devicePersistence = { enabled: false, storageKey: '' };
        manager = new MicrophoneManager(call, devicePersistence);
      });

      afterEach(() => {
        vi.unstubAllGlobals();
      });

      const enableAndSettle = async () => {
        await manager.enable();
        await sleep(25);
        vi.mocked(micTrack.clone).mockClear();
        vi.mocked(getAudioStream).mockClear();
        vi.mocked(createSoundDetector).mockClear();
      };

      it('keeps the mic captured by handing a clone to the detector', async () => {
        await enableAndSettle();
        await manager.disable();
        await sleep(25);

        expect(micTrack.readyState).toBe('ended');
        expect(clonedTrack.readyState).toBe('live');
        expect(createSoundDetector).toHaveBeenCalledTimes(1);
        const [detectorStream] = vi.mocked(createSoundDetector).mock.calls[0];
        expect(detectorStream.getTracks()).toEqual([clonedTrack]);
        expect(getAudioStream).not.toHaveBeenCalled();
      });

      it('releases the clone after unmute opened the new capture', async () => {
        await enableAndSettle();
        const cleanup = vi.fn(async () => {});
        vi.mocked(createSoundDetector).mockImplementationOnce(() => cleanup);
        await manager.disable();
        await sleep(25);
        await manager.enable();
        await sleep(25);

        expect(cleanup).toHaveBeenCalledTimes(1);
        expect(getAudioStream).toHaveBeenCalledTimes(1);
        const [captureOrder] =
          vi.mocked(getAudioStream).mock.invocationCallOrder;
        expect(captureOrder).toBeLessThan(cleanup.mock.invocationCallOrder[0]);
      });

      it('releases the clone and keeps the mic live when muting fails', async () => {
        await enableAndSettle();
        vi.mocked(call.stopPublish).mockRejectedValueOnce(
          new Error('SFU unavailable'),
        );

        await expect(manager.disable()).rejects.toThrow('SFU unavailable');
        await sleep(25);

        expect(manager.state.status).toBe('enabled');
        expect(micTrack.readyState).toBe('live');
        expect(clonedTrack.readyState).toBe('ended');
        expect(createSoundDetector).not.toHaveBeenCalled();
      });

      it('releases the clone and falls back when the detector cannot start', async () => {
        await enableAndSettle();
        vi.mocked(createSoundDetector).mockImplementationOnce(() => {
          throw new Error('AudioContext unavailable');
        });

        await manager.disable();
        await sleep(25);

        expect(manager.state.status).toBe('disabled');
        expect(clonedTrack.readyState).toBe('ended');
        expect(getAudioStream).toHaveBeenCalledTimes(1);
      });

      it('unpublishes without waiting for the detector queue', async () => {
        await enableAndSettle();
        let unblock!: () => void;
        const blocker = new Promise<void>((resolve) => (unblock = resolve));
        withoutConcurrency(
          manager['soundDetectorConcurrencyTag'],
          () => blocker,
        );

        const muted = manager.disable();
        await sleep(25);

        expect(call.stopPublish).toHaveBeenCalledWith(TrackType.AUDIO);
        expect(micTrack.readyState).toBe('ended');
        expect(clonedTrack.readyState).toBe('live');
        unblock();
        await muted;
      });

      it('does not open a capture before muting an ended mic track', async () => {
        await enableAndSettle();
        micTrack.stop();

        await manager.disable();
        await sleep(25);

        expect(micTrack.clone).not.toHaveBeenCalled();
        const [unpublished] = vi.mocked(call.stopPublish).mock
          .invocationCallOrder;
        vi.mocked(getAudioStream).mock.invocationCallOrder.forEach((order) => {
          expect(order).toBeGreaterThan(unpublished);
        });
      });

      it('releases the handed-off track when a detector already runs', async () => {
        await manager['startSpeakingWhileMutedDetection']('device-1');
        await manager['startSpeakingWhileMutedDetection'](
          'device-1',
          clonedTrack,
        );

        expect(clonedTrack.readyState).toBe('ended');
      });

      const blockUnpublish = () => {
        let unblock!: () => void;
        vi.mocked(call.stopPublish).mockImplementationOnce(
          () => new Promise<void>((resolve) => (unblock = resolve)),
        );
        return () => unblock();
      };

      it('falls back to a new capture when the mic ends while unpublishing', async () => {
        await enableAndSettle();
        const unblock = blockUnpublish();

        const muted = manager.disable();
        await sleep(25);
        clonedTrack.stop();
        unblock();
        await muted;
        await sleep(25);

        expect(createSoundDetector).toHaveBeenCalledTimes(1);
        const [detectorStream] = vi.mocked(createSoundDetector).mock.calls[0];
        expect(detectorStream.getTracks()).not.toContain(clonedTrack);
        expect(getAudioStream).toHaveBeenCalledTimes(1);
      });

      it.each([
        [
          'the call is left',
          () => call.state.setCallingState(CallingState.LEFT),
        ],
        ['sending audio is revoked', () => call.state.setOwnCapabilities([])],
        [
          'the notification is disabled',
          () => manager.disableSpeakingWhileMutedNotification(),
        ],
      ])('releases the clone when %s while unpublishing', async (_, change) => {
        await enableAndSettle();
        const unblock = blockUnpublish();

        const muted = manager.disable();
        await sleep(25);
        await change();
        unblock();
        await muted;
        await sleep(25);

        expect(clonedTrack.readyState).toBe('ended');
        expect(createSoundDetector).not.toHaveBeenCalled();
      });

      it('releases the clone when another mic is selected while unpublishing', async () => {
        await enableAndSettle();
        const unblock = blockUnpublish();

        const muted = manager.disable();
        await sleep(25);
        const selected = manager.select('other-mic');
        unblock();
        await Promise.all([muted, selected]);
        await sleep(25);

        expect(clonedTrack.readyState).toBe('ended');
        expect(getAudioStream).toHaveBeenCalledWith(
          expect.objectContaining({ deviceId: { exact: 'other-mic' } }),
          expect.any(Tracer),
          undefined,
        );
      });

      it('keeps the detector when a stale unmute is handled after muting again', async () => {
        await enableAndSettle();
        const cleanup = vi.fn(async () => {});
        vi.mocked(createSoundDetector).mockImplementationOnce(() => cleanup);
        let unblock!: () => void;
        const blocker = new Promise<void>((resolve) => (unblock = resolve));
        withoutConcurrency(
          manager['soundDetectorConcurrencyTag'],
          () => blocker,
        );

        await manager.disable();
        await manager.enable();
        await manager.disable();
        unblock();
        await sleep(25);

        expect(manager.state.status).toBe('disabled');
        expect(cleanup).not.toHaveBeenCalled();
        expect(clonedTrack.readyState).toBe('live');
      });

      it('does not hand off the mic when leaving the call', async () => {
        await enableAndSettle();
        call.state.setCallingState(CallingState.LEFT);
        await manager.disable(true);

        expect(micTrack.clone).not.toHaveBeenCalled();
        expect(micTrack.readyState).toBe('ended');
      });
    });
  });

  describe('Media constraints from call settings', () => {
    const setMediaConstraints = (mediaConstraints: object | undefined) => {
      call.state.updateFromCallResponse(
        fromPartial({
          egress: {},
          settings: {
            audio: { noise_cancellation: { mode: 'available' } },
            extra_opts: { audio: { media_constraints: mediaConstraints } },
          },
        }),
      );
    };
    const capturedConstraints = () =>
      vi.mocked(getAudioStream).mock.calls.map(([constraints]) => constraints);

    it('applies the defined constraints only', async () => {
      setMediaConstraints({
        auto_gain_control: false,
        echo_cancellation: true,
      });
      await manager.enable();
      expect(capturedConstraints()).toContainEqual(
        expect.objectContaining({
          autoGainControl: false,
          echoCancellation: true,
        }),
      );
      capturedConstraints().forEach((constraints) => {
        expect(constraints).not.toHaveProperty('noiseSuppression');
      });
    });

    it('adds nothing when the call settings have no constraints', async () => {
      setMediaConstraints(undefined);
      await manager.enable();
      expect(capturedConstraints().length).toBeGreaterThan(0);
      capturedConstraints().forEach((constraints) => {
        expect(constraints).not.toHaveProperty('autoGainControl');
        expect(constraints).not.toHaveProperty('echoCancellation');
        expect(constraints).not.toHaveProperty('noiseSuppression');
      });
    });

    it('lets the app constraints win', async () => {
      setMediaConstraints({ auto_gain_control: false });
      manager.setDefaultConstraints({ autoGainControl: true });
      await manager.enable();
      expect(capturedConstraints()).toContainEqual(
        expect.objectContaining({ autoGainControl: true }),
      );
      expect(capturedConstraints()).not.toContainEqual(
        expect.objectContaining({ autoGainControl: false }),
      );
    });

    it('keeps browser noise suppression off while noise cancellation runs', async () => {
      setMediaConstraints({ noise_suppression: true });
      call.state.setOwnCapabilities([OwnCapability.ENABLE_NOISE_CANCELLATION]);
      await manager.enable();
      expect(capturedConstraints()).toContainEqual(
        expect.objectContaining({ noiseSuppression: true }),
      );

      vi.mocked(getAudioStream).mockClear();
      await manager.enableNoiseCancellation(new NoiseCancellationStub());
      expect(capturedConstraints()).toContainEqual(
        expect.objectContaining({ noiseSuppression: false }),
      );
      expect(capturedConstraints()).not.toContainEqual(
        expect.objectContaining({ noiseSuppression: true }),
      );
    });
  });

  describe('Noise Cancellation', () => {
    it('should register filter if all preconditions are met', async () => {
      call.state.setCallingState(CallingState.IDLE);
      const registerFilter = vi.spyOn(manager, 'registerFilter');
      const noiseCancellation = new NoiseCancellationStub();
      const noiseCancellationEnable = vi.spyOn(noiseCancellation, 'enable');
      await manager.enableNoiseCancellation(noiseCancellation);

      expect(registerFilter).toBeCalled();
      expect(noiseCancellationEnable).not.toBeCalled();
    });

    it('should unregister filter when disabling noise cancellation', async () => {
      const noiseCancellation = new NoiseCancellationStub();
      await manager.enableNoiseCancellation(noiseCancellation);
      await manager.disableNoiseCancellation();
      expect(call.notifyNoiseCancellationStopped).toBeCalled();
    });

    it('reports the engine and model to the SFU', async () => {
      const noiseCancellation = new NoiseCancellationStub();
      noiseCancellation.engine = 'stream';
      noiseCancellation.model = 'tiny';
      await manager.enableNoiseCancellation(noiseCancellation);

      await noiseCancellation.enable();
      expect(call.notifyNoiseCancellationStarting).toHaveBeenCalledWith({
        engine: NoiseCancellationEngine.STREAM,
        model: 'tiny',
      });

      noiseCancellation.engine = undefined;
      noiseCancellation.model = undefined;
      await manager.disableNoiseCancellation();
      // once from the change event, once as the fallback
      expect(call.notifyNoiseCancellationStopped).toHaveBeenCalledTimes(2);
      for (const [payload] of vi.mocked(call.notifyNoiseCancellationStopped)
        .mock.calls) {
        expect(payload).toEqual({
          engine: NoiseCancellationEngine.STREAM,
          model: 'tiny',
        });
      }
    });

    it('reports a new instance without the previous start', async () => {
      const previous = new NoiseCancellationStub();
      previous.engine = 'stream';
      previous.model = 'tiny';
      await manager.enableNoiseCancellation(previous);
      await previous.enable();
      await manager.disableNoiseCancellation();

      await manager.enableNoiseCancellation(new NoiseCancellationStub());
      await manager.disableNoiseCancellation();
      expect(call.notifyNoiseCancellationStopped).toHaveBeenLastCalledWith({
        engine: NoiseCancellationEngine.KRISP_UNSPECIFIED,
        model: '',
      });
    });

    it('reports Krisp with no model when the engine is unknown', async () => {
      const noiseCancellation = new NoiseCancellationStub();
      await manager.enableNoiseCancellation(noiseCancellation);

      await noiseCancellation.enable();
      expect(call.notifyNoiseCancellationStarting).toHaveBeenCalledWith({
        engine: NoiseCancellationEngine.KRISP_UNSPECIFIED,
        model: '',
      });
    });

    it('should turn off browser noise suppression while registered', async () => {
      await manager.enable();
      const noiseCancellation = new NoiseCancellationStub();
      vi.spyOn(noiseCancellation, 'toFilter').mockReturnValue(() => ({
        output: mockAudioStream(),
      }));

      vi.mocked(getAudioStream).mockClear();
      await manager.enableNoiseCancellation(noiseCancellation);
      expect(getAudioStream).toHaveBeenLastCalledWith(
        expect.objectContaining({ noiseSuppression: false }),
        expect.any(Tracer),
        undefined,
      );

      vi.mocked(getAudioStream).mockClear();
      await manager.disableNoiseCancellation();
      expect(getAudioStream).toHaveBeenCalled();
      expect(vi.mocked(getAudioStream).mock.lastCall?.[0]).not.toHaveProperty(
        'noiseSuppression',
      );
    });

    it('should track the noise cancellation status', async () => {
      const noiseCancellation = new NoiseCancellationStub();
      await manager.enableNoiseCancellation(noiseCancellation);
      expect(manager.state.noiseCancellationStatus).toBe('disabled');

      await noiseCancellation.enable();
      expect(manager.state.noiseCancellationStatus).toBe('enabled');

      noiseCancellation.emit('change', false);
      noiseCancellation.emit('overload', {
        willRestore: true,
        overflowCount: 1,
        restoreInMs: 15000,
      });
      expect(manager.state.noiseCancellationStatus).toBe('suspended');

      noiseCancellation.emit('change', true);
      expect(manager.state.noiseCancellationStatus).toBe('enabled');

      noiseCancellation.emit('change', false);
      noiseCancellation.emit('overload', {
        willRestore: false,
        overflowCount: 3,
      });
      expect(manager.state.noiseCancellationStatus).toBe('overloaded');

      await noiseCancellation.enable();
      expect(manager.state.noiseCancellationStatus).toBe('enabled');

      await manager.disableNoiseCancellation();
      expect(manager.state.noiseCancellationStatus).toBe('disabled');

      noiseCancellation.emit('overload', {
        willRestore: true,
        overflowCount: 1,
      });
      expect(manager.state.noiseCancellationStatus).toBe('disabled');
    });

    it('should throw when own capabilities are missing', async () => {
      call.state.setOwnCapabilities([]);

      await expect(() =>
        manager.enableNoiseCancellation(new NoiseCancellationStub()),
      ).rejects.toThrow();
    });

    it('should throw when noise cancellation is disabled in call settings', async () => {
      call.state.setOwnCapabilities([OwnCapability.ENABLE_NOISE_CANCELLATION]);
      call.state.updateFromCallResponse(
        fromPartial({
          egress: {},
          settings: {
            audio: {
              noise_cancellation: {
                mode: 'disabled',
              },
            },
          },
        }),
      );
      await expect(() =>
        manager.enableNoiseCancellation(new NoiseCancellationStub()),
      ).rejects.toThrow();
    });

    it('should throw when the engine does not match the call settings', async () => {
      call.state.updateFromCallResponse(
        fromPartial({
          egress: {},
          settings: {
            audio: { noise_cancellation: { mode: 'available' } },
            extra_opts: { noise_cancellation: { engine: 'stream' } },
          },
        }),
      );
      const noiseCancellation = new NoiseCancellationStub();
      noiseCancellation.engine = 'krisp';
      const registerFilter = vi.spyOn(manager, 'registerFilter');
      await expect(() =>
        manager.enableNoiseCancellation(noiseCancellation),
      ).rejects.toThrow();
      expect(registerFilter).not.toBeCalled();
    });

    it('should register filter when the call settings name an unknown engine', async () => {
      call.state.updateFromCallResponse(
        fromPartial({
          egress: {},
          settings: {
            audio: { noise_cancellation: { mode: 'available' } },
            extra_opts: { noise_cancellation: { engine: 'Stream-v2' } },
          },
        }),
      );
      const noiseCancellation = new NoiseCancellationStub();
      noiseCancellation.engine = 'krisp';
      const registerFilter = vi.spyOn(manager, 'registerFilter');
      await manager.enableNoiseCancellation(noiseCancellation);
      expect(registerFilter).toBeCalled();
    });

    it('should register filter when the engine matches the call settings', async () => {
      call.state.updateFromCallResponse(
        fromPartial({
          egress: {},
          settings: {
            audio: { noise_cancellation: { mode: 'available' } },
            extra_opts: { noise_cancellation: { engine: 'krisp' } },
          },
        }),
      );
      const noiseCancellation = new NoiseCancellationStub();
      noiseCancellation.engine = 'krisp';
      const registerFilter = vi.spyOn(manager, 'registerFilter');
      await manager.enableNoiseCancellation(noiseCancellation);
      expect(registerFilter).toBeCalled();
    });

    it('should automatically enable noise noise suppression after joining a call', async () => {
      call.state.setCallingState(CallingState.IDLE); // reset state
      call.state.updateFromCallResponse(
        fromPartial({
          egress: {},
          settings: {
            audio: {
              noise_cancellation: {
                mode: 'auto-on',
              },
            },
          },
        }),
      );

      const noiseCancellation = new NoiseCancellationStub();
      const noiseCancellationEnable = vi.spyOn(noiseCancellation, 'enable');
      await manager.enableNoiseCancellation(noiseCancellation);

      expect(noiseCancellationEnable).not.toBeCalled();

      call.state.setCallingState(CallingState.JOINED);

      // it is quite hard to test the "detached" callingState$ subscription
      // with the current tools and architecture.
      // that is why we go with the good old sleep
      await sleep(25);

      expect(noiseCancellationEnable).toBeCalled();
      expect(call.notifyNoiseCancellationStarting).toBeCalled();
    });

    it('should not automatically enable noise suppression when it cannot auto-enable', async () => {
      call.state.setCallingState(CallingState.IDLE); // reset state
      call.state.updateFromCallResponse(
        fromPartial({
          egress: {},
          settings: {
            audio: {
              noise_cancellation: {
                mode: 'auto-on',
              },
            },
          },
        }),
      );

      const noiseCancellation = new NoiseCancellationStub();
      const canAutoEnable = vi
        .spyOn(noiseCancellation, 'canAutoEnable')
        .mockResolvedValue(false);
      const noiseCancellationEnable = vi.spyOn(noiseCancellation, 'enable');
      await manager.enableNoiseCancellation(noiseCancellation);

      call.state.setCallingState(CallingState.JOINED);
      await sleep(25);

      expect(canAutoEnable).toBeCalled();
      expect(noiseCancellationEnable).not.toBeCalled();
    });

    it('should automatically disable noise suppression after leaving the call', async () => {
      const noiseCancellation = new NoiseCancellationStub();
      const noiseSuppressionDisable = vi.spyOn(noiseCancellation, 'disable');
      await manager.enableNoiseCancellation(noiseCancellation);

      expect(noiseSuppressionDisable).not.toBeCalled();

      call.state.setCallingState(CallingState.LEFT);

      // it is quite hard to test the "detached" callingState$ subscription
      // with the current tools and architecture.
      // that is why we go with the good old sleep
      await sleep(25);

      expect(noiseSuppressionDisable).toBeCalled();
      expect(call.notifyNoiseCancellationStopped).toBeCalled();
    });
  });

  describe('Audio Settings', () => {
    beforeEach(() => {
      // @ts-expect-error - read only property
      call.permissionsContext = new PermissionsContext();
      call.permissionsContext.canPublish = vi.fn().mockReturnValue(true);
    });

    it('should apply defaults when mic_default_on is true and enabled is pristine', async () => {
      const enable = vi.spyOn(manager, 'enable');
      // @ts-expect-error - partial data
      await manager.apply({ mic_default_on: true }, true);
      expect(enable).toHaveBeenCalled();
    });

    it('should turn the mic on when set on dashboard', async () => {
      const enable = vi.spyOn(manager, 'enable');
      // @ts-expect-error - partial data
      await manager.apply({ mic_default_on: true }, true);
      expect(enable).toHaveBeenCalled();
    });

    it('should not turn the mic on when set on dashboard', async () => {
      const enable = vi.spyOn(manager, 'enable');
      // @ts-expect-error - partial data
      await manager.apply({ mic_default_on: false }, true);
      expect(enable).not.toHaveBeenCalled();
    });

    it('should not turn on the mic when permission is missing', async () => {
      call.permissionsContext.canPublish = vi.fn().mockReturnValue(false);
      const enable = vi.spyOn(manager, 'enable');
      // @ts-expect-error - partial data
      await manager.apply({ mic_default_on: true }, true);
      expect(enable).not.toHaveBeenCalled();
    });

    it('should publish the audio stream when mic is turned on before settings are applied', async () => {
      await manager.enable();
      // @ts-expect-error - private api
      vi.spyOn(manager, 'publishStream');
      // @ts-expect-error - partial data
      await manager.apply({ mic_default_on: true }, true);
      expect(manager['publishStream']).toHaveBeenCalled();
    });

    it('should skip defaults when preferences are applied', async () => {
      const devicePersistence = { enabled: true, storageKey: '' };
      const persistedManager = new MicrophoneManager(
        call,
        devicePersistence,
        'disable-tracks',
      );
      const applySpy = vi
        .spyOn(persistedManager as never, 'applyPersistedPreferences')
        .mockResolvedValue(true);
      const enableSpy = vi.spyOn(persistedManager, 'enable');

      // @ts-expect-error - partial data
      await persistedManager.apply({ mic_default_on: true }, true);

      expect(applySpy).toHaveBeenCalledWith(true, false);
      expect(enableSpy).not.toHaveBeenCalled();
    });

    it('should apply persisted device preferences without enabling when forced disabled', async () => {
      vi.spyOn(mockBrowserPermission, 'asStateObservable').mockReturnValue(
        of('granted'),
      );
      const devicePersistence = { enabled: true, storageKey: '' };
      const persistedManager = new MicrophoneManager(
        call,
        devicePersistence,
        'disable-tracks',
      );
      const applySpy = vi
        .spyOn(persistedManager as never, 'applyPersistedPreferences')
        .mockResolvedValue(true);
      const enableSpy = vi.spyOn(persistedManager, 'enable');

      // @ts-expect-error - partial data
      await persistedManager.apply({ mic_default_on: true }, false, true);

      expect(applySpy).toHaveBeenCalledWith(true, true);
      expect(enableSpy).not.toHaveBeenCalled();
    });

    it('should skip persisted preferences when permission is not granted', async () => {
      vi.spyOn(mockBrowserPermission, 'asStateObservable').mockReturnValue(
        of('prompt'),
      );
      const devicePersistence = { enabled: true, storageKey: '' };
      const persistedManager = new MicrophoneManager(
        call,
        devicePersistence,
        'disable-tracks',
      );
      const applySpy = vi.spyOn(
        persistedManager as never,
        'applyPersistedPreferences',
      );
      const enableSpy = vi.spyOn(persistedManager, 'enable');

      // @ts-expect-error - partial data
      await persistedManager.apply({ mic_default_on: true }, true);

      expect(applySpy).not.toHaveBeenCalled();
      expect(enableSpy).toHaveBeenCalled();
    });

    it('should not apply defaults when mic is not pristine', async () => {
      manager.state.setStatus('enabled');
      const applySpy = vi.spyOn(manager as never, 'applyPersistedPreferences');
      const enableSpy = vi.spyOn(manager, 'enable');

      // @ts-expect-error - partial data
      await manager.apply({ mic_default_on: true }, true);

      expect(applySpy).not.toHaveBeenCalled();
      expect(enableSpy).not.toHaveBeenCalled();
    });
  });

  describe('Hi-Fi Audio', () => {
    describe('React Native', () => {
      const music = AudioBitrateProfile.MUSIC_HIGH_QUALITY;
      const voice = AudioBitrateProfile.VOICE_STANDARD_UNSPECIFIED;
      const setMicrophoneMusicMode = vi.fn().mockResolvedValue(undefined);

      beforeEach(() => {
        vi.stubGlobal('navigator', { product: 'ReactNative' });
        setMicrophoneMusicMode.mockClear();
        call.state.updateFromCallResponse(
          fromPartial({
            egress: {},
            settings: { audio: { hifi_audio_enabled: true } },
          }),
        );
        // the hook the React Native SDK installs on Android
        vi.stubGlobal('streamRNVideoSDK', {
          callManager: { setMicrophoneMusicMode },
        });
        // what the React Native SDK reports on Android
        setOSInfo({ name: 'android', version: '', architecture: '' });
      });
      afterEach(() => {
        vi.unstubAllGlobals();
        setOSInfo(undefined as unknown as OS);
      });

      it('switches the native capture before capturing the music track mid-call', async () => {
        await manager.enable();
        vi.mocked(getAudioStream).mockClear();
        const publish = vi.spyOn(call, 'publish');

        await manager.setAudioBitrateProfile(music);

        expect(setMicrophoneMusicMode).toHaveBeenLastCalledWith(true);
        expect(
          setMicrophoneMusicMode.mock.invocationCallOrder.at(-1),
        ).toBeLessThan(vi.mocked(getAudioStream).mock.invocationCallOrder[0]);
        expect(vi.mocked(getAudioStream).mock.lastCall?.[0]).toMatchObject({
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          highpassFilter: false,
        });
        expect(publish).toHaveBeenLastCalledWith(
          manager.state.mediaStream,
          TrackType.AUDIO,
          { audioBitrateProfile: music },
        );
      });

      it('turns the low-cut filter back to the default when leaving music', async () => {
        await manager.enable();
        await manager.setAudioBitrateProfile(music);
        vi.mocked(getAudioStream).mockClear();

        await manager.setAudioBitrateProfile(voice);

        expect(vi.mocked(getAudioStream).mock.lastCall?.[0]).not.toHaveProperty(
          'highpassFilter',
        );
      });

      describe('iOS', () => {
        beforeEach(() => {
          // what the React Native SDK reports on iOS (setClientDetails.ts)
          setOSInfo({ name: 'iOS', version: '', architecture: '' });
          // setMicrophoneMusicMode is Android only
          vi.stubGlobal('streamRNVideoSDK', { callManager: {} });
        });

        it('rejects mid-call', async () => {
          await expect(manager.setAudioBitrateProfile(music)).rejects.toThrow(
            'must be called before joining',
          );
          expect(manager.state.audioBitrateProfile).toBe(voice);
        });

        it('only saves the profile before join', async () => {
          Object.assign(call, { hasMediaEngine: false });

          await manager.setAudioBitrateProfile(music);

          expect(manager.state.audioBitrateProfile).toBe(music);
          expect(call.ensureMediaFactory).not.toHaveBeenCalled();
          expect(getAudioStream).not.toHaveBeenCalled();
        });
      });

      it('rejects mid-call when Telecom owns the call audio', async () => {
        vi.stubGlobal('streamRNVideoSDK', {
          callManager: {
            setMicrophoneMusicMode,
            canSwitchMicrophoneMusicMode: () => false,
          },
        });

        await expect(manager.setAudioBitrateProfile(music)).rejects.toThrow(
          'handled by Telecom',
        );
        expect(setMicrophoneMusicMode).not.toHaveBeenCalled();
      });

      it('rejects before join when Telecom owns the call audio', async () => {
        Object.assign(call, { hasMediaEngine: false });
        vi.stubGlobal('streamRNVideoSDK', {
          callManager: {
            setMicrophoneMusicMode,
            canSwitchMicrophoneMusicMode: () => false,
          },
        });

        await expect(manager.setAudioBitrateProfile(music)).rejects.toThrow(
          'handled by Telecom',
        );
        expect(manager.state.audioBitrateProfile).toBe(voice);
      });

      it('only saves the profile before join, without making the media engine', async () => {
        Object.assign(call, { hasMediaEngine: false });

        await manager.setAudioBitrateProfile(music);

        expect(manager.state.audioBitrateProfile).toBe(music);
        // join opens the mic with these, so they must be set now
        expect(manager.state.defaultConstraints).toMatchObject({
          echoCancellation: false,
          noiseSuppression: false,
          autoGainControl: false,
          highpassFilter: false,
        });
        expect(call.ensureMediaFactory).not.toHaveBeenCalled();
        expect(getAudioStream).not.toHaveBeenCalled();
        expect(setMicrophoneMusicMode).not.toHaveBeenCalled();
      });

      it('does not capture a mic left enabled after leave (stopOnLeave off)', async () => {
        await manager.enable();
        // leave removed the engine, but the mic status stayed 'enabled'
        Object.assign(call, { hasMediaEngine: false });
        vi.mocked(call.ensureMediaFactory).mockClear();
        vi.mocked(getAudioStream).mockClear();
        setMicrophoneMusicMode.mockClear();

        await manager.setAudioBitrateProfile(music);

        expect(manager.state.status).toBe('enabled');
        expect(manager.state.audioBitrateProfile).toBe(music);
        expect(call.ensureMediaFactory).not.toHaveBeenCalled();
        expect(getAudioStream).not.toHaveBeenCalled();
        expect(setMicrophoneMusicMode).not.toHaveBeenCalled();
      });

      it('applies a profile chosen while muted on the next capture', async () => {
        await manager.setAudioBitrateProfile(music);
        expect(setMicrophoneMusicMode).not.toHaveBeenCalled();

        await manager.enable();

        expect(setMicrophoneMusicMode).toHaveBeenCalledWith(true);
      });

      it('puts the previous profile back when the music capture fails', async () => {
        await manager.enable();
        vi.mocked(getAudioStream).mockRejectedValueOnce(new Error('mic busy'));

        await expect(manager.setAudioBitrateProfile(music)).rejects.toThrow(
          'mic busy',
        );

        expect(manager.state.status).toBe('disabled');
        expect(manager.state.audioBitrateProfile).toBe(voice);

        // turning the mic on again captures with the previous profile
        setMicrophoneMusicMode.mockClear();
        await manager.enable();
        expect(setMicrophoneMusicMode.mock.calls).toEqual([[false]]);
        expect(manager.state.status).toBe('enabled');
      });

      it('ends muted when muted while the native switch is pending', async () => {
        await manager.enable();
        let finishSwitch: (() => void) | undefined;
        setMicrophoneMusicMode.mockImplementationOnce(
          () => new Promise<void>((resolve) => (finishSwitch = resolve)),
        );
        const publish = vi.spyOn(call, 'publish');
        const stopPublish = vi.spyOn(call, 'stopPublish');
        publish.mockClear();
        stopPublish.mockClear();

        const switching = manager.setAudioBitrateProfile(music);
        await vi.waitFor(() => expect(finishSwitch).toBeDefined());
        const muting = manager.disable();
        finishSwitch!();
        await Promise.all([switching, muting]);

        expect(manager.state.status).toBe('disabled');
        // the switch had passed its last abort check: it still publishes the
        // music track, and the mute unpublishes it right after
        expect(publish).toHaveBeenCalledOnce();
        expect(stopPublish.mock.invocationCallOrder.at(-1)).toBeGreaterThan(
          publish.mock.invocationCallOrder[0],
        );
      });
    });

    it('keeps the new profile on web when its capture fails', async () => {
      call.state.updateFromCallResponse(
        fromPartial({
          egress: {},
          settings: { audio: { hifi_audio_enabled: true } },
        }),
      );
      await manager.enable();
      vi.mocked(getAudioStream).mockRejectedValueOnce(new Error('mic busy'));

      await expect(
        manager.setAudioBitrateProfile(AudioBitrateProfile.MUSIC_HIGH_QUALITY),
      ).rejects.toThrow('mic busy');

      expect(manager.state.status).toBe('disabled');
      expect(manager.state.audioBitrateProfile).toBe(
        AudioBitrateProfile.MUSIC_HIGH_QUALITY,
      );
    });

    it('enables hi-fi audio', async () => {
      call.state.updateFromCallResponse(
        fromPartial({
          egress: {},
          settings: { audio: { hifi_audio_enabled: true } },
        }),
      );

      await manager.enable();

      // @ts-expect-error - private api
      const apply = vi.spyOn(manager, 'applySettingsToStream');
      const publish = vi.spyOn(call, 'publish');
      const profile = AudioBitrateProfile.MUSIC_HIGH_QUALITY;
      await manager.setAudioBitrateProfile(profile);

      expect(apply).toHaveBeenCalledOnce();
      expect(publish).toHaveBeenCalledWith(
        manager.state.mediaStream,
        TrackType.AUDIO,
        { audioBitrateProfile: profile },
      );
    });

    it('keeps the call settings constraints for voice profiles', async () => {
      call.state.updateFromCallResponse(
        fromPartial({
          egress: {},
          settings: {
            audio: { hifi_audio_enabled: true },
            extra_opts: {
              audio: { media_constraints: { auto_gain_control: false } },
            },
          },
        }),
      );

      await manager.setAudioBitrateProfile(
        AudioBitrateProfile.MUSIC_HIGH_QUALITY,
      );
      await manager.setAudioBitrateProfile(AudioBitrateProfile.VOICE_STANDARD);
      vi.mocked(getAudioStream).mockClear();
      await manager.enable();

      expect(vi.mocked(getAudioStream).mock.calls[0][0]).toMatchObject({
        autoGainControl: false,
        channelCount: { ideal: 1 },
      });
      expect(vi.mocked(getAudioStream).mock.calls[0][0]).not.toHaveProperty(
        'echoCancellation',
      );
    });

    it('turns the audio processing off for the music profile', async () => {
      call.state.updateFromCallResponse(
        fromPartial({
          egress: {},
          settings: {
            audio: { hifi_audio_enabled: true },
            extra_opts: {
              audio: { media_constraints: { auto_gain_control: true } },
            },
          },
        }),
      );

      await manager.setAudioBitrateProfile(
        AudioBitrateProfile.MUSIC_HIGH_QUALITY,
      );
      vi.mocked(getAudioStream).mockClear();
      await manager.enable();

      expect(vi.mocked(getAudioStream).mock.calls[0][0]).toMatchObject({
        autoGainControl: false,
        echoCancellation: false,
        noiseSuppression: false,
        channelCount: { ideal: 2 },
      });
    });

    it('throws an error when enabling hi-fi audio if not allowed', async () => {
      call.state.updateFromCallResponse(
        fromPartial({
          egress: {},
          settings: { audio: { hifi_audio_enabled: false } },
        }),
      );

      await manager.enable();
      await expect(() =>
        manager.setAudioBitrateProfile(AudioBitrateProfile.VOICE_HIGH_QUALITY),
      ).rejects.toThrowError();
    });
  });

  describe('performTest', () => {
    it('should return true when microphone captures audio', async () => {
      const mock = vi.mocked(createNoAudioDetector);

      mock.mockImplementationOnce((_stream, options) => {
        // Simulate audio detected immediately
        setImmediate(() => options.onCaptureStatusChange(true));
        return async () => {};
      });

      const capturesAudio = await manager.performTest('test-device-id');
      expect(capturesAudio).toBe(true);
    });

    it('should return false when microphone does not capture audio', async () => {
      const mock = vi.mocked(createNoAudioDetector);

      mock.mockImplementationOnce((_stream, options) => {
        // Simulate no audio detected after test duration
        setImmediate(() => options.onCaptureStatusChange(false));
        return async () => {};
      });

      const capturesAudio = await manager.performTest('test-device-id');
      expect(capturesAudio).toBe(false);
    });

    it('should use custom testDurationMs when provided', async () => {
      const mock = vi.mocked(createNoAudioDetector);
      let capturedOptions: NoAudioDetectorOptions;

      mock.mockImplementationOnce((_stream, options) => {
        capturedOptions = options;
        setTimeout(() => options.onCaptureStatusChange(true), 50);
        return async () => {};
      });

      const customDuration = 5000;
      await manager.performTest('test-device-id', {
        testDurationMs: customDuration,
      });

      expect(capturedOptions.noAudioThresholdMs).toBe(customDuration);
      expect(capturedOptions.emitIntervalMs).toBe(customDuration);
    });

    it('should call getStream with exact deviceId', async () => {
      const mock = vi.mocked(createNoAudioDetector);
      mock.mockImplementationOnce((_stream, options) => {
        setTimeout(() => options.onCaptureStatusChange(true), 50);
        return async () => {};
      });

      const deviceId = 'specific-device-id';
      await manager.performTest(deviceId);

      expect(getAudioStream).toHaveBeenCalledWith(
        { deviceId: { exact: deviceId } },
        expect.any(Tracer),
        undefined,
      );
    });

    it('should cleanup detector and dispose stream after test completes', async () => {
      const mock = vi.mocked(createNoAudioDetector);
      const cleanupFn = vi.fn(async () => {});
      let onCaptureStatusChange: ((capturesAudio: boolean) => void) | undefined;

      mock.mockImplementationOnce((_stream, options) => {
        onCaptureStatusChange = options.onCaptureStatusChange;
        setTimeout(() => onCaptureStatusChange?.(true), 50);
        return cleanupFn;
      });

      await manager.performTest('test-device-id');

      // Wait for cleanup to be called
      await vi.waitFor(() => {
        expect(cleanupFn).toHaveBeenCalled();
      });
    });
    it('should return false once the test time is up twice over when the detector stays silent', async () => {
      vi.useFakeTimers();
      try {
        const mock = vi.mocked(createNoAudioDetector);
        const cleanupFn = vi.fn(async () => {});
        mock.mockImplementationOnce(() => cleanupFn);

        const result = manager.performTest('test-device-id', {
          testDurationMs: 1000,
        });
        await vi.advanceTimersByTimeAsync(1999);
        expect(cleanupFn).not.toHaveBeenCalled();
        await vi.advanceTimersByTimeAsync(1);

        await expect(result).resolves.toBe(false);
        expect(cleanupFn).toHaveBeenCalledTimes(1);
      } finally {
        vi.useRealTimers();
      }
    });
  });

  describe('no-audio detector configuration', () => {
    it('applies silence threshold and emit interval in runtime monitoring', async () => {
      const noAudioDetector = vi.mocked(createNoAudioDetector);

      manager.setSilenceThreshold(3000);
      manager['call'].state.setCallingState(CallingState.JOINED);
      await manager.enable();

      await vi.waitFor(() => {
        expect(noAudioDetector).toHaveBeenCalled();
      });

      const options = noAudioDetector.mock.calls.at(-1)?.[1];
      expect(options).toMatchObject({
        noAudioThresholdMs: 3000,
        emitIntervalMs: 3000,
      });
    });
  });

  describe('Device Persistence Stress', () => {
    it('persists the final microphone and muted state after rapid toggles, switches, and unplug', async () => {
      const storageKey = '@test/device-preferences-microphone-stress';
      const localStorageMock = createLocalStorageMock();
      const originalWindow = globalThis.window;
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: { localStorage: localStorageMock },
      });

      const getAudioStreamMock = vi.mocked(getAudioStream);
      getAudioStreamMock.mockImplementation((constraints) => {
        const requestedDeviceId = (constraints?.deviceId as { exact?: string })
          ?.exact;
        const selectedDevice =
          mockAudioDevices.find((d) => d.deviceId === requestedDeviceId) ??
          mockAudioDevices[0];
        return Promise.resolve(
          createAudioStreamForDevice(
            selectedDevice.deviceId,
            selectedDevice.label,
          ),
        );
      });

      const stressManager = new MicrophoneManager(
        call,
        { enabled: true, storageKey },
        'disable-tracks',
      );

      try {
        const finalDevice = mockAudioDevices[2];
        emitDeviceIds(mockAudioDevices);

        await Promise.allSettled([
          stressManager.enable(),
          stressManager.select(mockAudioDevices[1].deviceId),
          stressManager.toggle(),
          stressManager.select(finalDevice.deviceId),
          stressManager.toggle(),
          stressManager.enable(),
        ]);
        await stressManager.statusChangeSettled();
        await stressManager.select(finalDevice.deviceId);
        await stressManager.enable();
        await stressManager.statusChangeSettled();

        expect(stressManager.state.selectedDevice).toBe(finalDevice.deviceId);
        expect(stressManager.state.status).toBe('enabled');

        const persistedBeforeUnplug = toPreferenceList(
          readPreferences(storageKey).microphone,
        );
        expect(persistedBeforeUnplug[0]).toEqual({
          selectedDeviceId: finalDevice.deviceId,
          selectedDeviceLabel: finalDevice.label,
          muted: false,
        });

        emitDeviceIds(
          mockAudioDevices.filter((d) => d.deviceId !== finalDevice.deviceId),
        );

        await vi.waitFor(() => {
          expect(stressManager.state.selectedDevice).toBe(undefined);
          expect(stressManager.state.status).toBe('disabled');
        });

        const persistedAfterUnplug = toPreferenceList(
          readPreferences(storageKey).microphone,
        );
        expect(persistedAfterUnplug[0]).toEqual({
          selectedDeviceId: defaultDeviceId,
          selectedDeviceLabel: '',
          muted: true,
        });
        expect(persistedAfterUnplug).toContainEqual({
          selectedDeviceId: finalDevice.deviceId,
          selectedDeviceLabel: finalDevice.label,
          muted: true,
        });
      } finally {
        stressManager.dispose();
        Object.defineProperty(globalThis, 'window', {
          configurable: true,
          value: originalWindow,
        });
      }
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    vi.clearAllMocks();
    vi.resetModules();
  });
});
