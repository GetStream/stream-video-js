import { VideoApi } from '../../gen/coordinator/video/VideoApi';
import { ApiClient } from '../../coordinator/connection/api-client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fromPartial } from '@total-typescript/shoehorn';
import { of } from 'rxjs';
import { Call } from '../../Call';
import { StreamClient } from '../../coordinator/connection/client';
import {
  AudioBitrateProfile,
  TrackType,
} from '../../gen/video/sfu/models/models';
import type { OS } from '../../gen/video/sfu/models/models';
import { CallingState, ClientState } from '../../store';
import {
  mockAudioDevices,
  mockAudioStream,
  mockBrowserPermission,
  mockCall,
  mockDeviceIds$,
} from './mocks';
import { ClientEventReporter } from '../../reporting';
import { setOSInfo } from '../../helpers/client-details';
import { AudioDeviceManager } from '../AudioDeviceManager';
import { AudioDeviceManagerState } from '../AudioDeviceManagerState';

vi.mock('../devices.ts', () => {
  console.log('MOCKING devices API');
  return {
    disposeOfMediaStream: vi.fn(),
    getAudioBrowserPermission: () => mockBrowserPermission,
    getVideoBrowserPermission: () => mockBrowserPermission,
    deviceIds$: mockDeviceIds$(),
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

vi.mock('../../reporting/ClientEventReporter', () => ({
  ClientEventReporter: vi.fn(function () {
    return {};
  }),
}));

const music = AudioBitrateProfile.MUSIC_HIGH_QUALITY;
const voice = AudioBitrateProfile.VOICE_STANDARD_UNSPECIFIED;

class TestAudioDeviceManagerState extends AudioDeviceManagerState<MediaTrackConstraints> {
  constructor() {
    super('stop-tracks', mockBrowserPermission, voice);
  }

  protected getDeviceIdFromStream = vi.fn(() => undefined);
}

/**
 * The smallest AudioDeviceManager: it records which profile each capture
 * used, read when the capture starts (like MicrophoneManager.getStream()).
 */
class TestAudioDeviceManager extends AudioDeviceManager<TestAudioDeviceManagerState> {
  captures: AudioBitrateProfile[] = [];
  public doSetAudioBitrateProfile = vi.fn();
  public getDevices = vi.fn(() => of(mockAudioDevices));
  public getStream = vi.fn(async () => {
    this.captures.push(this.state.audioBitrateProfile);
    return mockAudioStream();
  });
  public getTracks = () => this.state.mediaStream?.getTracks() ?? [];

  constructor(call: Call) {
    super(call, new TestAudioDeviceManagerState(), TrackType.AUDIO, {
      enabled: false,
      storageKey: '',
    });
  }
}

describe('AudioDeviceManager', () => {
  let manager: TestAudioDeviceManager;
  let call: Call;

  const allowHiFi = (allowed = true) =>
    call.state.updateFromCallResponse(
      fromPartial({
        egress: {},
        settings: { audio: { hifi_audio_enabled: allowed } },
      }),
    );

  beforeEach(() => {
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
    manager = new TestAudioDeviceManager(call);
  });

  describe('setAudioBitrateProfile', () => {
    describe('web', () => {
      it('throws when HiFi audio is not enabled for the call', async () => {
        allowHiFi(false);
        await manager.enable();

        await expect(() =>
          manager.setAudioBitrateProfile(
            AudioBitrateProfile.VOICE_HIGH_QUALITY,
          ),
        ).rejects.toThrowError();
      });

      it('restarts the mic and publishes with the new profile', async () => {
        allowHiFi();
        await manager.enable();
        // @ts-expect-error - private api
        const apply = vi.spyOn(manager, 'applySettingsToStream');

        await manager.setAudioBitrateProfile(music);

        expect(apply).toHaveBeenCalledOnce();
        expect(manager.captures.at(-1)).toBe(music);
        expect(call.publish).toHaveBeenLastCalledWith(
          manager.state.mediaStream,
          TrackType.AUDIO,
          { audioBitrateProfile: music },
        );
      });

      it('keeps the new profile when its capture fails', async () => {
        allowHiFi();
        await manager.enable();
        manager.getStream.mockRejectedValueOnce(new Error('mic busy'));

        await expect(manager.setAudioBitrateProfile(music)).rejects.toThrow(
          'mic busy',
        );

        expect(manager.state.status).toBe('disabled');
        expect(manager.state.audioBitrateProfile).toBe(music);
      });
    });

    describe('React Native', () => {
      beforeEach(() => {
        vi.stubGlobal('navigator', { product: 'ReactNative' });
        allowHiFi();
        // the hooks the React Native SDK installs on Android
        vi.stubGlobal('streamRNVideoSDK', {
          callManager: {
            setMicrophoneMusicMode: vi.fn().mockResolvedValue(undefined),
          },
        });
        // what the React Native SDK reports on Android
        setOSInfo({ name: 'android', version: '', architecture: '' });
      });
      afterEach(() => {
        vi.unstubAllGlobals();
        setOSInfo(undefined as unknown as OS);
      });

      describe('before join', () => {
        beforeEach(() => {
          // no media engine (PeerConnectionFactory) until join
          Object.assign(call, { hasMediaEngine: false });
        });

        it('only saves the profile, without opening the mic', async () => {
          await manager.setAudioBitrateProfile(music);

          expect(manager.state.audioBitrateProfile).toBe(music);
          // join opens the mic with these settings, so they must be set now
          expect(manager.doSetAudioBitrateProfile).toHaveBeenLastCalledWith(
            music,
          );
          expect(manager.getStream).not.toHaveBeenCalled();
        });

        it('does not open a mic left enabled after leave (stopOnLeave off)', async () => {
          Object.assign(call, { hasMediaEngine: true });
          await manager.enable();
          // leave removed the engine, but the mic status stayed 'enabled'
          Object.assign(call, { hasMediaEngine: false });
          manager.getStream.mockClear();

          await manager.setAudioBitrateProfile(music);

          expect(manager.state.status).toBe('enabled');
          expect(manager.state.audioBitrateProfile).toBe(music);
          expect(manager.getStream).not.toHaveBeenCalled();
        });

        it('throws when Telecom owns the call audio', async () => {
          vi.stubGlobal('streamRNVideoSDK', {
            callManager: { canSwitchMicrophoneMusicMode: () => false },
          });

          await expect(manager.setAudioBitrateProfile(music)).rejects.toThrow(
            'handled by Telecom',
          );
          expect(manager.state.audioBitrateProfile).toBe(voice);
        });
      });

      it('throws mid-call when Telecom owns the call audio', async () => {
        vi.stubGlobal('streamRNVideoSDK', {
          callManager: { canSwitchMicrophoneMusicMode: () => false },
        });
        await manager.enable();
        manager.getStream.mockClear();

        await expect(manager.setAudioBitrateProfile(music)).rejects.toThrow(
          'handled by Telecom',
        );
        expect(manager.state.audioBitrateProfile).toBe(voice);
        expect(manager.getStream).not.toHaveBeenCalled();
      });

      describe('iOS', () => {
        beforeEach(() => {
          // what the React Native SDK reports on iOS (setClientDetails.ts)
          setOSInfo({ name: 'iOS', version: '', architecture: '' });
          // setMicrophoneMusicMode is Android only
          vi.stubGlobal('streamRNVideoSDK', { callManager: {} });
        });

        it('throws mid-call', async () => {
          await expect(manager.setAudioBitrateProfile(music)).rejects.toThrow(
            'must be called before joining',
          );
          expect(manager.state.audioBitrateProfile).toBe(voice);
        });

        it('only saves the profile before join', async () => {
          Object.assign(call, { hasMediaEngine: false });

          await manager.setAudioBitrateProfile(music);

          expect(manager.state.audioBitrateProfile).toBe(music);
          expect(manager.getStream).not.toHaveBeenCalled();
        });
      });

      it('puts the previous profile back when the capture fails', async () => {
        await manager.enable();
        manager.getStream.mockRejectedValueOnce(new Error('mic busy'));

        await expect(manager.setAudioBitrateProfile(music)).rejects.toThrow(
          'mic busy',
        );

        expect(manager.state.status).toBe('disabled');
        expect(manager.state.audioBitrateProfile).toBe(voice);
        expect(manager.doSetAudioBitrateProfile).toHaveBeenLastCalledWith(
          voice,
        );

        // turning the mic on again captures with the previous profile
        await manager.enable();
        expect(manager.captures.at(-1)).toBe(voice);
        expect(manager.state.status).toBe('enabled');
      });

      it('puts the native microphone mode back when the capture fails', async () => {
        call.state.setCallingState(CallingState.JOINED);
        await manager.enable();
        manager.getStream.mockRejectedValueOnce(new Error('mic busy'));

        await expect(manager.setAudioBitrateProfile(music)).rejects.toThrow(
          'mic busy',
        );

        // getStream() is mocked here, so only the put-back reaches native
        expect(
          globalThis.streamRNVideoSDK?.callManager.setMicrophoneMusicMode,
        ).toHaveBeenCalledExactlyOnceWith(false);
      });

      it('leaves native alone when the capture fails after leaving', async () => {
        call.state.setCallingState(CallingState.JOINED);
        await manager.enable();
        manager.getStream.mockImplementationOnce(async () => {
          // the call leaves while the capture runs: native stop() has run
          call.state.setCallingState(CallingState.LEFT);
          throw new Error('mic busy');
        });

        await expect(manager.setAudioBitrateProfile(music)).rejects.toThrow(
          'mic busy',
        );

        expect(
          globalThis.streamRNVideoSDK?.callManager.setMicrophoneMusicMode,
        ).not.toHaveBeenCalled();
      });

      it('applies a profile picked while the mic is turning on', async () => {
        let finishCapture: (() => void) | undefined;
        manager.getStream.mockImplementationOnce(async () => {
          manager.captures.push(manager.state.audioBitrateProfile);
          await new Promise<void>((resolve) => (finishCapture = resolve));
          return mockAudioStream();
        });

        const enabling = manager.enable();
        // enable() has read the voice profile and waits for its capture
        await vi.waitFor(() => expect(finishCapture).toBeDefined());
        const switching = manager.setAudioBitrateProfile(music);
        finishCapture!();
        await Promise.all([enabling, switching]);

        expect(manager.state.status).toBe('enabled');
        expect(manager.captures).toEqual([voice, music]);
      });

      it('keeps the newest profile when an older switch fails', async () => {
        await manager.enable();
        let failCapture: ((error: Error) => void) | undefined;
        manager.getStream.mockImplementationOnce(
          () => new Promise((_, reject) => (failCapture = reject)),
        );

        const first = manager.setAudioBitrateProfile(music);
        await vi.waitFor(() => expect(failCapture).toBeDefined());
        const second = manager.setAudioBitrateProfile(voice);
        const newest = manager.setAudioBitrateProfile(music);
        failCapture!(new Error('mic busy'));
        const results = await Promise.allSettled([first, second, newest]);

        expect(results[0].status).toBe('rejected');
        // the failed first switch must not put back its old profile over the newest one
        expect(manager.state.audioBitrateProfile).toBe(music);
      });
    });
  });
});
