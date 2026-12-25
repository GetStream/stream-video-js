import { VideoApi } from '../../gen/coordinator/video/VideoApi';
import { ApiClient } from '../../coordinator/connection/api-client';
/* @vitest-environment happy-dom */
import { Call } from '../../Call';
import { StreamClient } from '../../coordinator/connection/client';
import { ClientEventReporter } from '../../reporting';
import { CallingState, ClientState } from '../../store';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { LocalStorageMock, MockTrack } from './mocks';
import {
  createLocalStorageMock,
  emitDeviceIds,
  mockAudioStream,
  mockBrowserPermission,
  mockCall,
  mockDeviceIds$,
  mockVideoDevices,
  mockVideoStream,
} from './mocks';
import { DeviceManager } from '../DeviceManager';
import {
  DeviceManagerState,
  type InputDeviceStatus,
} from '../DeviceManagerState';
import { firstValueFrom, of } from 'rxjs';
import { TrackType } from '../../gen/video/sfu/models/models';
import { PermissionsContext } from '../../permissions';
import { defaultDeviceId, readPreferences } from '../devicePersistence';
import { promiseWithResolvers } from '../../helpers/promise';
import { setCurrentValue } from '../../store/rxUtils';
import { sharedAudioContext } from '../../helpers/SharedAudioContext';

vi.mock('../../reporting/ClientEventReporter', () => ({
  ClientEventReporter: vi.fn(function () {
    return {};
  }),
}));

vi.mock('../../Call.ts', () => {
  console.log('MOCKING Call');
  return {
    Call: vi.fn(function () {
      return mockCall();
    }),
  };
});

vi.mock('../devices.ts', () => {
  console.log('MOCKING devices API');
  return {
    getAudioBrowserPermission: () => mockBrowserPermission,
    getVideoBrowserPermission: () => mockBrowserPermission,
    deviceIds$: mockDeviceIds$(),
    resolveDeviceId: (deviceId) => deviceId,
  };
});

class TestInputMediaDeviceManagerState extends DeviceManagerState {
  public getDeviceIdFromStream = vi.fn(
    (stream) => stream.getVideoTracks()[0].getSettings().deviceId,
  );
}

class TestInputMediaDeviceManager extends DeviceManager<TestInputMediaDeviceManagerState> {
  public getDevices = vi.fn(() => of(mockVideoDevices));
  public getStream = vi.fn(() => Promise.resolve(mockVideoStream()));
  public publishStream = vi.fn();
  public stopPublishStream = vi.fn();
  public getTracks = () => this.state.mediaStream?.getTracks() ?? [];

  constructor(
    call: Call,
    devicePersistence = { enabled: false, storageKey: '' },
    trackType: TrackType = TrackType.VIDEO,
  ) {
    super(
      call,
      new TestInputMediaDeviceManagerState(
        'stop-tracks',
        mockBrowserPermission,
      ),
      trackType,
      devicePersistence,
    );
  }
}

