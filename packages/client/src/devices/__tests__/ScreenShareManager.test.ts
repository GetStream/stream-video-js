import { VideoApi } from '../../gen/coordinator/video/VideoApi';
import { ApiClient } from '../../coordinator/connection/api-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ScreenShareManager } from '../ScreenShareManager';
import { Call } from '../../Call';
import { StreamClient } from '../../coordinator/connection/client';
import { ClientEventReporter } from '../../reporting';
import { CallingState, ClientState } from '../../store';
import * as RxUtils from '../../store/rxUtils';
import { mockCall, mockDeviceIds$, mockScreenShareStream } from './mocks';
import { getScreenShareStream } from '../devices';
import {
  AudioBitrateProfile,
  TrackType,
} from '../../gen/video/sfu/models/models';
import { Tracer } from '../../stats';
import { setOSInfo } from '../../helpers/client-details';
import { fromPartial } from '@total-typescript/shoehorn';
import type { OS } from '../../gen/video/sfu/models/models';

vi.mock('../devices.ts', () => {
  console.log('MOCKING devices API');
  return {
    disposeOfMediaStream: vi.fn(),
    getScreenShareStream: vi.fn(() => Promise.resolve(mockScreenShareStream())),
    checkIfAudioOutputChangeSupported: vi.fn(() => Promise.resolve(true)),
    deviceIds$: () => mockDeviceIds$(),
    resolveDeviceId: (deviceId) => deviceId,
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

describe('ScreenShareManager', () => {
  let manager: ScreenShareManager;

  beforeEach(() => {
    const streamClient = new StreamClient('abc123');
    manager = new ScreenShareManager(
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

  afterEach(() => {
    vi.clearAllMocks();
    vi.resetModules();
  });

  it('list devices', () => {
    const devices = manager.listDevices();
    expect(RxUtils.getCurrentValue(devices)).toEqual([]);
  });

  it('select device', async () => {
    await expect(manager.select()).rejects.toThrowError();
  });

  describe('audio profile on React Native Android', () => {
    beforeEach(() => {
      vi.stubGlobal('navigator', { product: 'ReactNative' });
      setOSInfo({ name: 'android', version: '', architecture: '' });
      manager['call'].state.updateFromCallResponse(
        fromPartial({
          egress: {},
          settings: { audio: { hifi_audio_enabled: true }, screensharing: {} },
        }),
      );
    });
    afterEach(() => {
      vi.unstubAllGlobals();
      setOSInfo(undefined as unknown as OS);
    });

    it('throws during a call, without capturing the screen again', async () => {
      await manager.enable();
      vi.mocked(getScreenShareStream).mockClear();

      await expect(
        manager.setAudioBitrateProfile(
          AudioBitrateProfile.VOICE_STANDARD_UNSPECIFIED,
        ),
      ).rejects.toThrow('must be called before joining the call');
      expect(getScreenShareStream).not.toHaveBeenCalled();
      expect(manager.state.status).toBe('enabled');
    });

    it('saves a profile before join, also in a call handled by Telecom', async () => {
      Object.assign(manager['call'], { hasMediaEngine: false });
      vi.stubGlobal('streamRNVideoSDK', {
        callManager: { canSwitchMicrophoneMusicMode: () => false },
      });

      await manager.setAudioBitrateProfile(
        AudioBitrateProfile.VOICE_STANDARD_UNSPECIFIED,
      );

      expect(manager.state.audioBitrateProfile).toBe(
        AudioBitrateProfile.VOICE_STANDARD_UNSPECIFIED,
      );
    });
  });

  it('get stream', async () => {
    manager.enableScreenShareAudio();
    await manager.enable();
    expect(manager.state.status).toEqual('enabled');

    expect(getScreenShareStream).toHaveBeenCalledWith(
      expect.objectContaining({
        deviceId: undefined,
      }),
      expect.any(Tracer),
    );
  });

  it('get stream with no audio', async () => {
    await manager.disableScreenShareAudio();
    await manager.enable();
    expect(manager.state.status).toEqual('enabled');

    expect(getScreenShareStream).toHaveBeenCalledWith(
      expect.objectContaining({
        deviceId: undefined,
        audio: false,
      }),
      expect.any(Tracer),
    );
  });

  it('should get device id from stream', async () => {
    expect(manager.state.selectedDevice).toBeUndefined();
    await manager.enable();
    expect(manager.state.selectedDevice).toBeDefined();
    expect(manager.state.selectedDevice).toEqual('screen');
  });

  it('should use call settings to set up constraints', async () => {
    const call = manager['call'];
    RxUtils.setCurrentValue(call.state['settingsSubject'], {
      // @ts-expect-error partial data
      screensharing: {
        target_resolution: {
          width: 800,
          height: 600,
          bitrate: 192000,
        },
      },
    });

    await manager.enable();
    expect(getScreenShareStream).toHaveBeenCalledWith(
      expect.objectContaining({
        video: {
          width: 800,
          height: 600,
        },
      }),
      expect.any(Tracer),
    );
  });

  it('publishes screen share stream', async () => {
    const call = manager['call'];
    call.state.setCallingState(CallingState.JOINED);
    await manager.enable();
    expect(call.publish).toHaveBeenCalledWith(
      manager.state.mediaStream,
      TrackType.SCREEN_SHARE,
      { audioBitrateProfile: AudioBitrateProfile.MUSIC_HIGH_QUALITY },
    );
  });

  it('publishes screen share stream with the content hint', async () => {
    const call = manager['call'];
    call.state.setCallingState(CallingState.JOINED);
    manager.setSettings({ contentHint: 'motion' });
    await manager.enable();
    expect(call.publish).toHaveBeenCalledWith(
      manager.state.mediaStream,
      TrackType.SCREEN_SHARE,
      {
        audioBitrateProfile: AudioBitrateProfile.MUSIC_HIGH_QUALITY,
        contentHint: 'motion',
      },
    );
  });

  describe('content hint from call settings', () => {
    const setContentHint = (contentHint: string | undefined) => {
      const call = manager['call'];
      RxUtils.setCurrentValue(call.state['settingsSubject'], {
        // @ts-expect-error partial data
        screensharing: {},
        extra_opts: { screenshare_content_hint: contentHint },
      });
    };

    it('publishes with the content hint from the call settings', async () => {
      const call = manager['call'];
      call.state.setCallingState(CallingState.JOINED);
      setContentHint('detail');
      await manager.enable();
      expect(call.publish).toHaveBeenCalledWith(
        manager.state.mediaStream,
        TrackType.SCREEN_SHARE,
        {
          audioBitrateProfile: AudioBitrateProfile.MUSIC_HIGH_QUALITY,
          contentHint: 'detail',
        },
      );
    });

    it('prefers the content hint set by the app', () => {
      setContentHint('detail');
      manager.setSettings({ contentHint: 'motion' });
      expect(manager.resolveContentHint()).toBe('motion');
    });

    it('ignores unknown content hints', () => {
      setContentHint('cinematic');
      expect(manager.resolveContentHint()).toBeUndefined();
    });

    it('leaves the content hint to the browser when unset', () => {
      setContentHint(undefined);
      expect(manager.resolveContentHint()).toBeUndefined();
    });
  });

  it('stop publish stream', async () => {
    const call = manager['call'];
    call.state.setCallingState(CallingState.JOINED);
    await manager.enable();

    await manager.disable();
    expect(manager.state.status).toEqual('disabled');
    expect(call.stopPublish).toHaveBeenCalledWith(
      TrackType.SCREEN_SHARE,
      TrackType.SCREEN_SHARE_AUDIO,
    );
  });

  it('stops publishing the screen share while reconnecting', async () => {
    const call = manager['call'];
    call.state.setCallingState(CallingState.JOINED);
    await manager.enable();
    call.state.setCallingState(CallingState.RECONNECTING);

    await manager.disable(true);

    expect(manager.state.status).toEqual('disabled');
    expect(call.stopPublish).toHaveBeenCalledWith(
      TrackType.SCREEN_SHARE,
      TrackType.SCREEN_SHARE_AUDIO,
    );
  });

  it('stops the captured screen share when publishing fails', async () => {
    const call = manager['call'];
    call.state.setCallingState(CallingState.JOINED);
    const stream = mockScreenShareStream();
    vi.mocked(getScreenShareStream).mockResolvedValueOnce(stream);
    const error = new Error('Publisher is not initialized');
    vi.mocked(call.publish).mockRejectedValueOnce(error);

    await expect(manager.enable()).rejects.toBe(error);

    expect(stream.getTracks().map((t) => t.readyState)).toEqual([
      'ended',
      'ended',
    ]);
    expect(manager.state.mediaStream).toBeUndefined();
    expect(manager.state.status).not.toEqual('enabled');
  });
});
