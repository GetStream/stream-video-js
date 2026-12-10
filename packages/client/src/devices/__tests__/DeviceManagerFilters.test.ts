import { VideoApi } from '../../gen/coordinator/video/VideoApi';
import { ApiClient } from '../../coordinator/connection/api-client';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { of } from 'rxjs';
import { Call } from '../../Call';
import { StreamClient } from '../../coordinator/connection/client';
import { ClientEventReporter } from '../../reporting';
import { ClientState } from '../../store';
import { DeviceManagerState } from '../DeviceManagerState';
import { DeviceManager } from '../DeviceManager';
import {
  mockBrowserPermission,
  mockVideoDevices,
  mockVideoStream,
} from './mocks';
import { TrackType } from '../../gen/video/sfu/models/models';
import { CallingState } from '../../store';

import '../../rtc/__tests__/mocks/webrtc.mocks';

class TestInputMediaDeviceManagerState extends DeviceManagerState {
  public getDeviceIdFromStream = vi.fn(
    (stream) => stream.getTracks()[0].getSettings().deviceId,
  );
}

class TestInputMediaDeviceManager extends DeviceManager<TestInputMediaDeviceManagerState> {
  public getDevices = vi.fn(() => of(mockVideoDevices));
  public getStream = vi.fn(() => Promise.resolve(mockVideoStream()));
  public publishStream = vi.fn();
  public stopPublishStream = vi.fn();
  public getTracks = () => this.state.mediaStream?.getTracks() ?? [];

  constructor(call: Call) {
    const devicePersistence = { enabled: false, storageKey: '' };
    super(
      call,
      new TestInputMediaDeviceManagerState(
        'stop-tracks',
        mockBrowserPermission,
      ),
      TrackType.VIDEO,
      devicePersistence,
    );
  }
}

