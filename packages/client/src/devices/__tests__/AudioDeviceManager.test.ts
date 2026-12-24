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

  constructor(call: Call, trackType = TrackType.AUDIO) {
    super(call, new TestAudioDeviceManagerState(), trackType, {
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

      it('saves a profile picked while the mic fails to turn on, without throwing', async () => {
        allowHiFi();
        let failCapture: ((error: Error) => void) | undefined;
        manager.getStream.mockImplementationOnce(
          () => new Promise((_, reject) => (failCapture = reject)),
        );

        const turningOn = manager.enable();
        await vi.waitFor(() => expect(failCapture).toBeDefined());
        const switching = manager.setAudioBitrateProfile(music);
        failCapture!(new Error('Permission denied'));

        await expect(turningOn).rejects.toThrow('Permission denied');
        await expect(switching).resolves.toBeUndefined();
        expect(manager.state.audioBitrateProfile).toBe(music);
        expect(manager.state.status).not.toBe('enabled');
      });

      it('keeps music when the mic fails to turn on', async () => {
        allowHiFi();
        await manager.setAudioBitrateProfile(music);
        manager.getStream.mockRejectedValueOnce(new Error('mic busy'));

        await expect(manager.enable()).rejects.toThrow('mic busy');

        expect(manager.state.audioBitrateProfile).toBe(music);
        expect(manager.getStream).toHaveBeenCalledTimes(1);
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

      describe('musicMode from callManager.start(), at join', () => {
        beforeEach(() => {
          Object.assign(call, { hasMediaEngine: false });
        });

        it('joins in music', async () => {
          await manager.applyMusicModeAtJoin(true);

          expect(manager.state.audioBitrateProfile).toBe(music);
          expect(manager.doSetAudioBitrateProfile).toHaveBeenLastCalledWith(
            music,
          );
          expect(manager.getStream).not.toHaveBeenCalled();
        });

        it('leaves the profile alone when no musicMode was given', async () => {
          await manager.setAudioBitrateProfile(music);

          await manager.applyMusicModeAtJoin(undefined);

          expect(manager.state.audioBitrateProfile).toBe(music);
        });

        it('a profile picked on the microphone before the join wins', async () => {
          await manager.setAudioBitrateProfile(music);
          await manager.setAudioBitrateProfile(voice);

          await manager.applyMusicModeAtJoin(true);

          expect(manager.state.audioBitrateProfile).toBe(voice);
        });

        it('a switch made during an earlier call does not win over it', async () => {
          await manager.setAudioBitrateProfile(voice);
          await manager.applyMusicModeAtJoin(true); // the pick above wins
          Object.assign(call, { hasMediaEngine: true });
          manager.profilePickedBeforeJoin = false; // the join clears it
          await manager.setAudioBitrateProfile(voice);
          Object.assign(call, { hasMediaEngine: false }); // left the call

          await manager.applyMusicModeAtJoin(true);

          expect(manager.state.audioBitrateProfile).toBe(music);
        });

        it('a new musicMode is used when the earlier join failed', async () => {
          // this join fails later, so it never clears the user's pick
          await manager.applyMusicModeAtJoin(true);

          await manager.applyMusicModeAtJoin(false);

          expect(manager.state.audioBitrateProfile).toBe(voice);
        });

        it('false puts a call object left in music back to voice', async () => {
          await manager.applyMusicModeAtJoin(true);
          manager.profilePickedBeforeJoin = false; // the join clears it

          await manager.applyMusicModeAtJoin(false);

          expect(manager.state.audioBitrateProfile).toBe(voice);
        });

        it('joins in voice, without throwing, when HiFi audio is not enabled', async () => {
          allowHiFi(false);

          await manager.applyMusicModeAtJoin(true);

          expect(manager.state.audioBitrateProfile).toBe(voice);
        });

        it('joins in voice, without throwing, when Telecom owns the call audio', async () => {
          vi.stubGlobal('streamRNVideoSDK', {
            callManager: { canSwitchMicrophoneMusicMode: () => false },
          });

          await manager.applyMusicModeAtJoin(true);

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

      describe('when a capture fails, the call ends in voice', () => {
        beforeEach(() => {
          call.state.setCallingState(CallingState.JOINED);
        });

        it('music fails mid-call: back to voice, mic on again in voice', async () => {
          await manager.enable();
          manager.getStream.mockRejectedValueOnce(new Error('mic busy'));

          await expect(manager.setAudioBitrateProfile(music)).rejects.toThrow(
            'mic busy',
          );

          expect(manager.state.audioBitrateProfile).toBe(voice);
          expect(manager.doSetAudioBitrateProfile).toHaveBeenLastCalledWith(
            voice,
          );
          expect(manager.state.status).toBe('enabled');
          expect(manager.captures.at(-1)).toBe(voice);
        });

        it('music fails, then voice fails too: mic off in voice', async () => {
          await manager.enable();
          manager.getStream
            .mockRejectedValueOnce(new Error('mic busy'))
            .mockRejectedValueOnce(new Error('still busy'));

          await expect(manager.setAudioBitrateProfile(music)).rejects.toThrow(
            'mic busy',
          );

          expect(manager.state.audioBitrateProfile).toBe(voice);
          expect(manager.state.status).toBe('disabled');
        });

        it('voice fails mid-call: mic off in voice, as on main', async () => {
          await manager.setAudioBitrateProfile(music);
          await manager.enable();
          manager.getStream.mockRejectedValueOnce(new Error('mic busy'));

          await expect(manager.setAudioBitrateProfile(voice)).rejects.toThrow(
            'mic busy',
          );

          expect(manager.state.audioBitrateProfile).toBe(voice);
          expect(manager.state.status).toBe('disabled');
        });

        it('music fails after leaving: voice, without turning the mic on again', async () => {
          await manager.enable();
          const capturesBefore = manager.captures.length;
          manager.getStream.mockImplementationOnce(async () => {
            // the call leaves while the capture runs
            call.state.setCallingState(CallingState.LEFT);
            throw new Error('mic busy');
          });

          await expect(manager.setAudioBitrateProfile(music)).rejects.toThrow(
            'mic busy',
          );

          expect(manager.state.audioBitrateProfile).toBe(voice);
          expect(manager.state.status).toBe('disabled');
          expect(manager.captures).toHaveLength(capturesBefore);
        });

        it('music fails when the mic turns on (at join): mic on in voice', async () => {
          await manager.setAudioBitrateProfile(music);
          manager.getStream.mockRejectedValueOnce(new Error('mic busy'));

          await manager.enable();

          expect(manager.state.audioBitrateProfile).toBe(voice);
          expect(manager.state.status).toBe('enabled');
          expect(manager.captures.at(-1)).toBe(voice);
        });

        it('music and then voice fail when the mic turns on: mic off in voice', async () => {
          await manager.setAudioBitrateProfile(music);
          manager.getStream
            .mockRejectedValueOnce(new Error('mic busy'))
            .mockRejectedValueOnce(new Error('still busy'));

          await expect(manager.enable()).rejects.toThrow('mic busy');

          expect(manager.state.audioBitrateProfile).toBe(voice);
          // the mic never turned on, so its status stays unset, not 'enabled'
          expect(manager.state.status).not.toBe('enabled');
        });

        it('music fails when the mic turns on after a newer pick: keeps the newer pick', async () => {
          await manager.setAudioBitrateProfile(music);
          let failCapture: ((error: Error) => void) | undefined;
          manager.getStream.mockImplementationOnce(
            () => new Promise((_, reject) => (failCapture = reject)),
          );

          const turningOn = manager.enable();
          await vi.waitFor(() => expect(failCapture).toBeDefined());
          // picked while the mic turns on: this newer request owns the profile
          const newer = manager.setAudioBitrateProfile(music);
          failCapture!(new Error('mic busy'));

          await expect(turningOn).rejects.toThrow('mic busy');
          // the failed enable() reported its error; the profile switch only saves
          await expect(newer).resolves.toBeUndefined();
          expect(manager.state.audioBitrateProfile).toBe(music);
          expect(manager.captures).not.toContain(voice);
        });

        it('music fails while the user mutes: the mic stays off', async () => {
          await manager.setAudioBitrateProfile(music);
          let failCapture: ((error: Error) => void) | undefined;
          manager.getStream.mockImplementationOnce(
            () => new Promise((_, reject) => (failCapture = reject)),
          );

          const turningOn = manager.enable();
          await vi.waitFor(() => expect(failCapture).toBeDefined());
          const muting = manager.disable();
          failCapture!(new Error('mic busy'));
          await Promise.allSettled([turningOn, muting]);
          await manager.statusChangeSettled().catch(() => {});

          expect(manager.state.status).not.toBe('enabled');
          expect(manager.captures).not.toContain(voice);
        });

        it('screen share audio has no voice fallback', async () => {
          const screenShare = new TestAudioDeviceManager(
            call,
            TrackType.SCREEN_SHARE_AUDIO,
          );
          // saved before join: screen share can't change its profile mid-call
          screenShare.state.setAudioBitrateProfile(music);
          screenShare.getStream.mockRejectedValueOnce(
            new Error('Permission denied'),
          );

          await expect(screenShare.enable()).rejects.toThrow(
            'Permission denied',
          );

          // no second capture prompt, and the profile is left as it was
          expect(screenShare.getStream).toHaveBeenCalledTimes(1);
          expect(screenShare.state.audioBitrateProfile).toBe(music);
        });

        it('voice fails when the mic turns on: mic off, as on main', async () => {
          manager.getStream.mockRejectedValueOnce(new Error('mic busy'));

          await expect(manager.enable()).rejects.toThrow('mic busy');

          expect(manager.state.audioBitrateProfile).toBe(voice);
          // the mic never turned on, so its status stays unset, not 'enabled'
          expect(manager.state.status).not.toBe('enabled');
          expect(manager.getStream).toHaveBeenCalledTimes(1);
        });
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