describe('Device Manager', () => {
  let manager: TestInputMediaDeviceManager;
  let localStorageMock: LocalStorageMock;
  let storageKey: string;

  beforeEach(() => {
    storageKey = '@test/device-preferences';
    localStorageMock = createLocalStorageMock();
    vi.spyOn(mockBrowserPermission, 'asStateObservable').mockReturnValue(
      of('granted'),
    );
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: localStorageMock,
    });
    const streamClient = new StreamClient('abc123');
    manager = new TestInputMediaDeviceManager(
      new Call({
        id: '',
        type: '',
        streamClient,
        videoApi: new VideoApi(new ApiClient(streamClient)),
        clientEventReporter: new ClientEventReporter({ streamClient }),
        clientState: new ClientState(),
      }),
      { enabled: false, storageKey },
    );
  });

  it('list devices', () => {
    const spy = vi.fn();
    manager.listDevices().subscribe(spy);

    expect(spy).toHaveBeenCalledWith(mockVideoDevices);
  });

  it('enable device - before joined to call', async () => {
    vi.spyOn(manager, 'getStream');

    await manager.enable();

    expect(manager.getStream).toHaveBeenCalledWith({
      deviceId: undefined,
    });

    expect(manager.state.mediaStream).toBeDefined();
    expect(manager.state.status).toBe('enabled');
  });

  it('enable device - after joined to call', async () => {
    manager['call'].state.setCallingState(CallingState.JOINED);

    await manager.enable();

    expect(manager.publishStream).toHaveBeenCalledWith(
      manager.state.mediaStream,
    );
  });

  it('enable device should set device id', async () => {
    expect(manager.state.selectedDevice).toBeUndefined();

    await manager.enable();

    expect(manager.state.selectedDevice).toBeDefined();
  });

  it('disable device - before joined to call', async () => {
    await manager.disable();

    expect(manager.state.mediaStream).toBeUndefined();
    expect(manager.state.status).toBe('disabled');
  });

  it('disable device - after joined to call', async () => {
    manager['call'].state.setCallingState(CallingState.JOINED);
    await manager.enable();

    await manager.disable();

    expect(manager.stopPublishStream).toHaveBeenCalled();
  });

  it('disable device with forceStop', async () => {
    manager['call'].state.setCallingState(CallingState.JOINED);
    await manager.enable();

    expect(manager.state.mediaStream).toBeDefined();

    await manager.disable(true);

    expect(manager.stopPublishStream).toHaveBeenCalled();
    expect(manager.state.mediaStream).toBeUndefined();
    expect(manager.state.status).toBe('disabled');
  });

  it('disable device - while reconnecting stops publishing', async () => {
    const call = manager['call'];
    call.state.setCallingState(CallingState.JOINED);
    await manager.enable();
    call.state.setCallingState(CallingState.RECONNECTING);

    await manager.disable(true);

    expect(manager.stopPublishStream).toHaveBeenCalled();
    expect(manager.state.mediaStream).toBeUndefined();
    expect(manager.state.status).toBe('disabled');
  });

  it('enable device - releases the captured stream when publishing fails', async () => {
    manager['call'].state.setCallingState(CallingState.JOINED);
    const stream = mockVideoStream();
    manager.getStream.mockResolvedValueOnce(stream);
    const filterStream = mockVideoStream();
    const stopFilter = vi.fn();
    await manager.registerFilter(() => ({
      output: Promise.resolve(filterStream),
      stop: stopFilter,
    })).registered;
    const error = new Error('Publisher is not initialized');
    manager.publishStream.mockRejectedValueOnce(error);

    await expect(manager.enable()).rejects.toBe(error);

    expect(stream.getTracks()[0].readyState).toBe('ended');
    expect(filterStream.getTracks()[0].readyState).toBe('ended');
    expect(stopFilter).toHaveBeenCalled();
    expect(manager.state.mediaStream).toBeUndefined();
    expect(manager.state.status).not.toBe('enabled');
  });

  it('enable device - reports the publish failure when releasing fails', async () => {
    manager['call'].state.setCallingState(CallingState.JOINED);
    const stopFilter = vi.fn();
    await manager.registerFilter(() => ({
      output: Promise.resolve(mockVideoStream()),
      stop: stopFilter,
    })).registered;
    // @ts-expect-error private method
    vi.spyOn(manager, 'stopActiveVirtualSession').mockRejectedValue(
      new Error('virtual device failed to stop'),
    );
    const error = new Error('Publisher is not initialized');
    manager.publishStream.mockRejectedValueOnce(error);

    await expect(manager.enable()).rejects.toBe(error);

    expect(stopFilter).toHaveBeenCalled();
  });

  it('enable device - keeps a reused stream paused when publishing fails', async () => {
    const pausing = new TestInputMediaDeviceManager(manager['call']);
    Object.assign(pausing.state, { disableMode: 'disable-tracks' });
    await pausing.enable();
    await pausing.disable();
    const stream = pausing.state.mediaStream!;
    expect(stream.getTracks()[0].enabled).toBe(false);
    pausing['call'].state.setCallingState(CallingState.JOINED);
    const error = new Error('negotiation failed');
    pausing.publishStream.mockRejectedValueOnce(error);

    await expect(pausing.enable()).rejects.toBe(error);

    expect(pausing.state.mediaStream).toBe(stream);
    expect(stream.getTracks()[0].readyState).toBe('live');
    expect(stream.getTracks()[0].enabled).toBe(false);
    expect(pausing.state.status).toBe('disabled');
  });

  describe('syncPublishedStream', () => {
    let isPublishing: ReturnType<typeof vi.fn>;

    beforeEach(() => {
      isPublishing = vi.fn(() => false);
      // @ts-expect-error partial data
      manager['call'].publisher = { isPublishing };
    });

    it('publishes a stream enabled while reconnecting', async () => {
      const call = manager['call'];
      call.state.setCallingState(CallingState.RECONNECTING);
      await manager.enable();
      expect(manager.publishStream).not.toHaveBeenCalled();

      call.state.setCallingState(CallingState.JOINED);
      await manager.syncPublishedStream();
      await manager.syncPublishedStream();

      expect(manager.publishStream).toHaveBeenCalledTimes(1);
      expect(manager.publishStream).toHaveBeenCalledWith(
        manager.state.mediaStream,
      );
    });

    it('does not publish again a stream the app stopped publishing', async () => {
      await manager.enable();
      vi.mocked(manager.publishStream).mockClear();

      await manager.syncPublishedStream();

      expect(manager.publishStream).not.toHaveBeenCalled();
    });

    it('does not publish a stream disabled again before the sync', async () => {
      const call = manager['call'];
      call.state.setCallingState(CallingState.RECONNECTING);
      await manager.enable();
      await manager.disable();

      call.state.setCallingState(CallingState.JOINED);
      await manager.syncPublishedStream();

      expect(manager.publishStream).not.toHaveBeenCalled();
    });

    it('does not publish without the permission to', async () => {
      const call = manager['call'];
      call.state.setCallingState(CallingState.RECONNECTING);
      await manager.enable();
      vi.mocked(call.permissionsContext.canPublish).mockReturnValue(false);

      call.state.setCallingState(CallingState.JOINED);
      await manager.syncPublishedStream();

      expect(manager.publishStream).not.toHaveBeenCalled();
    });

    it('does nothing while the call is not joined', async () => {
      manager['call'].state.setCallingState(CallingState.RECONNECTING);
      await manager.enable();

      await manager.syncPublishedStream();

      expect(manager.publishStream).not.toHaveBeenCalled();
    });
  });

  it('clears a startup error when disabling an already disabled device', async () => {
    await manager.disable();
    const error = new Error('Camera failed to start');
    manager.getStream.mockRejectedValueOnce(error);

    await expect(manager.enable()).rejects.toThrow(error);
    expect(manager.state.status).toBe('disabled');
    expect(manager.state.error).toBe(error);

    await manager.disable();

    expect(manager.state.error).toBeUndefined();
  });

  it('clears a pending startup error when the queued disable completes', async () => {
    const { promise, reject } = promiseWithResolvers<MediaStream>();
    const error = new Error('Camera failed to start');
    manager.getStream.mockReturnValueOnce(promise);

    const enabling = expect(manager.enable()).rejects.toThrow(error);
    const disabling = manager.disable();
    reject(error);
    await Promise.all([enabling, disabling]);

    expect(manager.state.status).toBe('disabled');
    expect(manager.state.error).toBeUndefined();
  });

  it('toggle device', async () => {
    vi.spyOn(manager, 'disable');
    vi.spyOn(manager, 'enable');

    await manager.toggle();

    expect(manager.enable).toHaveBeenCalled();

    await manager.toggle();

    expect(manager.disable).toHaveBeenCalled();
  });

  it('select device when status is disabled', async () => {
    const deviceId = mockVideoDevices[0].deviceId;
    await manager.select(deviceId);

    expect(manager.state.selectedDevice).toBe(deviceId);
    expect(manager.getStream).not.toHaveBeenCalledWith();
    expect(manager.publishStream).not.toHaveBeenCalled();
  });

  it('select device when status is enabled', async () => {
    await manager.enable();
    const prevStream = manager.state.mediaStream;
    vi.spyOn(prevStream!.getVideoTracks()[0], 'stop');

    const deviceId = mockVideoDevices[1].deviceId;
    await manager.select(deviceId);

    expect(prevStream!.getVideoTracks()[0].stop).toHaveBeenCalledWith();
  });

  it('select device when status is enabled and in call', async () => {
    manager['call'].state.setCallingState(CallingState.JOINED);
    await manager.enable();

    const deviceId = mockVideoDevices[1].deviceId;
    await manager.select(deviceId);

    expect(manager.stopPublishStream).toHaveBeenCalled();
    expect(manager.getStream).toHaveBeenCalledWith({
      deviceId: { exact: deviceId },
    });
    expect(manager.publishStream).toHaveBeenCalled();
  });

  it(`changing media stream constraints shouldn't toggle optimistic status`, async () => {
    await manager.enable();
    const spy = vi.fn();
    manager.state.optimisticStatus$.subscribe(spy);

    expect(spy.mock.calls.length).toBe(1);

    const deviceId = mockVideoDevices[1].deviceId;
    await manager.select(deviceId);

    expect(spy.mock.calls.length).toBe(1);
  });

  it('should use a virtual device stream factory instead of requesting a real device stream', async () => {
    const virtualStream = mockVideoStream();
    const getUserMedia = vi.fn(() => ({ stream: virtualStream }));

    const { deviceId } = manager.registerVirtualDevice({
      label: 'Virtual camera',
      getUserMedia,
    });

    await manager.select(deviceId);
    await manager.enable();

    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(getUserMedia).toHaveBeenCalledWith({
      deviceId: { exact: deviceId },
    });
    expect(manager.getStream).not.toHaveBeenCalled();
    expect(manager.state.mediaStream).toBe(virtualStream);
    expect(manager.state.selectedDevice).toBe(deviceId);
  });

  it('should call virtual device stop when switching away from it', async () => {
    const stop = vi.fn();
    const virtualStream = mockVideoStream();

    const { deviceId } = manager.registerVirtualDevice({
      label: 'Virtual camera',
      getUserMedia: vi.fn(() => ({ stream: virtualStream, stop })),
    });

    await manager.select(deviceId);
    await manager.enable();
    await manager.select(mockVideoDevices[1].deviceId);

    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('should support an async getUserMedia returning a Promise', async () => {
    const virtualStream = mockVideoStream();
    const getUserMedia = vi.fn(() =>
      Promise.resolve({ stream: virtualStream }),
    );

    const { deviceId } = manager.registerVirtualDevice({
      label: 'Async virtual camera',
      getUserMedia,
    });

    await manager.select(deviceId);
    await manager.enable();

    expect(getUserMedia).toHaveBeenCalledOnce();
    expect(manager.state.mediaStream).toBe(virtualStream);
    expect(manager.state.selectedDevice).toBe(deviceId);
  });

  it('should roll back selection when getUserMedia rejects', async () => {
    const failure = new Error('factory boom');
    const getUserMedia = vi.fn(() => Promise.reject(failure));

    await manager.enable();
    const previousDevice = manager.state.selectedDevice;

    const { deviceId } = manager.registerVirtualDevice({
      label: 'Failing camera',
      getUserMedia,
    });

    await expect(manager.select(deviceId)).rejects.toThrow(failure);

    expect(manager.state.selectedDevice).toBe(previousDevice);
  });

  it('re-enables the previous device when a switch fails', async () => {
    await manager.enable();
    const previousDevice = manager.state.selectedDevice;
    const failure = new Error('NotReadableError');
    manager.getStream.mockRejectedValueOnce(failure);

    await expect(manager.select(mockVideoDevices[1].deviceId)).rejects.toThrow(
      failure,
    );

    expect(manager.state.selectedDevice).toBe(previousDevice);
    expect(manager.state.status).toBe('enabled');
    expect(manager.state.optimisticStatus).toBe('enabled');
    expect(manager.state.mediaStream).toBeDefined();
  });

  it('re-enables the previous device when the switch started while enabling', async () => {
    const enabling = manager.enable();
    manager.getStream.mockResolvedValueOnce(mockVideoStream());
    manager.getStream.mockRejectedValueOnce(new Error('NotReadableError'));
    const switching = manager.select(mockVideoDevices[1].deviceId);
    await Promise.allSettled([enabling, switching]);

    expect(manager.state.status).toBe('enabled');
  });

  it('stays disabled when the previous device also fails', async () => {
    await manager.enable();
    const failure = new Error('NotReadableError');
    manager.getStream.mockRejectedValue(failure);

    await expect(manager.select(mockVideoDevices[1].deviceId)).rejects.toThrow(
      failure,
    );

    expect(manager.state.status).toBe('disabled');
  });

  // Call tells a released mic from a restart by the pending status while the
  // stream is cleared (the iOS silent audio element is replaced on release)
  describe('pending status while the stream is cleared', () => {
    const recordClearedStreams = () => {
      const statuses: InputDeviceStatus[] = [];
      const subscription = manager.state.mediaStream$.subscribe((stream) => {
        if (!stream) statuses.push(manager.state.optimisticStatus);
      });
      return { statuses, stop: () => subscription.unsubscribe() };
    };

    it('is disabled on a disable', async () => {
      await manager.enable();
      const { statuses, stop } = recordClearedStreams();

      await manager.disable();

      expect(statuses).toEqual(['disabled']);
      stop();
    });

    it('stays enabled on a restart', async () => {
      await manager.enable();
      const { statuses, stop } = recordClearedStreams();

      await manager['applySettingsToStream']();

      expect(statuses).toEqual(['enabled']);
      expect(manager.state.mediaStream).toBeDefined();
      expect(manager.state.optimisticStatus).toBe('enabled');
      stop();
    });

    it('ends disabled when the restarted stream fails to start', async () => {
      await manager.enable();
      manager.getStream.mockRejectedValueOnce(new Error('NotReadableError'));

      await expect(manager['applySettingsToStream']()).rejects.toThrow();

      expect(manager.state.mediaStream).toBeUndefined();
      expect(manager.state.optimisticStatus).toBe('disabled');
    });
  });

  it('does not re-enable a device that was disabled before the switch', async () => {
    vi.spyOn(manager, 'enable');
    await manager.select(mockVideoDevices[1].deviceId);
    expect(manager.enable).not.toHaveBeenCalled();
  });

  it('does not re-enable when another status change is pending', async () => {
    await manager.enable();
    manager.getStream.mockRejectedValueOnce(new Error('NotReadableError'));
    const switching = manager.select(mockVideoDevices[1].deviceId);
    const disabling = manager.disable();
    await Promise.allSettled([switching, disabling]);
    expect(manager.state.status).toBe('disabled');
  });

  it('should stop the active session and clear selection on unregister', async () => {
    const stop = vi.fn();
    const virtualStream = mockVideoStream();

    const { deviceId, unregister } = manager.registerVirtualDevice({
      label: 'Virtual camera',
      getUserMedia: vi.fn(() => ({ stream: virtualStream, stop })),
    });

    await manager.select(deviceId);
    await manager.enable();

    await unregister();

    expect(stop).toHaveBeenCalledTimes(1);
    expect(manager.state.selectedDevice).not.toBe(deviceId);
  });

  it('should remove the entry on unregister without stopping when not selected', async () => {
    const stop = vi.fn();
    const getUserMedia = vi.fn(() => ({ stream: mockVideoStream(), stop }));

    const { unregister } = manager.registerVirtualDevice({
      label: 'Unused virtual camera',
      getUserMedia,
    });

    await unregister();

    expect(stop).not.toHaveBeenCalled();
    expect(getUserMedia).not.toHaveBeenCalled();
  });

  it('should expose virtual devices via listDevices() with the provided label', async () => {
    manager.registerVirtualDevice({
      label: 'My virtual camera',
      getUserMedia: vi.fn(() => ({ stream: mockVideoStream() })),
    });

    const devices = await firstValueFrom(manager.listDevices());

    expect(devices.length).toBe(mockVideoDevices.length + 1);
    const virtual = devices.find((d) => d.label === 'My virtual camera');
    expect(virtual).toBeDefined();
    expect(virtual?.kind).toBe('videoinput');
  });

  it('should resume previously enabled state', async () => {
    vi.spyOn(manager, 'enable');

    await manager.enable();

    expect(manager.enable).toHaveBeenCalledTimes(1);

    await manager.disable();
    await manager.resume();

    expect(manager.enable).toHaveBeenCalledTimes(2);
  });

  it(`shouldn't resume if previous state is disabled`, async () => {
    vi.spyOn(manager, 'enable');

    await manager.disable();

    expect(manager.enable).not.toHaveBeenCalled();

    await manager.resume();

    expect(manager.enable).not.toHaveBeenCalled();
  });

  it(`shouldn't resume if it were disabled while in pause`, async () => {
    vi.spyOn(manager, 'enable');

    await manager.enable();

    expect(manager.enable).toHaveBeenCalledOnce();

    // first call is pause
    await manager.disable();
    // second call is for example mute from call admin
    await manager.disable();

    await manager.resume();

    expect(manager.enable).toHaveBeenCalledOnce();
  });

  it(`should resume if enable was cancelled due to disable call`, async () => {
    vi.spyOn(manager, 'enable');

    manager.enable();

    expect(manager.enable).toHaveBeenCalledOnce();

    // enable was not awaited so cancelled by disabled
    await manager.disable();

    manager.resume();

    expect(manager.enable).toBeCalledTimes(2);

    // this disable is not awaited, but will cancel the enable anyway
    // so resume must work here too
    manager.disable();

    manager.resume();

    expect(manager.enable).toBeCalledTimes(3);
  });

  it('should provide default constraints to `getStream` method', () => {
    manager.setDefaultConstraints({
      echoCancellation: true,
      autoGainControl: false,
    });

    manager.enable();

    expect(manager.getStream).toHaveBeenCalledWith({
      deviceId: undefined,
      echoCancellation: true,
      autoGainControl: false,
    });
  });

  it('should set status to disabled if track ends', async () => {
    vi.useFakeTimers();

    await manager.enable();

    vi.spyOn(manager, 'enable');
    vi.spyOn(manager, 'listDevices').mockImplementationOnce(() =>
      of(mockVideoDevices.slice(1)),
    );
    await (
      (manager.state.mediaStream?.getTracks()[0] as MockTrack).eventHandlers[
        'ended'
      ] as Function
    )();
    await vi.runAllTimersAsync();

    expect(manager.state.status).toBe('disabled');
    expect(manager.enable).not.toHaveBeenCalled();

    vi.useRealTimers();
  });

  it('should restart track if the default device is replaced and status is enabled', async () => {
    vi.useFakeTimers();
    emitDeviceIds(mockVideoDevices);

    await manager.enable();
    const device = mockVideoDevices[0];
    await manager.select(device.deviceId);

    // @ts-expect-error - private method
    vi.spyOn(manager, 'applySettingsToStream');

    emitDeviceIds([
      { ...device, groupId: device.groupId + 'new' },
      ...mockVideoDevices.slice(1),
    ]);

    await vi.runAllTimersAsync();

    expect(manager['applySettingsToStream']).toHaveBeenCalledOnce();
    expect(manager.state.status).toBe('enabled');

    vi.useRealTimers();
  });

  it('should do nothing if default device is replaced and status is disabled', async () => {
    vi.useFakeTimers();
    emitDeviceIds(mockVideoDevices);

    const device = mockVideoDevices[0];
    await manager.select(device.deviceId);
    await manager.disable();

    emitDeviceIds([
      { ...device, groupId: device.groupId + 'new' },
      ...mockVideoDevices.slice(1),
    ]);

    await vi.runAllTimersAsync();

    expect(manager.state.status).toBe('disabled');
    expect(manager.state.optimisticStatus).toBe('disabled');
    expect(manager.state.selectedDevice).toBe(device.deviceId);

    vi.useRealTimers();
  });

  it('should disable stream and deselect device if selected device is disconnected', async () => {
    vi.useFakeTimers();
    emitDeviceIds(mockVideoDevices);

    await manager.enable();
    const device = mockVideoDevices[0];
    await manager.select(device.deviceId);

    emitDeviceIds(mockVideoDevices.slice(1));

    await vi.runAllTimersAsync();

    expect(manager.state.selectedDevice).toBe(undefined);
    expect(manager.state.status).toBe('disabled');
    expect(manager['call'].streamClient.dispatchEvent).toHaveBeenCalledWith({
      type: 'device.disconnected',
      call_cid: manager['call'].cid,
      status: 'enabled',
      deviceId: device.deviceId,
      label: device.label,
      kind: device.kind,
    });

    vi.useRealTimers();
  });

  describe('interruptedTracks (hardware mute/unmute events)', () => {
    const localSessionId = 'local-session-id';

    beforeEach(() => {
      manager['call'].state.setParticipants([
        {
          sessionId: localSessionId,
          userId: 'local-user',
          isLocalParticipant: true,
          publishedTracks: [],
        } as any,
      ]);
    });

    const fireOn = async (track: MockTrack, event: 'mute' | 'unmute') => {
      const handler = track.eventHandlers[event] as Function;
      await handler();
    };

    const currentTrack = () =>
      manager.state.mediaStream?.getTracks()[0] as MockTrack;

    const isInterrupted = () =>
      !!manager['call'].state.localParticipant?.interruptedTracks?.includes(
        TrackType.VIDEO,
      );

    it('adds the track type on a mute event without touching status', async () => {
      await manager.enable();
      expect(manager.state.status).toBe('enabled');
      expect(isInterrupted()).toBe(false);

      await fireOn(currentTrack(), 'mute');

      expect(isInterrupted()).toBe(true);
      expect(manager.state.status).toBe('enabled');
      expect(manager.state.optimisticStatus).toBe('enabled');
    });

    it('removes the track type on the matching unmute event', async () => {
      await manager.enable();
      const track = currentTrack();
      await fireOn(track, 'mute');
      expect(isInterrupted()).toBe(true);

      await fireOn(track, 'unmute');

      expect(isInterrupted()).toBe(false);
      expect(manager.state.status).toBe('enabled');
    });

    it('notifies the SFU for video track mute/unmute events', async () => {
      await manager.enable();
      const track = currentTrack();

      await fireOn(track, 'mute');
      expect(manager['call'].notifyTrackMuteState).toHaveBeenCalledWith(
        true,
        TrackType.VIDEO,
      );

      await fireOn(track, 'unmute');
      expect(manager['call'].notifyTrackMuteState).toHaveBeenCalledWith(
        false,
        TrackType.VIDEO,
      );
    });

    it('emits localParticipant$ transitions to subscribers', async () => {
      const observed: boolean[] = [];
      const subscription = manager['call'].state.localParticipant$.subscribe(
        (p) => observed.push(!!p?.interruptedTracks?.includes(TrackType.VIDEO)),
      );

      await manager.enable();
      const track = currentTrack();
      await fireOn(track, 'mute');
      await fireOn(track, 'unmute');

      expect(observed).toContain(true);
      expect(observed[observed.length - 1]).toBe(false);
      subscription.unsubscribe();
    });

    it('reacquires a fresh stream when the device is replaced mid-interruption', async () => {
      vi.useFakeTimers();
      emitDeviceIds(mockVideoDevices);

      await manager.enable();
      const device = mockVideoDevices[0];
      await manager.select(device.deviceId);
      await fireOn(currentTrack(), 'mute');
      expect(isInterrupted()).toBe(true);
      expect(manager.state.status).toBe('enabled');

      manager.getStream.mockClear();

      emitDeviceIds([
        { ...device, groupId: device.groupId + 'new' },
        ...mockVideoDevices.slice(1),
      ]);

      await vi.runAllTimersAsync();

      // Status stays 'enabled' so the replacement flows through
      // applySettingsToStream, which forces a fresh getStream call.
      expect(manager.getStream).toHaveBeenCalled();
      expect(manager.state.status).toBe('enabled');
      vi.useRealTimers();
    });

    it('leaves manager.enabled === true so capability cleanup can still disable it', async () => {
      await manager.enable();
      await fireOn(currentTrack(), 'mute');

      // `enabled` continues to reflect requested-publishing intent. Code
      // that revokes SEND_AUDIO / SEND_VIDEO at the Call layer iterates
      // managers whose `enabled` is true; if system-muted hid that bit,
      // the cleanup would skip a still-published track.
      expect(manager.enabled).toBe(true);
    });

    it('clears interruptedTracks when the user toggles the device off and back on', async () => {
      await manager.enable();
      await fireOn(currentTrack(), 'mute');
      expect(isInterrupted()).toBe(true);

      await manager.disable();
      // Stream is cleared on disable; the prior hardware-mute signal
      // belonged to the now-gone track.
      expect(isInterrupted()).toBe(false);

      await manager.enable();
      // Re-acquired stream is fresh; the stale flag must not carry over.
      expect(isInterrupted()).toBe(false);
    });

    it('clears interruptedTracks when select() swaps to a different device', async () => {
      await manager.enable();
      await fireOn(currentTrack(), 'mute');
      expect(isInterrupted()).toBe(true);

      await manager.select(mockVideoDevices[1].deviceId);

      expect(isInterrupted()).toBe(false);
    });

    it('removes mute/unmute listeners from the prior track when select() swaps the stream', async () => {
      await manager.enable();
      const oldTrack = currentTrack();
      expect(oldTrack.eventHandlers['mute']).toBeDefined();
      expect(oldTrack.eventHandlers['unmute']).toBeDefined();

      await manager.select(mockVideoDevices[1].deviceId);

      // Listeners on the prior track are torn down so a delayed
      // mute/unmute event cannot clobber the fresh stream's state.
      expect(oldTrack.eventHandlers['mute']).toBeUndefined();
      expect(oldTrack.eventHandlers['unmute']).toBeUndefined();
      expect(oldTrack.eventHandlers['ended']).toBeUndefined();
    });

    it('removes mute/unmute listeners when the stream is cleared on disable', async () => {
      await manager.enable();
      const oldTrack = currentTrack();
      expect(oldTrack.eventHandlers['mute']).toBeDefined();

      await manager.disable();

      expect(oldTrack.eventHandlers['mute']).toBeUndefined();
      expect(oldTrack.eventHandlers['unmute']).toBeUndefined();
      expect(oldTrack.eventHandlers['ended']).toBeUndefined();
    });

    describe('recovery after an interruption ends the track', () => {
      const IPHONE_UA =
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
      const userAgent = Object.getOwnPropertyDescriptor(
        window.navigator,
        'userAgent',
      );
      const setUserAgent = (ua: string) => {
        Object.defineProperty(window.navigator, 'userAgent', {
          configurable: true,
          get: () => ua,
        });
      };
      const endTrack = async (track: MockTrack) => {
        await (track.eventHandlers['ended'] as Function)();
      };

      beforeEach(() => {
        vi.useFakeTimers();
        setUserAgent(IPHONE_UA);
        manager.resumeAfterInterruption = true;
      });

      afterEach(() => {
        manager.dispose();
        vi.useRealTimers();
        if (userAgent) {
          Object.defineProperty(window.navigator, 'userAgent', userAgent);
        } else {
          // @ts-expect-error drops the override, restoring the prototype getter
          delete window.navigator.userAgent;
        }
      });

      it('re-enables the device after a track ends while interrupted on iOS', async () => {
        await manager.enable();
        const track = currentTrack();
        await fireOn(track, 'mute');
        await endTrack(track);
        expect(manager.state.status).toBe('disabled');

        await vi.advanceTimersByTimeAsync(1000);

        expect(manager.state.status).toBe('enabled');
        expect(manager.getStream).toHaveBeenCalledTimes(2);
      });

      it('stays disabled unless resumeAfterInterruption is turned on', async () => {
        manager.resumeAfterInterruption = false;
        await manager.enable();
        const track = currentTrack();
        await fireOn(track, 'mute');
        await endTrack(track);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(manager.state.status).toBe('disabled');
        expect(manager.getStream).toHaveBeenCalledTimes(1);
      });

      const setExtraOpts = (extraOpts: Record<string, unknown>) => {
        setCurrentValue(manager['call'].state['settingsSubject'], {
          extra_opts: extraOpts,
        } as any);
      };

      it('resumes when neither the app nor the call settings set it', async () => {
        manager.resumeAfterInterruption = undefined;
        await manager.enable();
        const track = currentTrack();
        await fireOn(track, 'mute');
        await endTrack(track);

        await vi.advanceTimersByTimeAsync(1000);

        expect(manager.state.status).toBe('enabled');
      });

      it('lets the call settings turn it off when the app has not set it', async () => {
        manager.resumeAfterInterruption = undefined;
        setExtraOpts({ video: { resume_after_interruption: false } });
        await manager.enable();
        const track = currentTrack();
        await fireOn(track, 'mute');
        await endTrack(track);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(manager.state.status).toBe('disabled');
        expect(manager.getStream).toHaveBeenCalledTimes(1);
      });

      it('ignores the call settings of the other device kind', async () => {
        manager.resumeAfterInterruption = undefined;
        setExtraOpts({ audio: { resume_after_interruption: false } });
        await manager.enable();
        const track = currentTrack();
        await fireOn(track, 'mute');
        await endTrack(track);

        await vi.advanceTimersByTimeAsync(1000);

        expect(manager.state.status).toBe('enabled');
      });

      it('lets the app turn it off against the call settings', async () => {
        manager.resumeAfterInterruption = false;
        setExtraOpts({ video: { resume_after_interruption: true } });
        await manager.enable();
        const track = currentTrack();
        await fireOn(track, 'mute');
        await endTrack(track);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(manager.state.status).toBe('disabled');
      });

      it('leaves the choice to the call settings by default', () => {
        const streamClient = new StreamClient('abc123');
        const fresh = new TestInputMediaDeviceManager(
          new Call({
            id: '',
            type: '',
            streamClient,
            videoApi: new VideoApi(new ApiClient(streamClient)),
            clientEventReporter: new ClientEventReporter({ streamClient }),
            clientState: new ClientState(),
          }),
        );
        expect(fresh.resumeAfterInterruption).toBeUndefined();
        fresh.dispose();
      });

      it('stays disabled when the track ends without an interruption', async () => {
        await manager.enable();
        await endTrack(currentTrack());
        await vi.advanceTimersByTimeAsync(10_000);
        expect(manager.state.status).toBe('disabled');
      });

      it('stays disabled outside iOS', async () => {
        setUserAgent(
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        );
        await manager.enable();
        const track = currentTrack();
        await fireOn(track, 'mute');
        await endTrack(track);
        await vi.advanceTimersByTimeAsync(10_000);
        expect(manager.state.status).toBe('disabled');
      });

      it('does not recover after an explicit disable', async () => {
        await manager.enable();
        const track = currentTrack();
        await fireOn(track, 'mute');
        await endTrack(track);
        await manager.disable();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(manager.state.status).toBe('disabled');
        expect(manager.getStream).toHaveBeenCalledTimes(1);
      });

      it('enables the device when the user toggles it during the wait', async () => {
        const hidden = vi
          .spyOn(document, 'hidden', 'get')
          .mockReturnValue(true);
        await manager.enable();
        await endTrack(currentTrack());
        await vi.advanceTimersByTimeAsync(1000);
        hidden.mockReturnValue(false);

        // a tap on the toggle button while the recovery waits
        await manager.toggle();
        await vi.advanceTimersByTimeAsync(10_000);

        expect(manager.state.status).toBe('enabled');
        hidden.mockRestore();
      });

      it('does not recover after the manager is disposed', async () => {
        await manager.enable();
        const track = currentTrack();
        await fireOn(track, 'mute');
        await endTrack(track);
        manager.dispose();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(manager.getStream).toHaveBeenCalledTimes(1);
      });

      it('stays disabled after 3 failed attempts', async () => {
        await manager.enable();
        const track = currentTrack();
        await fireOn(track, 'mute');
        await endTrack(track);
        manager.getStream.mockRejectedValue(new Error('NotReadableError'));

        await vi.advanceTimersByTimeAsync(20_000);

        expect(manager.getStream).toHaveBeenCalledTimes(4);
        expect(manager.state.status).toBe('disabled');
        expect(manager.state.optimisticStatus).toBe('disabled');
      });

      it('waits for the page to become visible again', async () => {
        const hidden = vi
          .spyOn(document, 'hidden', 'get')
          .mockReturnValue(true);
        await manager.enable();
        await endTrack(currentTrack());
        await vi.advanceTimersByTimeAsync(10_000);
        expect(manager.state.status).toBe('disabled');

        hidden.mockReturnValue(false);
        document.dispatchEvent(new Event('visibilitychange'));
        await vi.advanceTimersByTimeAsync(500);

        expect(manager.state.status).toBe('enabled');
        hidden.mockRestore();
      });
    });

    describe('recovery of a track that stays muted after an interruption', () => {
      const IPHONE_UA =
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
      const userAgent = Object.getOwnPropertyDescriptor(
        window.navigator,
        'userAgent',
      );
      const setUserAgent = (ua: string) => {
        Object.defineProperty(window.navigator, 'userAgent', {
          configurable: true,
          get: () => ua,
        });
      };
      const setMuted = (track: MockTrack, muted: boolean) => {
        (track as { muted?: boolean }).muted = muted;
      };
      // the system mutes the track and doesn't unmute it after Siri
      const muteBySystem = async (track: MockTrack) => {
        setMuted(track, true);
        await fireOn(track, 'mute');
      };

      let interruptionListeners: Set<(interrupted: boolean) => void>;
      const endInterruption = () =>
        interruptionListeners.forEach((listener) => listener(false));

      beforeEach(() => {
        vi.useFakeTimers();
        setUserAgent(IPHONE_UA);
        manager.resumeAfterInterruption = true;
        interruptionListeners = new Set();
        vi.spyOn(sharedAudioContext, 'watchInterruptions').mockImplementation(
          (listener) => {
            interruptionListeners.add(listener);
            return () => interruptionListeners.delete(listener);
          },
        );
      });

      afterEach(() => {
        manager.dispose();
        vi.restoreAllMocks();
        vi.useRealTimers();
        if (userAgent) {
          Object.defineProperty(window.navigator, 'userAgent', userAgent);
        } else {
          // @ts-expect-error drops the override, restoring the prototype getter
          delete window.navigator.userAgent;
        }
      });

      it('restarts the stream once the interruption ends, keeping the device enabled', async () => {
        await manager.enable();
        const statuses: (string | undefined)[] = [];
        const subscription = manager.state.status$.subscribe((s) =>
          statuses.push(s),
        );
        const track = currentTrack();
        await muteBySystem(track);
        expect(isInterrupted()).toBe(true);

        endInterruption();
        await vi.advanceTimersByTimeAsync(499);
        expect(manager.getStream).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);

        expect(manager.getStream).toHaveBeenCalledTimes(2);
        expect(currentTrack()).not.toBe(track);
        expect(track.readyState).toBe('ended');
        expect(manager.state.status).toBe('enabled');
        expect(statuses).not.toContain('disabled');
        expect(isInterrupted()).toBe(false);
        expect(manager.publishStream).toHaveBeenCalledTimes(2);
        subscription.unsubscribe();
      });

      it('leaves a track the system unmuted by itself', async () => {
        await manager.enable();
        const track = currentTrack();
        await muteBySystem(track);
        setMuted(track, false);
        await fireOn(track, 'unmute');

        endInterruption();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(manager.getStream).toHaveBeenCalledTimes(1);
        expect(currentTrack()).toBe(track);
      });

      it('restarts a track that starts muted', async () => {
        // enabled during an interruption: the track is muted from the start
        const stream = mockVideoStream();
        setMuted(stream.getTracks()[0] as MockTrack, true);
        manager.getStream.mockResolvedValueOnce(stream);
        await manager.enable();
        expect(isInterrupted()).toBe(true);

        endInterruption();
        await vi.advanceTimersByTimeAsync(500);
        expect(manager.getStream).toHaveBeenCalledTimes(2);
        expect(manager.state.status).toBe('enabled');
      });

      it('does not restart during a new interruption', async () => {
        await manager.enable();
        await muteBySystem(currentTrack());
        endInterruption();
        await vi.advanceTimersByTimeAsync(300);
        // Siri starts again within the grace period
        interruptionListeners.forEach((listener) => listener(true));
        await vi.advanceTimersByTimeAsync(10_000);
        expect(manager.getStream).toHaveBeenCalledTimes(1);
        expect(manager.state.status).toBe('enabled');
      });

      it('restarts when the page becomes visible after the interruption ended', async () => {
        await manager.enable();
        await muteBySystem(currentTrack());
        // the interruption ends while the page is in the background
        const hidden = vi
          .spyOn(document, 'hidden', 'get')
          .mockReturnValue(true);
        endInterruption();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(manager.getStream).toHaveBeenCalledTimes(1);

        hidden.mockReturnValue(false);
        document.dispatchEvent(new Event('visibilitychange'));
        await vi.advanceTimersByTimeAsync(500);
        expect(manager.getStream).toHaveBeenCalledTimes(2);
        expect(manager.state.status).toBe('enabled');
        hidden.mockRestore();
      });

      it('does not restart on return to the page without an end of an interruption', async () => {
        await manager.enable();
        await muteBySystem(currentTrack());
        // e.g. another app holds the camera while the page is visible
        document.dispatchEvent(new Event('visibilitychange'));
        await vi.advanceTimersByTimeAsync(10_000);
        expect(manager.getStream).toHaveBeenCalledTimes(1);
      });

      it('stays muted unless resumeAfterInterruption is turned on', async () => {
        manager.resumeAfterInterruption = false;
        await manager.enable();
        await muteBySystem(currentTrack());
        endInterruption();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(manager.getStream).toHaveBeenCalledTimes(1);
        expect(isInterrupted()).toBe(true);
      });

      it('stays muted outside iOS', async () => {
        setUserAgent(
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
        );
        await manager.enable();
        await muteBySystem(currentTrack());
        endInterruption();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(manager.getStream).toHaveBeenCalledTimes(1);
      });
    });

    describe('a microphone muted at the end of an interruption', () => {
      const IPHONE_UA =
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
      const userAgent = Object.getOwnPropertyDescriptor(
        window.navigator,
        'userAgent',
      );
      const setUserAgent = (ua: string) => {
        Object.defineProperty(window.navigator, 'userAgent', {
          configurable: true,
          get: () => ua,
        });
      };

      let mic: TestInputMediaDeviceManager;
      let release: ReturnType<typeof vi.fn>;
      let acquire: ReturnType<typeof vi.spyOn>;
      let interruptionListeners: Set<(interrupted: boolean) => void>;
      const micTrack = () =>
        mic.state.mediaStream?.getAudioTracks()[0] as MockTrack;
      const setMicMuted = async (muted: boolean) => {
        (micTrack() as { muted?: boolean }).muted = muted;
        await fireOn(micTrack(), muted ? 'mute' : 'unmute');
      };
      // Siri mutes the microphone and is gone while it is still muted. Then
      // another capture starting (e.g. the camera) makes WebKit unmute it.
      const interruptAndUnmuteLate = async () => {
        await setMicMuted(true);
        interruptionListeners.forEach((listener) => listener(true));
        interruptionListeners.forEach((listener) => listener(false));
        await vi.advanceTimersByTimeAsync(300);
        await setMicMuted(false);
      };

      beforeEach(() => {
        vi.useFakeTimers();
        setUserAgent(IPHONE_UA);
        mic = new TestInputMediaDeviceManager(
          manager['call'],
          { enabled: false, storageKey: '' },
          TrackType.AUDIO,
        );
        mic.resumeAfterInterruption = true;
        mic.getStream.mockImplementation(() =>
          Promise.resolve(mockAudioStream()),
        );
        mic.state.getDeviceIdFromStream.mockImplementation(
          (stream: MediaStream) =>
            stream.getAudioTracks()[0].getSettings().deviceId,
        );
        release = vi.fn();
        acquire = vi
          .spyOn(sharedAudioContext, 'acquire')
          .mockReturnValue({ context: {} as AudioContext, release });
        interruptionListeners = new Set();
        vi.spyOn(sharedAudioContext, 'watchInterruptions').mockImplementation(
          (listener) => {
            interruptionListeners.add(listener);
            return () => interruptionListeners.delete(listener);
          },
        );
      });

      afterEach(() => {
        mic.dispose();
        vi.restoreAllMocks();
        vi.useRealTimers();
        if (userAgent) {
          Object.defineProperty(window.navigator, 'userAgent', userAgent);
        } else {
          // @ts-expect-error drops the override, restoring the prototype getter
          delete window.navigator.userAgent;
        }
      });

      it('replaces it even when it is unmuted before the check', async () => {
        await mic.enable();
        const track = micTrack();
        await interruptAndUnmuteLate();
        await vi.advanceTimersByTimeAsync(199);
        expect(mic.getStream).toHaveBeenCalledTimes(1);
        await vi.advanceTimersByTimeAsync(1);
        expect(mic.getStream).toHaveBeenCalledTimes(2);
        expect(micTrack()).not.toBe(track);
        expect(mic.state.status).toBe('enabled');
      });

      it('leaves a microphone unmuted by the end of the interruption', async () => {
        await mic.enable();
        await setMicMuted(true);
        interruptionListeners.forEach((listener) => listener(true));
        await setMicMuted(false);
        interruptionListeners.forEach((listener) => listener(false));
        await vi.advanceTimersByTimeAsync(10_000);
        expect(mic.getStream).toHaveBeenCalledTimes(1);
      });

      it('keeps the shared audio context while enabled, across a restart', async () => {
        await mic.enable();
        expect(acquire).toHaveBeenCalledTimes(1);
        await interruptAndUnmuteLate();
        await vi.advanceTimersByTimeAsync(200);
        expect(mic.getStream).toHaveBeenCalledTimes(2);
        expect(release).not.toHaveBeenCalled();

        await mic.disable();
        expect(release).toHaveBeenCalledTimes(1);
      });

      it('does nothing unless resumeAfterInterruption is turned on', async () => {
        mic.resumeAfterInterruption = false;
        await mic.enable();
        await interruptAndUnmuteLate();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(mic.getStream).toHaveBeenCalledTimes(1);
      });

      it('restarts once resumeAfterInterruption is turned on after the microphone', async () => {
        mic.resumeAfterInterruption = false;
        await mic.enable();
        mic.resumeAfterInterruption = true;
        await interruptAndUnmuteLate();
        await vi.advanceTimersByTimeAsync(200);
        expect(mic.getStream).toHaveBeenCalledTimes(2);
      });

      it('watches again when re-enabled with its tracks kept', async () => {
        Object.assign(mic.state, { disableMode: 'disable-tracks' });
        await mic.enable();
        await mic.disable();
        await mic.enable();
        expect(mic.getStream).toHaveBeenCalledTimes(1);
        await interruptAndUnmuteLate();
        await vi.advanceTimersByTimeAsync(200);
        expect(mic.getStream).toHaveBeenCalledTimes(2);
      });

      it('is off outside iOS', async () => {
        setUserAgent(
          'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15',
        );
        await mic.enable();
        await interruptAndUnmuteLate();
        await vi.advanceTimersByTimeAsync(10_000);
        expect(acquire).not.toHaveBeenCalled();
        expect(mic.getStream).toHaveBeenCalledTimes(1);
      });

      it('is off for the camera', async () => {
        await manager.enable();
        expect(acquire).not.toHaveBeenCalled();
      });
    });

    describe('WebKit refreshTrack on unmute (encoder stall workaround)', () => {
      const SAFARI_UA =
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.0 Safari/605.1.15';
      const IOS_WKWEBVIEW_UA =
        'Mozilla/5.0 (iPhone; CPU iPhone OS 17_4 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148';
      const CHROME_UA =
        'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';

      const originalUserAgentDescriptor = Object.getOwnPropertyDescriptor(
        window.navigator,
        'userAgent',
      );

      const setUserAgent = (ua: string) => {
        Object.defineProperty(window.navigator, 'userAgent', {
          configurable: true,
          get: () => ua,
        });
      };

      afterEach(() => {
        if (originalUserAgentDescriptor) {
          Object.defineProperty(
            window.navigator,
            'userAgent',
            originalUserAgentDescriptor,
          );
        }
      });

      it('calls refreshPublishedTrack on Safari unmute', async () => {
        setUserAgent(SAFARI_UA);
        await manager.enable();
        const track = currentTrack();
        await fireOn(track, 'mute');

        await fireOn(track, 'unmute');

        expect(manager['call'].refreshPublishedTrack).toHaveBeenCalledWith(
          TrackType.VIDEO,
        );
      });

      it('calls refreshPublishedTrack on a bare iOS WKWebView (no Safari token)', async () => {
        setUserAgent(IOS_WKWEBVIEW_UA);
        await manager.enable();
        const track = currentTrack();
        await fireOn(track, 'mute');

        await fireOn(track, 'unmute');

        expect(manager['call'].refreshPublishedTrack).toHaveBeenCalledWith(
          TrackType.VIDEO,
        );
      });

      it('does not call refreshPublishedTrack on Chrome unmute', async () => {
        setUserAgent(CHROME_UA);
        await manager.enable();
        const track = currentTrack();
        await fireOn(track, 'mute');

        await fireOn(track, 'unmute');

        expect(manager['call'].refreshPublishedTrack).not.toHaveBeenCalled();
      });

      it('does not call refreshPublishedTrack on the mute leg', async () => {
        setUserAgent(SAFARI_UA);
        await manager.enable();
        const track = currentTrack();

        await fireOn(track, 'mute');

        expect(manager['call'].refreshPublishedTrack).not.toHaveBeenCalled();
      });

      it('skips refreshPublishedTrack while the page is hidden', async () => {
        setUserAgent(SAFARI_UA);
        const visibilityDescriptor = Object.getOwnPropertyDescriptor(
          document,
          'visibilityState',
        );
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          get: () => 'hidden',
        });

        try {
          await manager.enable();
          const track = currentTrack();
          await fireOn(track, 'mute');

          await fireOn(track, 'unmute');

          expect(manager['call'].refreshPublishedTrack).not.toHaveBeenCalled();
        } finally {
          if (visibilityDescriptor) {
            Object.defineProperty(
              document,
              'visibilityState',
              visibilityDescriptor,
            );
          }
        }
      });
    });
  });

  describe('persistPreference', () => {
    it('stores selected device and muted state', () => {
      const persistenceEnabledManager = new TestInputMediaDeviceManager(
        manager['call'],
        { enabled: true, storageKey },
      );
      persistenceEnabledManager.state.setDevice(mockVideoDevices[1].deviceId);
      persistenceEnabledManager.state.setStatus('enabled');

      const preferences = readPreferences(storageKey);
      expect(preferences.camera).toEqual([
        {
          selectedDeviceId: mockVideoDevices[1].deviceId,
          selectedDeviceLabel: mockVideoDevices[1].label,
          muted: false,
        },
      ]);
    });

    it('stores default device when selection is cleared', () => {
      const persistenceEnabledManager = new TestInputMediaDeviceManager(
        manager['call'],
        { enabled: true, storageKey },
      );
      persistenceEnabledManager.state.setDevice(undefined);
      persistenceEnabledManager.state.setStatus('disabled');

      const preferences = readPreferences(storageKey);
      expect(preferences.camera).toEqual([
        {
          selectedDeviceId: 'default',
          selectedDeviceLabel: '',
          muted: true,
        },
      ]);
    });

    it('persists device history when selection changes', () => {
      const persistenceEnabledManager = new TestInputMediaDeviceManager(
        manager['call'],
        { enabled: true, storageKey },
      );

      persistenceEnabledManager.state.setDevice(mockVideoDevices[0].deviceId);
      persistenceEnabledManager.state.setStatus('enabled');

      persistenceEnabledManager.state.setDevice(mockVideoDevices[1].deviceId);
      persistenceEnabledManager.state.setStatus('enabled');

      const preferences = readPreferences(storageKey);
      expect(preferences.camera).toEqual([
        {
          selectedDeviceId: mockVideoDevices[1].deviceId,
          selectedDeviceLabel: mockVideoDevices[1].label,
          muted: false,
        },
        {
          selectedDeviceId: mockVideoDevices[0].deviceId,
          selectedDeviceLabel: mockVideoDevices[0].label,
          muted: false,
        },
      ]);
    });

    it('stores preferences when permission is granted', async () => {
      const persistenceEnabledManager = new TestInputMediaDeviceManager(
        manager['call'],
        { enabled: true, storageKey },
      );
      const listDevicesSpy = vi.spyOn(persistenceEnabledManager, 'listDevices');

      emitDeviceIds(mockVideoDevices);
      persistenceEnabledManager.state.setDevice(mockVideoDevices[0].deviceId);
      persistenceEnabledManager.state.setStatus('enabled');

      expect(readPreferences(storageKey).camera).toBeDefined();
      expect(listDevicesSpy).toHaveBeenCalled();
      expect(readPreferences(storageKey).camera).toEqual([
        {
          selectedDeviceId: mockVideoDevices[0].deviceId,
          selectedDeviceLabel: mockVideoDevices[0].label,
          muted: false,
        },
      ]);
    });

    it('does not store preferences when permission is not granted', async () => {
      vi.spyOn(mockBrowserPermission, 'asStateObservable').mockReturnValue(
        of('prompt'),
      );
      const persistenceEnabledManager = new TestInputMediaDeviceManager(
        manager['call'],
        { enabled: true, storageKey },
      );
      const listDevicesSpy = vi.spyOn(persistenceEnabledManager, 'listDevices');

      emitDeviceIds(mockVideoDevices);
      persistenceEnabledManager.state.setDevice(mockVideoDevices[0].deviceId);
      persistenceEnabledManager.state.setStatus('enabled');

      expect(readPreferences(storageKey).camera).toBeUndefined();
      expect(listDevicesSpy).not.toHaveBeenCalled();
    });

    it('does not overwrite preferences when track ends unexpectedly', async () => {
      const persistenceEnabledManager = new TestInputMediaDeviceManager(
        manager['call'],
        { enabled: true, storageKey },
      );

      await persistenceEnabledManager.enable();

      expect(readPreferences(storageKey).camera).toEqual([
        {
          selectedDeviceId: mockVideoDevices[0].deviceId,
          selectedDeviceLabel: mockVideoDevices[0].label,
          muted: false,
        },
      ]);

      const [track] = persistenceEnabledManager.state.mediaStream!.getTracks();
      await ((track as MockTrack).eventHandlers['ended'] as Function)();

      expect(readPreferences(storageKey).camera).toEqual([
        {
          selectedDeviceId: mockVideoDevices[0].deviceId,
          selectedDeviceLabel: mockVideoDevices[0].label,
          muted: false,
        },
      ]);
    });
  });

  describe('applyPersistedPreferences', () => {
    beforeEach(() => {
      manager.dispose();
      manager = new TestInputMediaDeviceManager(manager['call'], {
        enabled: true,
        storageKey,
      });
      // @ts-expect-error - read only property
      manager['call'].permissionsContext = new PermissionsContext();
      manager['call'].permissionsContext.canPublish = vi
        .fn()
        .mockReturnValue(true);
    });

    it('returns false when no preferences exist', async () => {
      // @ts-expect-error - private api
      const result = await manager.applyPersistedPreferences(true);
      expect(result).toBe(false);
    });

    it('selects device by id and applies muted state', async () => {
      localStorageMock.setItem(
        storageKey,
        JSON.stringify({
          camera: [
            {
              selectedDeviceId: mockVideoDevices[0].deviceId,
              selectedDeviceLabel: mockVideoDevices[0].label,
              muted: true,
            },
          ],
        }),
      );

      const selectSpy = vi.spyOn(manager, 'select');
      const disableSpy = vi.spyOn(manager, 'disable');

      // @ts-expect-error - private API
      const result = await manager.applyPersistedPreferences(true);

      expect(result).toBe(true);
      expect(selectSpy).toHaveBeenCalledWith(mockVideoDevices[0].deviceId);
      expect(disableSpy).toHaveBeenCalled();
    });

    it('selects device by label when device id is not found', async () => {
      localStorageMock.setItem(
        storageKey,
        JSON.stringify({
          camera: [
            {
              selectedDeviceId: 'missing-device',
              selectedDeviceLabel: mockVideoDevices[1].label,
              muted: false,
            },
          ],
        }),
      );

      const selectSpy = vi.spyOn(manager, 'select');

      // @ts-expect-error private api
      const result = await manager.applyPersistedPreferences(true);

      expect(result).toBe(true);
      expect(selectSpy).toHaveBeenCalledWith(mockVideoDevices[1].deviceId);
    });

    it('selects the device without unmuting when forced disabled', async () => {
      localStorageMock.setItem(
        storageKey,
        JSON.stringify({
          camera: [
            {
              selectedDeviceId: mockVideoDevices[0].deviceId,
              selectedDeviceLabel: mockVideoDevices[0].label,
              muted: false,
            },
          ],
        }),
      );

      const selectSpy = vi.spyOn(manager, 'select');
      const enableSpy = vi.spyOn(manager, 'enable');

      // @ts-expect-error - private API
      const result = await manager.applyPersistedPreferences(true, true);

      expect(result).toBe(true);
      expect(selectSpy).toHaveBeenCalledWith(mockVideoDevices[0].deviceId);
      expect(enableSpy).not.toHaveBeenCalled();
    });

    it('retains a default-device mute preference when forced disabled', async () => {
      localStorageMock.setItem(
        storageKey,
        JSON.stringify({
          camera: [
            {
              selectedDeviceId: defaultDeviceId,
              selectedDeviceLabel: '',
              muted: false,
            },
          ],
        }),
      );

      const enableSpy = vi.spyOn(manager, 'enable');

      // @ts-expect-error - private API
      const result = await manager.applyPersistedPreferences(true, true);

      expect(result).toBe(true);
      expect(enableSpy).not.toHaveBeenCalled();
    });

    it('applies muted state without selecting when default device is stored', async () => {
      localStorageMock.setItem(
        storageKey,
        JSON.stringify({
          camera: [
            {
              selectedDeviceId: 'default',
              selectedDeviceLabel: '',
              muted: true,
            },
          ],
        }),
      );

      const selectSpy = vi.spyOn(manager, 'select');
      const disableSpy = vi.spyOn(manager, 'disable');

      // @ts-expect-error private api
      const result = await manager.applyPersistedPreferences(true);

      expect(result).toBe(true);
      expect(selectSpy).not.toHaveBeenCalled();
      expect(disableSpy).toHaveBeenCalled();
    });
  });

  afterEach(() => {
    manager.dispose();
    vi.clearAllMocks();
    vi.resetModules();
    Object.defineProperty(window, 'localStorage', {
      configurable: true,
      value: undefined,
    });
  });
});