describe('MediaStream Filters', () => {
  let manager: TestInputMediaDeviceManager;

  beforeEach(() => {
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
    );
  });

  it('should support registering and unregistering of filters', async () => {
    const mediaStream = new MediaStream();
    const track = new MediaStreamTrack();
    vi.spyOn(mediaStream, 'getTracks').mockReturnValue([track]);
    vi.spyOn(track, 'getSettings').mockReturnValue({ deviceId: '123' });
    const filter = vi.fn().mockReturnValue({ output: mediaStream });
    const { registered, unregister } = manager.registerFilter(filter);
    await registered;
    await manager.enable();

    expect(filter).toHaveBeenCalled();

    filter.mockClear();
    await unregister();
    await manager.enable();

    expect(filter).not.toHaveBeenCalled();
  });

  it('keeps the filter output and the device stream independent', async () => {
    await manager.enable();
    const [rootTrack] = manager.state.rootMediaStream!.getTracks();
    const filtered = mockVideoStream();
    await manager.registerFilter(() => ({ output: filtered })).registered;
    const [outputTrack] = filtered.getTracks();

    // the device stream is stopped by the device, not through the filter
    outputTrack.stop();
    expect(rootTrack.readyState).toBe('live');

    await manager.disable();
    expect(rootTrack.readyState).toBe('ended');
  });

  it('disables the device and stops the filter when the device stream ends', async () => {
    await manager.enable();
    const [rootTrack] = manager.state.rootMediaStream!.getTracks();
    const filtered = mockVideoStream();
    const stopFilter = vi.fn();
    await manager.registerFilter(() => ({ output: filtered, stop: stopFilter }))
      .registered;

    // e.g. the camera is unplugged
    rootTrack.stop();
    await (rootTrack as any).eventHandlers['ended']();

    expect(manager.state.status).toBe('disabled');
    expect(manager.state.mediaStream).toBeUndefined();
    expect(stopFilter).toHaveBeenCalledTimes(1);
    expect(filtered.getTracks()[0].readyState).toBe('ended');
  });

  it('captures again on enable when the device stream ended while paused', async () => {
    Object.assign(manager.state, { disableMode: 'disable-tracks' });
    await manager.registerFilter(() => ({ output: mockVideoStream() }))
      .registered;
    await manager.enable();
    await manager.disable();
    const filtered = manager.state.mediaStream!;
    const [rootTrack] = manager.state.rootMediaStream!.getTracks();

    // e.g. the camera is unplugged while paused
    rootTrack.stop();
    await (rootTrack as any).eventHandlers['ended']();
    expect(filtered.getTracks()[0].readyState).toBe('ended');

    await manager.enable();
    expect(manager.getStream).toHaveBeenCalledTimes(2);
    expect(manager.state.rootMediaStream!.getTracks()[0]).not.toBe(rootTrack);
  });

  describe('one filter at a time', () => {
    it('applies the filter without restarting the device', async () => {
      manager['call'].state.setCallingState(CallingState.JOINED);
      await manager.enable();
      const rootStream = manager.state.mediaStream!;
      const [rootTrack] = rootStream.getTracks();
      manager.getStream.mockClear();
      manager.publishStream.mockClear();
      manager.stopPublishStream.mockClear();

      const filtered = mockVideoStream();
      const stopFilter = vi.fn();
      const filter = vi.fn(() => ({ output: filtered, stop: stopFilter }));
      await manager.registerFilter(filter).registered;

      expect(filter).toHaveBeenCalledWith(rootStream);
      expect(manager.getStream).not.toHaveBeenCalled();
      expect(manager.stopPublishStream).not.toHaveBeenCalled();
      expect(manager.publishStream).toHaveBeenCalledWith(filtered);
      expect(rootTrack.readyState).toBe('live');
      expect(manager.state.mediaStream).toBe(filtered);
      expect(manager.state.rootMediaStream).toBe(rootStream);

      // disabling stops the filtered and the device track
      await manager.disable();
      expect(filtered.getTracks()[0].readyState).toBe('ended');
      expect(rootTrack.readyState).toBe('ended');
      expect(stopFilter).toHaveBeenCalledTimes(1);
    });

    it('replaces the running filter without restarting the device', async () => {
      manager['call'].state.setCallingState(CallingState.JOINED);
      await manager.enable();
      const rootStream = manager.state.mediaStream!;
      const [rootTrack] = rootStream.getTracks();
      const first = mockVideoStream();
      const stopFirst = vi.fn();
      await manager.registerFilter(() => ({ output: first, stop: stopFirst }))
        .registered;
      manager.getStream.mockClear();
      manager.publishStream.mockClear();

      const second = mockVideoStream();
      const stopSecond = vi.fn();
      const filter = vi.fn(() => ({ output: second, stop: stopSecond }));
      await manager.registerFilter(filter).registered;

      // the new filter runs on the device stream, not on the previous one
      expect(filter).toHaveBeenCalledWith(rootStream);
      expect(manager.getStream).not.toHaveBeenCalled();
      expect(manager.publishStream).toHaveBeenCalledWith(second);
      expect(stopFirst).toHaveBeenCalledTimes(1);
      expect(first.getTracks()[0].readyState).toBe('ended');
      expect(rootTrack.readyState).toBe('live');
      expect(manager.state.mediaStream).toBe(second);
      expect(manager.state.rootMediaStream).toBe(rootStream);

      // disabling stops the new filter and the device track
      await manager.disable();
      expect(second.getTracks()[0].readyState).toBe('ended');
      expect(rootTrack.readyState).toBe('ended');
      expect(stopSecond).toHaveBeenCalledTimes(1);
      expect(stopFirst).toHaveBeenCalledTimes(1);
    });

    it('does nothing when unregistering a filter that was replaced', async () => {
      await manager.enable();
      const first = manager.registerFilter(() => ({
        output: mockVideoStream(),
      }));
      await first.registered;
      const second = mockVideoStream();
      const stopSecond = vi.fn();
      await manager.registerFilter(() => ({ output: second, stop: stopSecond }))
        .registered;
      manager.getStream.mockClear();

      await first.unregister();

      expect(manager.getStream).not.toHaveBeenCalled();
      expect(stopSecond).not.toHaveBeenCalled();
      expect(manager.state.mediaStream).toBe(second);
      expect(second.getTracks()[0].readyState).toBe('live');
    });

    it('starts only the newest filter when the device is enabled', async () => {
      const first = vi.fn(() => ({ output: mockVideoStream() }));
      const second = vi.fn(() => ({ output: mockVideoStream() }));
      await manager.registerFilter(first).registered;
      await manager.registerFilter(second).registered;

      await manager.enable();

      expect(first).not.toHaveBeenCalled();
      expect(second).toHaveBeenCalledTimes(1);
      expect(second).toHaveBeenCalledWith(manager.state.rootMediaStream);
      expect(manager.state.mediaStream).toBe(
        second.mock.results[0].value.output,
      );
    });

    it('publishes the device stream when the new filter fails to start', async () => {
      manager['call'].state.setCallingState(CallingState.JOINED);
      await manager.enable();
      const rootStream = manager.state.mediaStream!;
      const first = mockVideoStream();
      const stopFirst = vi.fn();
      await manager.registerFilter(() => ({ output: first, stop: stopFirst }))
        .registered;
      manager.getStream.mockClear();
      manager.publishStream.mockClear();

      await manager.registerFilter(() => ({
        output: Promise.reject(new Error('failed')),
      })).registered;

      expect(manager.getStream).not.toHaveBeenCalled();
      expect(manager.publishStream).toHaveBeenCalledWith(rootStream);
      expect(stopFirst).toHaveBeenCalledTimes(1);
      expect(first.getTracks()[0].readyState).toBe('ended');
      expect(rootStream.getTracks()[0].readyState).toBe('live');
      expect(manager.state.mediaStream).toBe(rootStream);
    });

    it('removes the filter without restarting the device', async () => {
      manager['call'].state.setCallingState(CallingState.JOINED);
      await manager.enable();
      const rootStream = manager.state.mediaStream!;
      const [rootTrack] = rootStream.getTracks();
      const filtered = mockVideoStream();
      const stopFilter = vi.fn();
      const { registered, unregister } = manager.registerFilter(() => ({
        output: filtered,
        stop: stopFilter,
      }));
      await registered;
      manager.getStream.mockClear();
      manager.publishStream.mockClear();
      manager.stopPublishStream.mockClear();

      await unregister();

      expect(manager.getStream).not.toHaveBeenCalled();
      expect(manager.stopPublishStream).not.toHaveBeenCalled();
      expect(manager.publishStream).toHaveBeenCalledWith(rootStream);
      expect(stopFilter).toHaveBeenCalledTimes(1);
      expect(filtered.getTracks()[0].readyState).toBe('ended');
      expect(rootTrack.readyState).toBe('live');
      expect(manager.state.mediaStream).toBe(rootStream);
      expect(manager.state.rootMediaStream).toBe(rootStream);
      expect(manager.state.status).toBe('enabled');

      // disabling still stops the device track
      await manager.disable();
      expect(rootTrack.readyState).toBe('ended');
      expect(stopFilter).toHaveBeenCalledTimes(1);
    });

    it('removes the filter in place when it started with the device', async () => {
      const filtered = mockVideoStream();
      const { registered, unregister } = manager.registerFilter(() => ({
        output: filtered,
      }));
      await registered;
      await manager.enable();
      const rootStream = manager.state.rootMediaStream!;
      manager.getStream.mockClear();

      await unregister();

      expect(manager.getStream).not.toHaveBeenCalled();
      expect(filtered.getTracks()[0].readyState).toBe('ended');
      expect(rootStream.getTracks()[0].readyState).toBe('live');
      expect(manager.state.mediaStream).toBe(rootStream);
    });

    it('restarts the device for a filter that needs capture constraints', async () => {
      await manager.enable();
      const rootStream = manager.state.mediaStream!;
      manager.getStream.mockClear();

      // e.g. noise cancellation turns off the browser's noise suppression
      const filter = vi.fn(() => ({ output: mockVideoStream() }));
      await manager.registerFilter(filter, {
        constraints: { noiseSuppression: false },
      }).registered;

      expect(manager.getStream).toHaveBeenCalledTimes(1);
      expect(manager.getStream).toHaveBeenCalledWith(
        expect.objectContaining({ noiseSuppression: false }),
      );
      expect(rootStream.getTracks()[0].readyState).toBe('ended');
      expect(filter).toHaveBeenCalledWith(manager.state.rootMediaStream);
    });

    it('restarts the device without the constraints of a removed filter', async () => {
      await manager.enable();
      const { registered, unregister } = manager.registerFilter(
        () => ({ output: mockVideoStream() }),
        { constraints: { noiseSuppression: false } },
      );
      await registered;
      const rootStream = manager.state.rootMediaStream!;
      manager.getStream.mockClear();

      await unregister();

      expect(manager.getStream).toHaveBeenCalledTimes(1);
      expect(manager.getStream).toHaveBeenCalledWith(
        expect.not.objectContaining({ noiseSuppression: false }),
      );
      expect(rootStream.getTracks()[0].readyState).toBe('ended');
      expect(manager.state.mediaStream).toBe(manager.state.rootMediaStream);
    });

    it('restarts the device when publishing the filtered stream fails', async () => {
      manager['call'].state.setCallingState(CallingState.JOINED);
      await manager.enable();
      manager.getStream.mockClear();
      manager.publishStream.mockRejectedValueOnce(new Error('failed'));

      const filtered = mockVideoStream();
      const stopFilter = vi.fn();
      const filter = vi.fn(() => ({ output: filtered, stop: stopFilter }));
      await manager.registerFilter(filter).registered;

      expect(stopFilter).toHaveBeenCalled();
      expect(filtered.getTracks()[0].readyState).toBe('ended');
      expect(manager.getStream).toHaveBeenCalledTimes(1);
      expect(filter).toHaveBeenCalledTimes(2);
      expect(manager.state.status).toBe('enabled');
    });

    it('restarts the device when publishing the device stream fails on removal', async () => {
      manager['call'].state.setCallingState(CallingState.JOINED);
      await manager.enable();
      const rootStream = manager.state.mediaStream!;
      const stopFilter = vi.fn();
      const { registered, unregister } = manager.registerFilter(() => ({
        output: mockVideoStream(),
        stop: stopFilter,
      }));
      await registered;
      manager.getStream.mockClear();
      manager.publishStream.mockRejectedValueOnce(new Error('failed'));

      await unregister();

      expect(stopFilter).toHaveBeenCalledTimes(1);
      expect(manager.getStream).toHaveBeenCalledTimes(1);
      expect(rootStream.getTracks()[0].readyState).toBe('ended');
      expect(manager.state.mediaStream).toBe(manager.state.rootMediaStream);
      expect(manager.state.mediaStream).not.toBe(rootStream);
      expect(manager.state.status).toBe('enabled');
    });

    it('keeps the device stream when the filter fails to start', async () => {
      await manager.enable();
      const rootStream = manager.state.mediaStream!;
      manager.getStream.mockClear();

      const filter = vi.fn(() => ({
        output: Promise.reject(new Error('failed')),
      }));
      await manager.registerFilter(filter).registered;

      expect(manager.getStream).not.toHaveBeenCalled();
      expect(manager.state.mediaStream).toBe(rootStream);
      expect(rootStream.getTracks()[0].readyState).toBe('live');
    });

    it('applies the filter on the next enable when the device is off', async () => {
      const filter = vi.fn(() => ({ output: mockVideoStream() }));
      await manager.registerFilter(filter).registered;
      expect(filter).not.toHaveBeenCalled();

      await manager.enable();
      expect(manager.getStream).toHaveBeenCalledTimes(1);
      expect(filter).toHaveBeenCalledTimes(1);
    });

    it('captures again on enable when the filter changed while paused', async () => {
      Object.assign(manager.state, { disableMode: 'disable-tracks' });
      const filtered = mockVideoStream();
      const stopFilter = vi.fn();
      await manager.registerFilter(() => ({
        output: filtered,
        stop: stopFilter,
      })).registered;
      await manager.enable();
      await manager.disable();
      const paused = manager.state.rootMediaStream!;

      const next = vi.fn(() => ({ output: mockVideoStream() }));
      await manager.registerFilter(next).registered;
      expect(stopFilter).toHaveBeenCalledTimes(1);
      expect(filtered.getTracks()[0].readyState).toBe('ended');
      expect(paused.getTracks()[0].readyState).toBe('ended');
      expect(next).not.toHaveBeenCalled();

      await manager.enable();
      expect(manager.getStream).toHaveBeenCalledTimes(2);
      expect(next).toHaveBeenCalledTimes(1);
      expect(manager.state.rootMediaStream).not.toBe(paused);
    });

    it('resumes the paused stream when the filter did not change', async () => {
      Object.assign(manager.state, { disableMode: 'disable-tracks' });
      const filter = vi.fn(() => ({ output: mockVideoStream() }));
      await manager.registerFilter(filter).registered;
      await manager.enable();
      await manager.disable();

      await manager.enable();
      expect(manager.getStream).toHaveBeenCalledTimes(1);
      expect(filter).toHaveBeenCalledTimes(1);
    });
  });
});
