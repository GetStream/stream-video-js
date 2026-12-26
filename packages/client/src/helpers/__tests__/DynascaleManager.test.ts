import { VideoApi } from '../../gen/coordinator/video/VideoApi';
import { ApiClient } from '../../coordinator/connection/api-client';
/**
 * @vitest-environment happy-dom
 */

import '../../rtc/__tests__/mocks/webrtc.mocks';

import type { Mock } from 'vitest';
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';
import type { DynascaleManager } from '../DynascaleManager';
import { sharedAudioContext } from '../SharedAudioContext';
import { Call } from '../../Call';
import { StreamClient } from '../../coordinator/connection/client';
import { ClientEventReporter } from '../../reporting';
import { ClientState } from '../../store';
import { getCurrentValue, setCurrentValue } from '../../store/rxUtils';
import { VisibilityState } from '../../types';
import { noopComparator } from '../../sorting';
import { TrackType } from '../../gen/video/sfu/models/models';

vi.mock(import('../browsers'), async (importOriginal) => {
  const module = await importOriginal();
  return {
    ...module,
    isSafari: () => globalThis._isSafari ?? false,
    isIOS: () => globalThis._isIOS ?? false,
    isWebKit: () =>
      globalThis._isWebKit ??
      Boolean(globalThis._isIOS || globalThis._isSafari),
  };
});

describe('DynascaleManager', () => {
  let dynascaleManager: DynascaleManager;
  let call: Call;

  beforeEach(() => {
    const streamClient = new StreamClient('api-key', {
      devicePersistence: { enabled: false },
    });
    call = new Call({
      id: 'id',
      type: 'default',
      streamClient,
      videoApi: new VideoApi(new ApiClient(streamClient)),
      clientEventReporter: new ClientEventReporter({ streamClient }),
      clientState: new ClientState(),
    });
    call.setSortParticipantsBy(noopComparator());
    dynascaleManager = call.dynascaleManager;
  });

  afterEach(async () => {
    await call.leave();
  });

  describe('element binding', () => {
    let videoElement: globalThis.HTMLVideoElement;

    beforeEach(() => {
      // Mock global isSafari to false for testing
      globalThis._isSafari = false;

      dynascaleManager.setUseWebAudio(false);

      videoElement = document.createElement('video');

      // circumvent happy-dom's extensive validation rules
      Object.defineProperties(videoElement, {
        srcObject: { writable: true },
        clientWidth: { writable: true },
        clientHeight: { writable: true },
      });

      // @ts-expect-error private property
      videoElement.clientWidth = 100;
      // @ts-expect-error private property
      videoElement.clientHeight = 100;
    });

    afterAll(() => {
      delete globalThis._isSafari;
      vi.resetModules();
    });

    it('audio: should bind audio element', () => {
      vi.useFakeTimers();
      const audioElement = document.createElement('audio');
      // circumvent happy-dom's MediaStream validation
      Object.defineProperty(audioElement, 'srcObject', { writable: true });
      const play = vi.spyOn(audioElement, 'play').mockResolvedValue();
      audioElement.setSinkId = vi.fn().mockResolvedValue({});

      // @ts-expect-error incomplete data
      call.state.updateOrAddParticipant('session-id', {
        userId: 'user-id',
        sessionId: 'session-id',
        publishedTracks: [],
      });

      // @ts-expect-error incomplete data
      call.state.updateOrAddParticipant('session-id-local', {
        userId: 'user-id-local',
        sessionId: 'session-id-local',
        isLocalParticipant: true,
        publishedTracks: [],
      });

      const cleanup = dynascaleManager.bindAudioElement(
        audioElement,
        'session-id',
        'audioTrack',
      );
      expect(audioElement.autoplay).toBe(true);

      const mediaStream = new MediaStream();
      call.state.updateParticipant('session-id', {
        audioStream: mediaStream,
      });

      vi.runAllTimers();

      expect(play).toHaveBeenCalled();
      expect(audioElement.srcObject).toBe(mediaStream);
      expect(audioElement.volume).toBe(1);
      expect(audioElement.setSinkId).not.toHaveBeenCalled();

      call.speaker.select('different-device-id');
      expect(audioElement.setSinkId).toHaveBeenCalledWith(
        'different-device-id',
      );

      call.speaker.setVolume(0.5);
      expect(audioElement.volume).toBe(0.5);

      call.speaker.setParticipantVolume('session-id', 0.7);
      expect(audioElement.volume).toBe(0.7);

      call.speaker.setParticipantVolume('session-id', undefined);
      expect(audioElement.volume).toBe(0.5);

      cleanup?.();
    });

    it('audio: reloads the element of a remote track that is not played out', async () => {
      vi.useFakeTimers();
      const audioElement = document.createElement('audio');
      Object.defineProperty(audioElement, 'srcObject', { writable: true });
      Object.defineProperty(audioElement, 'paused', { value: false });
      const play = vi.spyOn(audioElement, 'play').mockResolvedValue();

      // @ts-expect-error incomplete data
      call.state.updateOrAddParticipant('session-id', {
        userId: 'user-id',
        sessionId: 'session-id',
        publishedTracks: [],
      });
      const cleanup = dynascaleManager.bindAudioElement(
        audioElement,
        'session-id',
        'audioTrack',
      );
      const mediaStream = new MediaStream();
      vi.mocked(mediaStream.getAudioTracks).mockReturnValue([
        { id: 'track-1' } as MediaStreamTrack,
      ]);
      call.state.updateParticipant('session-id', { audioStream: mediaStream });
      vi.runAllTimers();
      expect(play).toHaveBeenCalledTimes(1);

      dynascaleManager.recoverStalledAudio(['other-track'], true);
      await vi.advanceTimersByTimeAsync(0);
      expect(play).toHaveBeenCalledTimes(1);

      expect(dynascaleManager.hasPlayingAudioElements()).toBe(true);

      Object.defineProperty(document, 'hidden', {
        value: true,
        configurable: true,
      });
      try {
        dynascaleManager.recoverStalledAudio(['track-1'], true);
        await vi.advanceTimersByTimeAsync(0);
        expect(play).toHaveBeenCalledTimes(1);
      } finally {
        Reflect.deleteProperty(document, 'hidden');
      }

      dynascaleManager.recoverStalledAudio(['track-1'], true);
      await vi.advanceTimersByTimeAsync(0);
      // detached until Chromium closed its idle output stream
      expect(audioElement.srcObject).toBeNull();
      expect(play).toHaveBeenCalledTimes(1);

      await vi.advanceTimersByTimeAsync(6000);
      expect(play).toHaveBeenCalledTimes(2);
      expect(audioElement.srcObject).toBe(mediaStream);

      cleanup?.();
      expect(dynascaleManager.hasPlayingAudioElements()).toBe(false);
    });

    /** binds a playing audio element to a participant with one track */
    const bindPlayingAudio = (sessionId: string, trackId: string) => {
      const element = document.createElement('audio');
      Object.defineProperty(element, 'srcObject', { writable: true });
      Object.defineProperty(element, 'paused', { value: false });
      const play = vi.spyOn(element, 'play').mockResolvedValue();
      // @ts-expect-error incomplete data
      call.state.updateOrAddParticipant(sessionId, {
        userId: `user-${sessionId}`,
        sessionId,
        publishedTracks: [],
      });
      const cleanup = dynascaleManager.bindAudioElement(
        element,
        sessionId,
        'audioTrack',
      );
      const stream = new MediaStream();
      vi.mocked(stream.getAudioTracks).mockReturnValue([
        { id: trackId } as MediaStreamTrack,
      ]);
      call.state.updateParticipant(sessionId, { audioStream: stream });
      return { element, play, stream, cleanup };
    };

    it('audio: reloads only the stalled element while other tracks still play', async () => {
      vi.useFakeTimers();
      const a = bindPlayingAudio('session-a', 'track-a');
      const b = bindPlayingAudio('session-b', 'track-b');
      vi.runAllTimers();

      // track-b still plays, so the output works: only track-a is reloaded
      dynascaleManager.recoverStalledAudio(['track-a'], false);
      await vi.advanceTimersByTimeAsync(0);
      expect(a.element.srcObject).toBe(a.stream);
      expect(a.play).toHaveBeenCalledTimes(2);
      expect(b.element.srcObject).toBe(b.stream);
      expect(b.play).toHaveBeenCalledTimes(1);

      a.cleanup?.();
      b.cleanup?.();
    });

    it('audio: detaches every remote audio element when no track plays', async () => {
      vi.useFakeTimers();
      const a = bindPlayingAudio('session-a', 'track-a');
      const b = bindPlayingAudio('session-b', 'track-b');
      vi.runAllTimers();

      // nothing plays, so the shared output is dead: both get detached, even
      // though only track-a is reported (track-b's sender may be muted)
      dynascaleManager.recoverStalledAudio(['track-a'], true);
      await vi.advanceTimersByTimeAsync(0);
      expect(a.element.srcObject).toBeNull();
      expect(b.element.srcObject).toBeNull();

      await vi.advanceTimersByTimeAsync(6000);
      expect(a.element.srcObject).toBe(a.stream);
      expect(b.element.srcObject).toBe(b.stream);
      expect(a.play).toHaveBeenCalledTimes(2);
      expect(b.play).toHaveBeenCalledTimes(2);

      a.cleanup?.();
      b.cleanup?.();
    });

    it('audio: releases the output even for an element in its own reload backoff', async () => {
      vi.useFakeTimers();
      const a = bindPlayingAudio('session-a', 'track-a');
      const b = bindPlayingAudio('session-b', 'track-b');
      vi.runAllTimers();

      // a quick reload of track-a puts its element in backoff
      dynascaleManager.recoverStalledAudio(['track-a'], false);
      await vi.advanceTimersByTimeAsync(0);
      expect(a.play).toHaveBeenCalledTimes(2);

      // then the whole output dies: track-a's element is detached anyway
      dynascaleManager.recoverStalledAudio(['track-a', 'track-b'], true);
      await vi.advanceTimersByTimeAsync(0);
      expect(a.element.srcObject).toBeNull();
      expect(b.element.srcObject).toBeNull();

      await vi.advanceTimersByTimeAsync(6000);
      expect(a.element.srcObject).toBe(a.stream);
      expect(b.element.srcObject).toBe(b.stream);

      a.cleanup?.();
      b.cleanup?.();
    });

    it('audio: keeps sources bound during an output release', async () => {
      vi.useFakeTimers();
      const a = bindPlayingAudio('session-a', 'track-a');
      const b = bindPlayingAudio('session-b', 'track-b');
      vi.runAllTimers();

      dynascaleManager.recoverStalledAudio(['track-a'], true);
      await vi.advanceTimersByTimeAsync(0);

      // a participant joins, track-a is replaced, and b's element is unbound:
      // the binding attaches the new sources right away
      const c = bindPlayingAudio('session-c', 'track-c');
      const replacement = new MediaStream();
      call.state.updateParticipant('session-a', { audioStream: replacement });
      b.cleanup?.();
      await vi.advanceTimersByTimeAsync(0);
      expect(c.element.srcObject).toBe(c.stream);
      expect(c.play).toHaveBeenCalledTimes(1);
      expect(a.element.srcObject).toBe(replacement);

      // the end of the release doesn't bring the old sources back
      await vi.advanceTimersByTimeAsync(6000);
      expect(a.element.srcObject).toBe(replacement);
      expect(b.element.srcObject).toBeNull();
      expect(b.play).toHaveBeenCalledTimes(1);
      expect(c.play).toHaveBeenCalledTimes(1);

      a.cleanup?.();
      c.cleanup?.();
    });

    it('audio: waits 10 s between two output releases', async () => {
      vi.useFakeTimers();
      const a = bindPlayingAudio('session-a', 'track-a');
      vi.runAllTimers();
      const releaseOutput = async () => {
        dynascaleManager.recoverStalledAudio(['track-a'], true);
        await vi.advanceTimersByTimeAsync(0);
        const released = a.element.srcObject === null;
        await vi.advanceTimersByTimeAsync(6000);
        return released;
      };

      expect(await releaseOutput()).toBe(true); // t=0, next one from 10 s
      expect(await releaseOutput()).toBe(false); // t=6 s, too soon
      expect(await releaseOutput()).toBe(true); // t=12 s
      expect(await releaseOutput()).toBe(false); // t=18 s, too soon
      expect(await releaseOutput()).toBe(true); // t=24 s, keeps retrying

      a.cleanup?.();
    });

    it('audio: resets the sinkId to the default output when the speaker is deselected', () => {
      vi.useFakeTimers();
      const audioElement = document.createElement('audio');
      Object.defineProperty(audioElement, 'srcObject', { writable: true });
      vi.spyOn(audioElement, 'play').mockResolvedValue();
      let sinkId = '';
      Object.defineProperty(audioElement, 'sinkId', { get: () => sinkId });
      audioElement.setSinkId = vi.fn(async (id: string) => {
        sinkId = id;
      });

      // @ts-expect-error incomplete data
      call.state.updateOrAddParticipant('session-id', {
        userId: 'user-id',
        sessionId: 'session-id',
        publishedTracks: [],
      });

      const cleanup = dynascaleManager.bindAudioElement(
        audioElement,
        'session-id',
        'audioTrack',
      );
      call.state.updateParticipant('session-id', {
        audioStream: new MediaStream(),
      });
      vi.runAllTimers();
      // already on the default output, nothing to reset
      expect(audioElement.setSinkId).not.toHaveBeenCalled();

      call.speaker.select('headset-id');
      expect(audioElement.setSinkId).toHaveBeenLastCalledWith('headset-id');

      // what SpeakerManager selects when the chosen device disconnects
      call.speaker.select('');
      expect(audioElement.setSinkId).toHaveBeenLastCalledWith('');
      expect(audioElement.setSinkId).toHaveBeenCalledTimes(2);

      cleanup?.();
    });

    it('audio: tracks the blocked session and clears it once the element plays', async () => {
      vi.useFakeTimers();
      let cleanup: ReturnType<typeof dynascaleManager.bindAudioElement>;
      try {
        const audioElement = document.createElement('audio');
        Object.defineProperty(audioElement, 'srcObject', { writable: true });
        vi.spyOn(audioElement, 'play').mockRejectedValue(
          new DOMException('', 'NotAllowedError'),
        );

        // @ts-expect-error incomplete data
        call.state.updateOrAddParticipant('session-id', {
          userId: 'user-id',
          sessionId: 'session-id',
          publishedTracks: [],
        });

        cleanup = dynascaleManager.bindAudioElement(
          audioElement,
          'session-id',
          'audioTrack',
        );

        call.state.updateParticipant('session-id', {
          audioStream: new MediaStream(),
        });
        await vi.advanceTimersByTimeAsync(0); // flush the rejected play()

        expect(call.blockedAudioTracker.isBlocked(audioElement)).toBe(true);
        expect(
          getCurrentValue(call.blockedAudioTracker.blockedSessionIds$),
        ).toEqual(['session-id']);

        // Safari fires `playing` on an element whose play() was rejected
        Object.defineProperty(audioElement, 'paused', {
          value: true,
          writable: true,
        });
        audioElement.dispatchEvent(new Event('playing'));
        expect(call.blockedAudioTracker.isBlocked(audioElement)).toBe(true);

        // @ts-expect-error read-only property
        audioElement.paused = false;
        audioElement.dispatchEvent(new Event('playing'));

        expect(call.blockedAudioTracker.isBlocked(audioElement)).toBe(false);
        expect(
          getCurrentValue(call.blockedAudioTracker.blockedSessionIds$),
        ).toEqual([]);
      } finally {
        cleanup?.();
        vi.useRealTimers();
      }
    });

    it('audio: retries playback of a paused element when the track is republished', async () => {
      vi.useFakeTimers();
      let cleanup: ReturnType<typeof dynascaleManager.bindAudioElement>;
      try {
        const audioElement = document.createElement('audio');
        Object.defineProperty(audioElement, 'srcObject', { writable: true });
        const play = vi
          .spyOn(audioElement, 'play')
          .mockRejectedValue(new DOMException('', 'NotAllowedError'));

        // @ts-expect-error incomplete data
        call.state.updateOrAddParticipant('session-id', {
          userId: 'user-id',
          sessionId: 'session-id',
          publishedTracks: [TrackType.AUDIO],
          audioStream: new MediaStream(),
        });

        cleanup = dynascaleManager.bindAudioElement(
          audioElement,
          'session-id',
          'audioTrack',
        );
        await vi.advanceTimersByTimeAsync(0);
        expect(play).toHaveBeenCalledTimes(1);
        expect(call.blockedAudioTracker.isBlocked(audioElement)).toBe(true);

        call.state.updateParticipant('session-id', { publishedTracks: [] });
        await vi.advanceTimersByTimeAsync(0);
        expect(play).toHaveBeenCalledTimes(1);

        play.mockResolvedValue();
        call.state.updateParticipant('session-id', {
          publishedTracks: [TrackType.AUDIO],
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(play).toHaveBeenCalledTimes(2);
      } finally {
        cleanup?.();
        vi.useRealTimers();
      }
    });

    it('audio: does not retry playback of a playing element when the track is republished', async () => {
      vi.useFakeTimers();
      let cleanup: ReturnType<typeof dynascaleManager.bindAudioElement>;
      try {
        const audioElement = document.createElement('audio');
        Object.defineProperties(audioElement, {
          srcObject: { writable: true },
          paused: { value: false },
        });
        const play = vi.spyOn(audioElement, 'play').mockResolvedValue();

        // @ts-expect-error incomplete data
        call.state.updateOrAddParticipant('session-id', {
          userId: 'user-id',
          sessionId: 'session-id',
          publishedTracks: [TrackType.AUDIO],
          audioStream: new MediaStream(),
        });

        cleanup = dynascaleManager.bindAudioElement(
          audioElement,
          'session-id',
          'audioTrack',
        );
        await vi.advanceTimersByTimeAsync(0);
        expect(play).toHaveBeenCalledTimes(1);

        call.state.updateParticipant('session-id', { publishedTracks: [] });
        call.state.updateParticipant('session-id', {
          publishedTracks: [TrackType.AUDIO],
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(play).toHaveBeenCalledTimes(1);
      } finally {
        cleanup?.();
        vi.useRealTimers();
      }
    });

    it('audio: Safari should use AudioContext for audio playback', () => {
      globalThis._isSafari = true;
      dynascaleManager.setUseWebAudio(true); // enabled by default on Safari
      Object.defineProperty(call.speaker.state, 'isDeviceSelectionSupported', {
        value: false,
      });

      vi.useFakeTimers();
      const audioElement = document.createElement('audio');
      // circumvent happy-dom's MediaStream validation
      Object.defineProperty(audioElement, 'srcObject', { writable: true });
      const play = vi.spyOn(audioElement, 'play').mockResolvedValue();
      audioElement.setSinkId = vi.fn().mockResolvedValue({});

      // @ts-expect-error incomplete data
      call.state.updateOrAddParticipant('session-id', {
        userId: 'user-id',
        sessionId: 'session-id',
        publishedTracks: [],
      });

      // @ts-expect-error incomplete data
      call.state.updateOrAddParticipant('session-id-local', {
        userId: 'user-id-local',
        sessionId: 'session-id-local',
        isLocalParticipant: true,
        publishedTracks: [],
      });

      const cleanup = dynascaleManager.bindAudioElement(
        audioElement,
        'session-id',
        'audioTrack',
      );
      expect(audioElement.autoplay).toBe(true);

      const mediaStream = new MediaStream();
      call.state.updateParticipant('session-id', { audioStream: mediaStream });

      vi.runOnlyPendingTimers();

      expect(play).not.toHaveBeenCalled();
      expect(audioElement.srcObject).toBe(mediaStream);
      expect(audioElement.volume).toBe(1);
      expect(audioElement.setSinkId).not.toHaveBeenCalled();
      expect(audioElement.muted).toBe(true);

      // @ts-expect-error private property
      const audioContext = dynascaleManager.audioContextLease?.context;
      expect(audioContext).toBeDefined();
      expect(audioContext.resume).toHaveBeenCalled();
      expect(audioContext.state).toBe('running');
      expect(audioContext.createMediaStreamSource).toHaveBeenCalledWith(
        mediaStream,
      );
      expect(audioContext.createGain).toHaveBeenCalled();
      expect(audioContext.resume).toHaveBeenCalled();

      const sourceNode = (
        audioContext.createMediaStreamSource as Mock<
          AudioContext['createMediaStreamSource']
        >
      ).mock.results[0].value;

      const gainNode = (
        audioContext.createGain as Mock<AudioContext['createGain']>
      ).mock.results[0].value;

      expect(sourceNode.connect).toHaveBeenCalledWith(gainNode);
      expect(gainNode.connect).toHaveBeenCalledWith(audioContext.destination);

      call.speaker.select('different-device-id');
      expect(audioElement.setSinkId).not.toHaveBeenCalled();
      // @ts-expect-error sinkId isn't available in the TS definition
      expect(audioContext.sinkId).not.toBe('different-device-id');

      call.speaker.setVolume(0.5);
      expect(audioElement.volume).toBe(0.5);
      expect(gainNode.gain.value).toBe(0.5);

      call.speaker.setParticipantVolume('session-id', 0.7);
      expect(audioElement.volume).toBe(0.7);
      expect(gainNode.gain.value).toBe(0.7);

      call.speaker.setParticipantVolume('session-id', undefined);
      expect(audioElement.volume).toBe(0.5);
      expect(gainNode.gain.value).toBe(0.5);

      cleanup?.();
    });

    it('audio: should bind screenShare audio element', () => {
      vi.useFakeTimers();
      const audioElement = document.createElement('audio');
      // circumvent happy-dom's MediaStream validation
      Object.defineProperty(audioElement, 'srcObject', { writable: true });
      const play = vi.spyOn(audioElement, 'play').mockResolvedValue();

      // @ts-expect-error incomplete data
      call.state.updateOrAddParticipant('session-id', {
        userId: 'user-id',
        sessionId: 'session-id',
        publishedTracks: [TrackType.SCREEN_SHARE_AUDIO],
      });

      const cleanup = dynascaleManager.bindAudioElement(
        audioElement,
        'session-id',
        'screenShareAudioTrack',
      );
      expect(audioElement.autoplay).toBe(true);

      const audioMediaStream = new MediaStream();
      const screenShareAudioMediaStream = new MediaStream();
      call.state.updateParticipant('session-id', {
        audioStream: audioMediaStream,
        screenShareAudioStream: screenShareAudioMediaStream,
      });

      vi.runAllTimers();

      expect(play).toHaveBeenCalled();
      expect(audioElement.srcObject).toBe(screenShareAudioMediaStream);

      cleanup?.();
    });

    it('video: should update subscription when track becomes available', () => {
      const updateSubscription = vi.spyOn(
        call.state,
        'updateParticipantTracks',
      );

      // @ts-expect-error incomplete data
      call.state.updateOrAddParticipant('session-id', {
        userId: 'user-id',
        sessionId: 'session-id',
        publishedTracks: [],
      });

      const cleanup = dynascaleManager.bindVideoElement(
        videoElement,
        'session-id',
        'videoTrack',
      );

      expect(videoElement.autoplay).toBe(true);
      expect(videoElement.muted).toBe(true);
      expect(videoElement.playsInline).toBe(true);

      expect(updateSubscription).toHaveBeenCalledWith('videoTrack', {
        'session-id': { dimension: undefined },
      });

      call.state.updateParticipant('session-id', {
        publishedTracks: [TrackType.VIDEO],
      });

      expect(updateSubscription).toHaveBeenCalledWith('videoTrack', {
        'session-id': {
          dimension: {
            width: videoElement.clientWidth,
            height: videoElement.clientHeight,
          },
        },
      });

      call.state.updateParticipant('session-id', {
        publishedTracks: [TrackType.VIDEO],
      });

      expect(updateSubscription).toHaveBeenCalledWith('videoTrack', {
        'session-id': { dimension: undefined },
      });

      cleanup?.();

      expect(updateSubscription).toHaveBeenLastCalledWith('videoTrack', {
        'session-id': { dimension: undefined },
      });
    });

    it('video: should play video when track becomes available', () => {
      vi.useFakeTimers();

      const updateSubscription = vi.spyOn(
        call.state,
        'updateParticipantTracks',
      );

      // @ts-expect-error incomplete data
      call.state.updateOrAddParticipant('session-id', {
        userId: 'user-id',
        sessionId: 'session-id',
        publishedTracks: [],
      });

      const cleanup = dynascaleManager.bindVideoElement(
        videoElement,
        'session-id',
        'videoTrack',
      );

      const mediaStream = new MediaStream();
      call.state.updateParticipant('session-id', {
        publishedTracks: [TrackType.VIDEO],
        videoStream: mediaStream,
      });

      vi.runAllTimers();

      expect(updateSubscription).toHaveBeenCalledWith('videoTrack', {
        'session-id': {
          dimension: {
            width: videoElement.clientWidth,
            height: videoElement.clientHeight,
          },
        },
      });

      expect(videoElement.srcObject).toBe(mediaStream);

      expect(cleanup).toBeDefined();
      cleanup?.();

      expect(updateSubscription).toHaveBeenLastCalledWith('videoTrack', {
        'session-id': { dimension: undefined },
      });
    });

    it('video: Safari should force play video when track becomes available', () => {
      globalThis._isSafari = true;

      vi.useFakeTimers();
      const updateSubscription = vi.spyOn(
        call.state,
        'updateParticipantTracks',
      );
      const play = vi.spyOn(videoElement, 'play').mockResolvedValue();

      // @ts-expect-error incomplete data
      call.state.updateOrAddParticipant('session-id', {
        userId: 'user-id',
        sessionId: 'session-id',
        publishedTracks: [],
      });

      const cleanup = dynascaleManager.bindVideoElement(
        videoElement,
        'session-id',
        'videoTrack',
      );

      const mediaStream = new MediaStream();
      call.state.updateParticipant('session-id', {
        publishedTracks: [TrackType.VIDEO],
        videoStream: mediaStream,
      });

      vi.runAllTimers();

      expect(updateSubscription).toHaveBeenCalledWith('videoTrack', {
        'session-id': {
          dimension: {
            width: videoElement.clientWidth,
            height: videoElement.clientHeight,
          },
        },
      });

      expect(play).toHaveBeenCalledOnce();
      expect(videoElement.srcObject).toBe(mediaStream);

      expect(cleanup).toBeDefined();
      cleanup?.();

      expect(updateSubscription).toHaveBeenLastCalledWith('videoTrack', {
        'session-id': { dimension: undefined },
      });
    });

    it('video: a WKWebView (WebKit without the Safari UA token) also forces play', () => {
      // An iOS WKWebView's user agent has no "Safari" token, so isSafari()
      // is false there, while isWebKit() is true.
      globalThis._isSafari = false;
      globalThis._isWebKit = true;
      try {
        vi.useFakeTimers();
        const play = vi.spyOn(videoElement, 'play').mockResolvedValue();

        // @ts-expect-error incomplete data
        call.state.updateOrAddParticipant('session-id', {
          userId: 'user-id',
          sessionId: 'session-id',
          publishedTracks: [],
        });

        const cleanup = dynascaleManager.bindVideoElement(
          videoElement,
          'session-id',
          'videoTrack',
        );

        const mediaStream = new MediaStream();
        call.state.updateParticipant('session-id', {
          publishedTracks: [TrackType.VIDEO],
          videoStream: mediaStream,
        });

        vi.runAllTimers();

        expect(play).toHaveBeenCalledOnce();
        expect(videoElement.srcObject).toBe(mediaStream);

        cleanup?.();
      } finally {
        globalThis._isWebKit = undefined;
      }
    });

    it('video: releases the stream when the element is unbound', () => {
      vi.useFakeTimers();

      const mediaStream = new MediaStream();
      // @ts-expect-error incomplete data
      call.state.updateOrAddParticipant('session-id', {
        userId: 'user-id',
        sessionId: 'session-id',
        publishedTracks: [TrackType.VIDEO],
        videoStream: mediaStream,
      });

      const cleanup = dynascaleManager.bindVideoElement(
        videoElement,
        'session-id',
        'videoTrack',
      );
      vi.runAllTimers();
      expect(videoElement.srcObject).toBe(mediaStream);

      cleanup?.();

      expect(videoElement.srcObject).toBeNull();
    });

    it('video: Safari does not re-attach the stream after the element is unbound', () => {
      globalThis._isSafari = true;
      vi.useFakeTimers();
      const play = vi.spyOn(videoElement, 'play').mockResolvedValue();

      // @ts-expect-error incomplete data
      call.state.updateOrAddParticipant('session-id', {
        userId: 'user-id',
        sessionId: 'session-id',
        publishedTracks: [TrackType.VIDEO],
        videoStream: new MediaStream(),
      });

      const cleanup = dynascaleManager.bindVideoElement(
        videoElement,
        'session-id',
        'videoTrack',
      );
      cleanup?.();
      vi.runAllTimers();

      expect(videoElement.srcObject).toBeNull();
      expect(play).not.toHaveBeenCalled();
    });

    it('video: should update subscription when element becomes visible', () => {
      // @ts-expect-error incomplete data
      call.state.updateOrAddParticipant('session-id', {
        userId: 'user-id',
        sessionId: 'session-id',
        publishedTracks: [],
        viewportVisibilityState: {
          videoTrack: VisibilityState.UNKNOWN,
          screenShareTrack: VisibilityState.UNKNOWN,
        },
      });

      const updateSubscription = vi.spyOn(
        call.state,
        'updateParticipantTracks',
      );

      const cleanup = dynascaleManager.bindVideoElement(
        videoElement,
        'session-id',
        'videoTrack',
      );

      expect(updateSubscription).toHaveBeenCalledWith('videoTrack', {
        'session-id': { dimension: undefined },
      });

      call.state.updateParticipant('session-id', {
        viewportVisibilityState: {
          videoTrack: VisibilityState.VISIBLE,
          screenShareTrack: VisibilityState.UNKNOWN,
        },
      });

      expect(updateSubscription).toHaveBeenCalledWith('videoTrack', {
        'session-id': {
          dimension: {
            width: videoElement.clientWidth,
            height: videoElement.clientHeight,
          },
        },
      });

      call.state.updateParticipant('session-id', {
        viewportVisibilityState: {
          videoTrack: VisibilityState.INVISIBLE,
          screenShareTrack: VisibilityState.UNKNOWN,
        },
      });

      expect(updateSubscription).toHaveBeenCalledWith('videoTrack', {
        'session-id': { dimension: undefined },
      });

      call.state.updateParticipant('session-id', {
        viewportVisibilityState: {
          videoTrack: VisibilityState.UNKNOWN,
          screenShareTrack: VisibilityState.UNKNOWN,
        },
      });

      expect(updateSubscription).toHaveBeenCalledWith('videoTrack', {
        'session-id': {
          dimension: {
            width: videoElement.clientWidth,
            height: videoElement.clientHeight,
          },
        },
      });

      cleanup?.();

      expect(updateSubscription).toHaveBeenLastCalledWith('videoTrack', {
        'session-id': { dimension: undefined },
      });
    });

    it('video: should update subscription when element resizes', () => {
      // @ts-expect-error incomplete data
      call.state.updateOrAddParticipant('session-id', {
        userId: 'user-id',
        sessionId: 'session-id',
        publishedTracks: [TrackType.VIDEO],
        viewportVisibilityState: {
          videoTrack: VisibilityState.VISIBLE,
          screenShareTrack: VisibilityState.UNKNOWN,
        },
      });

      const updateSubscription = vi.spyOn(
        call.state,
        'updateParticipantTracks',
      );

      let resizeObserverCallback: ResizeObserverCallback | undefined =
        undefined;
      window.ResizeObserver = class ResizeObserver {
        observe = vi.fn().mockImplementation(() => {
          // @ts-expect-error simulate initial trigger
          resizeObserverCallback();
        });
        unobserve = vi.fn();
        disconnect = vi.fn();

        constructor(callback: ResizeObserverCallback) {
          resizeObserverCallback = callback;
        }
      };

      const cleanup = dynascaleManager.bindVideoElement(
        videoElement,
        'session-id',
        'videoTrack',
      );

      expect(updateSubscription).toHaveBeenCalledWith('videoTrack', {
        'session-id': {
          dimension: {
            width: videoElement.clientWidth,
            height: videoElement.clientHeight,
          },
        },
      });

      // @ts-expect-error simulate resize
      videoElement.clientHeight = 101;
      // @ts-expect-error simulate resize
      videoElement.clientWidth = 101;

      // @ts-expect-error simulate resize
      resizeObserverCallback();

      expect(updateSubscription).toHaveBeenCalledWith('videoTrack', {
        'session-id': { dimension: { width: 101, height: 101 } },
      });

      cleanup?.();

      expect(updateSubscription).toHaveBeenLastCalledWith('videoTrack', {
        'session-id': { dimension: undefined },
      });
    });

    it('audio: marks element blocked on NotAllowedError', async () => {
      vi.useFakeTimers();
      const audioElement = document.createElement('audio');
      Object.defineProperty(audioElement, 'srcObject', { writable: true });
      vi.spyOn(audioElement, 'play').mockRejectedValue(
        new DOMException('', 'NotAllowedError'),
      );

      // @ts-expect-error incomplete data
      call.state.updateOrAddParticipant('session-id', {
        userId: 'user-id',
        sessionId: 'session-id',
        publishedTracks: [],
      });

      const cleanup = call.bindAudioElement(
        audioElement,
        'session-id',
        'audioTrack',
      );

      const mediaStream = new MediaStream();
      call.state.updateParticipant('session-id', {
        audioStream: mediaStream,
      });

      vi.runAllTimers();
      await vi.advanceTimersByTimeAsync(0);

      expect(getCurrentValue(call.blockedAudioTracker.autoplayBlocked$)).toBe(
        true,
      );

      cleanup?.();
    });

    it('audio: unmarks blocked element on cleanup', async () => {
      vi.useFakeTimers();
      const audioElement = document.createElement('audio');
      Object.defineProperty(audioElement, 'srcObject', { writable: true });
      vi.spyOn(audioElement, 'play').mockRejectedValue(
        new DOMException('', 'NotAllowedError'),
      );

      // @ts-expect-error incomplete data
      call.state.updateOrAddParticipant('session-id', {
        userId: 'user-id',
        sessionId: 'session-id',
        publishedTracks: [],
      });

      const cleanup = call.bindAudioElement(
        audioElement,
        'session-id',
        'audioTrack',
      );

      call.state.updateParticipant('session-id', {
        audioStream: new MediaStream(),
      });

      vi.runAllTimers();
      await vi.advanceTimersByTimeAsync(0);

      expect(getCurrentValue(call.blockedAudioTracker.autoplayBlocked$)).toBe(
        true,
      );

      cleanup?.();

      expect(getCurrentValue(call.blockedAudioTracker.autoplayBlocked$)).toBe(
        false,
      );
    });

    it('audio: unmarks blocked element when the audio stream is removed', async () => {
      vi.useFakeTimers();
      const audioElement = document.createElement('audio');
      Object.defineProperty(audioElement, 'srcObject', { writable: true });
      vi.spyOn(audioElement, 'play').mockRejectedValue(
        new DOMException('', 'NotAllowedError'),
      );

      // @ts-expect-error incomplete data
      call.state.updateOrAddParticipant('session-id', {
        userId: 'user-id',
        sessionId: 'session-id',
        publishedTracks: [],
      });

      const cleanup = call.bindAudioElement(
        audioElement,
        'session-id',
        'audioTrack',
      );

      call.state.updateParticipant('session-id', {
        audioStream: new MediaStream(),
      });

      vi.runAllTimers();
      await vi.advanceTimersByTimeAsync(0);

      expect(getCurrentValue(call.blockedAudioTracker.autoplayBlocked$)).toBe(
        true,
      );

      call.state.updateParticipant('session-id', { audioStream: undefined });

      vi.runAllTimers();
      await vi.advanceTimersByTimeAsync(0);

      expect(audioElement.srcObject).toBeNull();
      expect(getCurrentValue(call.blockedAudioTracker.autoplayBlocked$)).toBe(
        false,
      );

      cleanup?.();
    });

    describe('video: play on user gesture', () => {
      const bindPausedVideoElement = () => {
        Object.defineProperties(videoElement, {
          paused: { writable: true, configurable: true },
          readyState: { writable: true, configurable: true },
        });
        // @ts-expect-error simulate paused, ready-to-play element
        videoElement.paused = true;
        // @ts-expect-error simulate paused, ready-to-play element
        videoElement.readyState = 4;
        const play = vi.spyOn(videoElement, 'play');

        // @ts-expect-error incomplete data
        call.state.updateOrAddParticipant('session-id', {
          userId: 'user-id',
          sessionId: 'session-id',
          publishedTracks: [TrackType.VIDEO],
        });
        const cleanup = dynascaleManager.bindVideoElement(
          videoElement,
          'session-id',
          'videoTrack',
        );
        call.state.updateParticipant('session-id', {
          videoStream: new MediaStream(),
        });
        vi.runAllTimers();
        return { play, cleanup };
      };

      beforeEach(() => {
        vi.useFakeTimers();
        globalThis._isIOS = true;
      });

      afterEach(() => {
        dynascaleManager.releaseAudioPlaybackUnlock();
        globalThis._isIOS = undefined;
      });

      it('plays a paused video', async () => {
        const { play, cleanup } = bindPausedVideoElement();
        play.mockResolvedValue();
        dynascaleManager.keepAudioPlaybackUnlocked();
        videoElement.dispatchEvent(new Event('pause'));
        await vi.advanceTimersByTimeAsync(6000);
        const callsBeforeGesture = play.mock.calls.length;

        document.body.dispatchEvent(new Event('touchend', { bubbles: true }));

        expect(play.mock.calls.length).toBe(callsBeforeGesture + 1);
        cleanup?.();
      });

      it('leaves a playing video alone', async () => {
        const { play, cleanup } = bindPausedVideoElement();
        play.mockResolvedValue();
        dynascaleManager.keepAudioPlaybackUnlocked();
        await vi.advanceTimersByTimeAsync(6000);
        // @ts-expect-error simulate a playing element
        videoElement.paused = false;
        const callsWhilePlaying = play.mock.calls.length;

        document.body.dispatchEvent(new Event('touchend', { bubbles: true }));

        expect(play.mock.calls.length).toBe(callsWhilePlaying);
        cleanup?.();
      });
    });

    it('video: watchdog re-plays element after a pause event', async () => {
      vi.useFakeTimers();
      Object.defineProperties(videoElement, {
        paused: { writable: true, configurable: true },
        readyState: { writable: true, configurable: true },
      });
      // @ts-expect-error simulate paused, ready-to-play element
      videoElement.paused = true;
      // @ts-expect-error simulate paused, ready-to-play element
      videoElement.readyState = 4;
      const play = vi.spyOn(videoElement, 'play').mockResolvedValue();

      // @ts-expect-error incomplete data
      call.state.updateOrAddParticipant('session-id', {
        userId: 'user-id',
        sessionId: 'session-id',
        publishedTracks: [TrackType.VIDEO],
      });

      const cleanup = dynascaleManager.bindVideoElement(
        videoElement,
        'session-id',
        'videoTrack',
      );

      const mediaStream = new MediaStream();
      call.state.updateParticipant('session-id', {
        videoStream: mediaStream,
      });
      vi.runAllTimers();

      const callsBeforePause = play.mock.calls.length;
      videoElement.dispatchEvent(new Event('pause'));
      await vi.advanceTimersByTimeAsync(0);

      expect(play.mock.calls.length).toBeGreaterThan(callsBeforePause);

      cleanup?.();
    });

    it('video: on iOS, waits for the page to be visible again before re-playing', async () => {
      vi.useFakeTimers();
      globalThis._isIOS = true;
      const setHidden = (hidden: boolean) => {
        Object.defineProperty(document, 'hidden', {
          configurable: true,
          get: () => hidden,
        });
        document.dispatchEvent(new Event('visibilitychange'));
      };
      try {
        Object.defineProperties(videoElement, {
          paused: { writable: true, configurable: true },
          readyState: { writable: true, configurable: true },
        });
        // @ts-expect-error simulate paused, ready-to-play element
        videoElement.paused = true;
        // @ts-expect-error simulate paused, ready-to-play element
        videoElement.readyState = 4;
        const play = vi.spyOn(videoElement, 'play').mockResolvedValue();

        // @ts-expect-error incomplete data
        call.state.updateOrAddParticipant('session-id', {
          userId: 'user-id',
          sessionId: 'session-id',
          publishedTracks: [TrackType.VIDEO],
        });
        const cleanup = dynascaleManager.bindVideoElement(
          videoElement,
          'session-id',
          'videoTrack',
        );
        call.state.updateParticipant('session-id', {
          videoStream: new MediaStream(),
        });
        vi.runAllTimers();

        setHidden(true);
        const callsWhileHidden = play.mock.calls.length;
        videoElement.dispatchEvent(new Event('pause'));
        await vi.advanceTimersByTimeAsync(5000);
        expect(play.mock.calls.length).toBe(callsWhileHidden);

        setHidden(false);
        await vi.advanceTimersByTimeAsync(1000);
        expect(play.mock.calls.length).toBe(callsWhileHidden + 1);

        cleanup?.();
      } finally {
        globalThis._isIOS = undefined;
        // @ts-expect-error restore the prototype getter
        delete document.hidden;
      }
    });

    it('audio: watchdog re-plays element after pause when useWebAudio is false', async () => {
      vi.useFakeTimers();
      const audioElement = document.createElement('audio');
      Object.defineProperties(audioElement, {
        srcObject: { writable: true },
        paused: { writable: true, configurable: true },
        readyState: { writable: true, configurable: true },
      });
      // @ts-expect-error simulate paused, ready-to-play element
      audioElement.paused = true;
      // @ts-expect-error simulate paused, ready-to-play element
      audioElement.readyState = 4;
      const play = vi.spyOn(audioElement, 'play').mockResolvedValue();

      // @ts-expect-error incomplete data
      call.state.updateOrAddParticipant('session-id', {
        userId: 'user-id',
        sessionId: 'session-id',
        publishedTracks: [],
      });

      const cleanup = dynascaleManager.bindAudioElement(
        audioElement,
        'session-id',
        'audioTrack',
      );

      call.state.updateParticipant('session-id', {
        audioStream: new MediaStream(),
      });
      vi.runAllTimers();

      const callsBeforePause = play.mock.calls.length;
      audioElement.dispatchEvent(new Event('pause'));
      await vi.advanceTimersByTimeAsync(0);

      expect(play.mock.calls.length).toBeGreaterThan(callsBeforePause);

      cleanup?.();
    });

    describe('audio: playback recovery', () => {
      const bindPausedAudioElement = (
        opts: { blockedByAutoplay?: boolean; sessionId?: string } = {},
      ) => {
        const sessionId = opts.sessionId ?? 'session-id';
        const audioElement = document.createElement('audio');
        Object.defineProperties(audioElement, {
          srcObject: { writable: true },
          paused: { writable: true, configurable: true },
          readyState: { writable: true, configurable: true },
        });
        // @ts-expect-error simulate paused, ready-to-play element
        audioElement.paused = true;
        // @ts-expect-error simulate paused, ready-to-play element
        audioElement.readyState = 4;
        const play = vi.spyOn(audioElement, 'play');
        if (opts.blockedByAutoplay) {
          play.mockRejectedValue(new DOMException('', 'NotAllowedError'));
        }

        // @ts-expect-error incomplete data
        call.state.updateOrAddParticipant(sessionId, {
          userId: `user-${sessionId}`,
          sessionId,
          publishedTracks: [],
        });
        const cleanup = dynascaleManager.bindAudioElement(
          audioElement,
          sessionId,
          'audioTrack',
        );
        call.state.updateParticipant(sessionId, {
          audioStream: new MediaStream(),
        });
        vi.runAllTimers();
        return { audioElement, play, cleanup };
      };

      const setVisibility = (state: DocumentVisibilityState) => {
        Object.defineProperty(document, 'visibilityState', {
          configurable: true,
          get: () => state,
        });
        Object.defineProperty(document, 'hidden', {
          configurable: true,
          get: () => state === 'hidden',
        });
        document.dispatchEvent(new Event('visibilitychange'));
      };

      afterEach(() => {
        // @ts-expect-error restore the prototype getters
        delete document.visibilityState;
        // @ts-expect-error restore the prototype getters
        delete document.hidden;
      });

      it('marks the element as blocked once recovery gives up', async () => {
        vi.useFakeTimers();
        setVisibility('visible');
        const { audioElement, play, cleanup } = bindPausedAudioElement();
        play.mockRejectedValue(new Error('playback failed'));
        await vi.advanceTimersByTimeAsync(0);
        expect(call.blockedAudioTracker.isBlocked(audioElement)).toBe(false);

        audioElement.dispatchEvent(new Event('pause'));
        for (let i = 0; i < 20; i++) {
          await vi.advanceTimersByTimeAsync(6000);
        }

        expect(call.blockedAudioTracker.isBlocked(audioElement)).toBe(true);
        expect(
          getCurrentValue(call.blockedAudioTracker.blockedSessionIds$),
        ).toEqual(['session-id']);

        cleanup?.();
      });

      it('keeps retrying when the first re-armed attempt after a give-up fails', async () => {
        vi.useFakeTimers();
        setVisibility('visible');
        const { audioElement, play, cleanup } = bindPausedAudioElement();
        play.mockRejectedValue(new Error('playback failed'));
        await vi.advanceTimersByTimeAsync(0);
        audioElement.dispatchEvent(new Event('pause'));
        for (let i = 0; i < 20; i++) {
          await vi.advanceTimersByTimeAsync(6000);
        }
        expect(call.blockedAudioTracker.isBlocked(audioElement)).toBe(true);
        const callsBeforeRearm = play.mock.calls.length;

        play.mockRejectedValueOnce(new Error('still interrupted'));
        play.mockResolvedValue();
        setVisibility('hidden');
        setVisibility('visible');
        await vi.advanceTimersByTimeAsync(6000);

        expect(play.mock.calls.length).toBe(callsBeforeRearm + 2);
        // the prompt stays up until audio actually plays
        expect(call.blockedAudioTracker.isBlocked(audioElement)).toBe(true);
        // @ts-expect-error simulate actual playback
        audioElement.paused = false;
        audioElement.dispatchEvent(new Event('playing'));
        expect(call.blockedAudioTracker.isBlocked(audioElement)).toBe(false);

        cleanup?.();
      });

      it('tries an autoplay-blocked element only once per re-arm', async () => {
        vi.useFakeTimers();
        setVisibility('visible');
        const { audioElement, play, cleanup } = bindPausedAudioElement({
          blockedByAutoplay: true,
        });
        await vi.advanceTimersByTimeAsync(0);
        expect(call.blockedAudioTracker.isBlocked(audioElement)).toBe(true);
        const callsBeforeRearm = play.mock.calls.length;

        setVisibility('hidden');
        setVisibility('visible');
        for (let i = 0; i < 20; i++) {
          await vi.advanceTimersByTimeAsync(6000);
        }

        expect(play.mock.calls.length).toBe(callsBeforeRearm + 1);
        expect(call.blockedAudioTracker.isBlocked(audioElement)).toBe(true);

        cleanup?.();
      });

      /**
       * Runs `test` on iOS with a shared audio context driven by hand. The
       * silent element runs on it, so the playback watchdogs follow it.
       */
      const withSharedContext = async (
        test: (
          setContextState: (state: AudioContextState) => void,
          context: { suspend: Mock; resume: Mock; state: AudioContextState },
        ) => Promise<void>,
      ) => {
        vi.useFakeTimers();
        setVisibility('visible');
        globalThis._isIOS = true;
        globalThis._isWebKit = true;
        const context = Object.assign(new EventTarget(), {
          state: 'running' as AudioContextState,
          currentTime: 0,
          resume: vi.fn(async () => {}),
          suspend: vi.fn(async () => {}),
          close: vi.fn(async () => {}),
          createOscillator: () => ({
            connect: (node: unknown) => node,
            start: vi.fn(),
            stop: vi.fn(),
            disconnect: vi.fn(),
          }),
          createGain: () => ({
            gain: { value: 1 },
            connect: (node: unknown) => node,
            disconnect: vi.fn(),
          }),
          createMediaStreamDestination: () => ({ stream: new MediaStream() }),
        });
        const { AudioContext } = globalThis;
        globalThis.AudioContext = vi.fn(function () {
          return context;
        }) as unknown as typeof AudioContext;
        const srcObject = Object.getOwnPropertyDescriptor(
          HTMLMediaElement.prototype,
          'srcObject',
        )!;
        Object.defineProperty(HTMLMediaElement.prototype, 'srcObject', {
          configurable: true,
          get: () => null,
          set: () => {},
        });
        try {
          await test((state) => {
            context.state = state;
            context.dispatchEvent(new Event('statechange'));
          }, context);
        } finally {
          globalThis._isIOS = undefined;
          globalThis._isWebKit = undefined;
          globalThis.AudioContext = AudioContext;
          Object.defineProperty(
            HTMLMediaElement.prototype,
            'srcObject',
            srcObject,
          );
        }
      };

      /**
       * Binds an element WebKit reports as playing after an interruption.
       */
      const bindPlayingAudioElement = (sessionId?: string) => {
        const { audioElement, play, cleanup } = bindPausedAudioElement({
          sessionId,
        });
        play.mockResolvedValue();
        // @ts-expect-error simulate an element WebKit reports as playing
        audioElement.paused = false;
        const pause = vi
          .spyOn(audioElement, 'pause')
          .mockImplementation(() => {});
        return { audioElement, play, pause, cleanup };
      };

      it('restarts playback once an interruption ends after the page is visible again', async () => {
        await withSharedContext(async (setContextState) => {
          const { pause, cleanup } = bindPlayingAudioElement();
          dynascaleManager.keepAudioPlaybackUnlocked();

          setContextState('interrupted');
          setVisibility('hidden');
          setVisibility('visible');
          await vi.advanceTimersByTimeAsync(1000);
          expect(pause).not.toHaveBeenCalled();

          setContextState('running');
          await vi.advanceTimersByTimeAsync(1100);
          expect(pause).toHaveBeenCalledTimes(1);

          cleanup?.();
        });
      });

      it('reports the interruption in the call state until it ends', async () => {
        await withSharedContext(async (setContextState) => {
          dynascaleManager.keepAudioPlaybackUnlocked();
          expect(call.state.mediaInterrupted).toBe(false);

          setContextState('interrupted');
          expect(call.state.mediaInterrupted).toBe(true);

          setContextState('running');
          expect(call.state.mediaInterrupted).toBe(false);
          dynascaleManager.releaseAudioPlaybackUnlock();
        });
      });

      it('stops reporting the interruption once playback is released', async () => {
        await withSharedContext(async (setContextState) => {
          dynascaleManager.keepAudioPlaybackUnlocked();
          setContextState('interrupted');
          expect(call.state.mediaInterrupted).toBe(true);

          dynascaleManager.releaseAudioPlaybackUnlock();
          expect(call.state.mediaInterrupted).toBe(false);
        });
      });

      it('reports a closed shared context to its state listeners', async () => {
        await withSharedContext(async (setContextState) => {
          const lease = sharedAudioContext.acquire()!;
          const listener = vi.fn();
          const unwatch = sharedAudioContext.watchState(listener);
          setContextState('interrupted');
          listener.mockClear();

          lease.release();
          expect(listener).toHaveBeenCalledWith('closed');
          unwatch();
        });
      });

      it('resumeAudio resumes an interrupted context once per tap', async () => {
        await withSharedContext(async (setContextState, context) => {
          dynascaleManager.keepAudioPlaybackUnlocked();
          setContextState('interrupted');
          context.resume.mockClear();

          // the tap's gesture event resumes first, the click handler skips it
          document.dispatchEvent(new Event('click'));
          await call.resumeAudio();
          expect(context.resume).toHaveBeenCalledTimes(1);

          await vi.advanceTimersByTimeAsync(1000);
          await call.resumeAudio();
          expect(context.resume).toHaveBeenCalledTimes(2);
          dynascaleManager.releaseAudioPlaybackUnlock();
        });
      });

      it('pauses every remote audio element before playing any of them', async () => {
        await withSharedContext(async (setContextState) => {
          const a = bindPlayingAudioElement('session-a');
          const b = bindPlayingAudioElement('session-b');
          dynascaleManager.keepAudioPlaybackUnlocked();
          a.play.mockClear();
          b.play.mockClear();

          setContextState('interrupted');
          setContextState('running');
          await vi.advanceTimersByTimeAsync(1100);

          expect(a.pause).toHaveBeenCalledTimes(1);
          expect(b.pause).toHaveBeenCalledTimes(1);
          const lastPause = Math.max(
            ...a.pause.mock.invocationCallOrder,
            ...b.pause.mock.invocationCallOrder,
          );
          const firstPlay = Math.min(
            ...a.play.mock.invocationCallOrder,
            ...b.play.mock.invocationCallOrder,
          );
          expect(lastPause).toBeLessThan(firstPlay);

          a.cleanup?.();
          b.cleanup?.();
        });
      });

      it('replaces a scheduled play with the restart', async () => {
        await withSharedContext(async (setContextState) => {
          const { play, cleanup } = bindPausedAudioElement();
          dynascaleManager.keepAudioPlaybackUnlocked();
          play.mockResolvedValue();
          play.mockClear();

          setContextState('interrupted');
          setVisibility('hidden');
          setVisibility('visible');
          await vi.advanceTimersByTimeAsync(10);
          setContextState('running');
          await vi.advanceTimersByTimeAsync(1100);

          expect(play).toHaveBeenCalledTimes(1);

          cleanup?.();
        });
      });

      it('keeps a restart pending while the page is hidden', async () => {
        await withSharedContext(async (setContextState) => {
          const { pause, cleanup } = bindPlayingAudioElement();
          dynascaleManager.keepAudioPlaybackUnlocked();

          setContextState('interrupted');
          setContextState('running');
          setVisibility('hidden');
          await vi.advanceTimersByTimeAsync(1100);
          expect(pause).not.toHaveBeenCalled();

          setVisibility('visible');
          await vi.advanceTimersByTimeAsync(1100);
          expect(pause).toHaveBeenCalledTimes(1);

          cleanup?.();
        });
      });

      it('does not resume the silent element when a restart ends during a new interruption', async () => {
        await withSharedContext(async (setContextState) => {
          const { cleanup } = bindPlayingAudioElement();
          dynascaleManager.keepAudioPlaybackUnlocked();
          const silent = document.querySelector<HTMLAudioElement>(
            'audio[data-stream-silent-audio]',
          )!;
          const silentPlay = vi.spyOn(silent, 'play').mockResolvedValue();

          setContextState('interrupted');
          setContextState('running');
          await vi.advanceTimersByTimeAsync(1100);
          setContextState('interrupted');
          await vi.advanceTimersByTimeAsync(600);
          expect(silentPlay).not.toHaveBeenCalled();

          setContextState('running');
          await vi.advanceTimersByTimeAsync(1700);
          expect(silentPlay).toHaveBeenCalledTimes(1);

          cleanup?.();
        });
      });

      it('reports an interruption that starts while the audio context restarts', async () => {
        await withSharedContext(async (setContextState, context) => {
          const { pause, cleanup } = bindPlayingAudioElement();
          dynascaleManager.keepAudioPlaybackUnlocked();

          await vi.advanceTimersByTimeAsync(5000);
          expect(context.suspend).toHaveBeenCalledTimes(1);

          setContextState('interrupted');
          setContextState('running');
          await vi.advanceTimersByTimeAsync(1100);
          expect(pause).toHaveBeenCalledTimes(1);

          cleanup?.();
        });
      });

      it('restarts a frozen audio context once the page has been visible for a whole check', async () => {
        await withSharedContext(async (_, context) => {
          dynascaleManager.keepAudioPlaybackUnlocked();
          setVisibility('hidden');
          await vi.advanceTimersByTimeAsync(10000);
          expect(context.suspend).not.toHaveBeenCalled();

          setVisibility('visible');
          await vi.advanceTimersByTimeAsync(5000);
          expect(context.suspend).not.toHaveBeenCalled();
          await vi.advanceTimersByTimeAsync(5000);
          expect(context.suspend).toHaveBeenCalledTimes(1);
        });
      });

      it('stops re-arming once the playback unlock is released', async () => {
        vi.useFakeTimers();
        setVisibility('visible');
        const { play, cleanup } = bindPausedAudioElement();
        play.mockResolvedValue();
        dynascaleManager.keepAudioPlaybackUnlocked();
        await vi.advanceTimersByTimeAsync(0);
        dynascaleManager.releaseAudioPlaybackUnlock();
        const callsAfterRelease = play.mock.calls.length;

        setVisibility('hidden');
        setVisibility('visible');
        await vi.advanceTimersByTimeAsync(1000);

        expect(play.mock.calls.length).toBe(callsAfterRelease);

        cleanup?.();
      });

      it('waits for a tap once recovery after a give-up is rejected by the autoplay policy', async () => {
        vi.useFakeTimers();
        setVisibility('visible');
        const { audioElement, play, cleanup } = bindPausedAudioElement();
        play.mockRejectedValue(new Error('playback failed'));
        await vi.advanceTimersByTimeAsync(0);
        audioElement.dispatchEvent(new Event('pause'));
        for (let i = 0; i < 20; i++) {
          await vi.advanceTimersByTimeAsync(6000);
        }

        play.mockRejectedValue(new DOMException('', 'NotAllowedError'));
        setVisibility('hidden');
        setVisibility('visible');
        await vi.advanceTimersByTimeAsync(0);
        const callsAfterBlock = play.mock.calls.length;

        audioElement.dispatchEvent(new Event('pause'));
        for (let i = 0; i < 20; i++) {
          await vi.advanceTimersByTimeAsync(6000);
        }

        expect(play.mock.calls.length).toBe(callsAfterBlock);

        cleanup?.();
      });

      it('keeps a pending restart for the interruption end instead of running it on taps', async () => {
        await withSharedContext(async (setContextState) => {
          const { pause, cleanup } = bindPlayingAudioElement();
          dynascaleManager.keepAudioPlaybackUnlocked();

          setContextState('interrupted');
          for (let i = 0; i < 3; i++) {
            document.dispatchEvent(new Event('click'));
            await vi.advanceTimersByTimeAsync(1000);
          }
          expect(pause).not.toHaveBeenCalled();

          setContextState('running');
          await vi.advanceTimersByTimeAsync(1100);
          expect(pause).toHaveBeenCalledTimes(1);

          cleanup?.();
        });
      });

      it('plays the elements a restart paused when the unlock is released', async () => {
        await withSharedContext(async (setContextState) => {
          const { audioElement, play, pause, cleanup } =
            bindPlayingAudioElement();
          pause.mockImplementation(() => {
            // @ts-expect-error simulate the pause
            audioElement.paused = true;
          });
          dynascaleManager.keepAudioPlaybackUnlocked();
          setContextState('interrupted');
          setContextState('running');
          await vi.advanceTimersByTimeAsync(1050);
          expect(pause).toHaveBeenCalledTimes(1);
          play.mockClear();

          dynascaleManager.releaseAudioPlaybackUnlock();

          expect(play).toHaveBeenCalledTimes(1);

          cleanup?.();
        });
      });

      it('resumes the silent element after a restart was replaced and never ran', async () => {
        await withSharedContext(async (setContextState) => {
          const { cleanup } = bindPlayingAudioElement();
          dynascaleManager.keepAudioPlaybackUnlocked();
          const silent = document.querySelector<HTMLAudioElement>(
            'audio[data-stream-silent-audio]',
          )!;
          const silentPlay = vi.spyOn(silent, 'play').mockResolvedValue();

          setContextState('interrupted');
          setContextState('running');
          await vi.advanceTimersByTimeAsync(1050);
          setContextState('interrupted');
          setContextState('running');
          setContextState('interrupted');
          await vi.advanceTimersByTimeAsync(1100);
          expect(silentPlay).not.toHaveBeenCalled();

          setVisibility('hidden');
          setVisibility('visible');
          await vi.advanceTimersByTimeAsync(1000);

          expect(silentPlay).toHaveBeenCalledTimes(1);

          cleanup?.();
        });
      });

      it('does not restart a frozen audio context outside WebKit', async () => {
        await withSharedContext(async (_, context) => {
          globalThis._isWebKit = false;
          dynascaleManager.keepAudioPlaybackUnlocked();
          await vi.advanceTimersByTimeAsync(20000);
          expect(context.suspend).not.toHaveBeenCalled();
        });
      });

      it('does not restart a failing recovery on every tap', async () => {
        vi.useFakeTimers();
        setVisibility('visible');
        globalThis._isSafari = true;
        try {
          const { audioElement, play, cleanup } = bindPausedAudioElement();
          dynascaleManager.keepAudioPlaybackUnlocked();
          play.mockRejectedValue(new Error('playback failed'));
          await vi.advanceTimersByTimeAsync(0);
          audioElement.dispatchEvent(new Event('pause'));
          await vi.advanceTimersByTimeAsync(0);
          const callsBeforeTaps = play.mock.calls.length;

          for (let i = 0; i < 20; i++) {
            document.dispatchEvent(new Event('keydown'));
          }

          expect(play.mock.calls.length).toBe(callsBeforeTaps);

          cleanup?.();
        } finally {
          globalThis._isSafari = undefined;
        }
      });

      it('re-plays a paused element when the page becomes visible again', async () => {
        vi.useFakeTimers();
        setVisibility('visible');
        const { play, cleanup } = bindPausedAudioElement();
        play.mockResolvedValue();
        await vi.advanceTimersByTimeAsync(0);

        setVisibility('hidden');
        await vi.advanceTimersByTimeAsync(0);
        const callsWhileHidden = play.mock.calls.length;

        setVisibility('visible');
        await vi.advanceTimersByTimeAsync(1000);

        expect(play.mock.calls.length).toBe(callsWhileHidden + 1);

        cleanup?.();
      });

      it('does not apply a queued source change after the element is unbound', async () => {
        vi.useFakeTimers();
        setVisibility('visible');
        const audioElement = document.createElement('audio');
        Object.defineProperties(audioElement, {
          srcObject: { writable: true },
          paused: { writable: true, configurable: true },
          readyState: { writable: true, configurable: true },
        });
        // @ts-expect-error simulate paused, ready-to-play element
        audioElement.paused = true;
        // @ts-expect-error simulate paused, ready-to-play element
        audioElement.readyState = 4;
        const play = vi.spyOn(audioElement, 'play').mockResolvedValue();

        // @ts-expect-error incomplete data
        call.state.updateOrAddParticipant('session-id', {
          userId: 'user-id',
          sessionId: 'session-id',
          publishedTracks: [],
        });
        const cleanup = dynascaleManager.bindAudioElement(
          audioElement,
          'session-id',
          'audioTrack',
        );
        call.state.updateParticipant('session-id', {
          audioStream: new MediaStream(),
        });
        cleanup?.();
        await vi.runAllTimersAsync();

        expect(audioElement.srcObject).toBeNull();
        expect(play).not.toHaveBeenCalled();

        setVisibility('hidden');
        setVisibility('visible');
        await vi.advanceTimersByTimeAsync(0);
        expect(play).not.toHaveBeenCalled();
      });

      it('stops re-arming after the element is unbound', async () => {
        vi.useFakeTimers();
        setVisibility('visible');
        const { play, cleanup } = bindPausedAudioElement();
        play.mockResolvedValue();
        await vi.advanceTimersByTimeAsync(0);
        cleanup?.();
        const callsAfterCleanup = play.mock.calls.length;

        setVisibility('hidden');
        setVisibility('visible');
        await vi.advanceTimersByTimeAsync(0);

        expect(play.mock.calls.length).toBe(callsAfterCleanup);
      });
    });

    it('audio: no watchdog attached when useWebAudio is true', async () => {
      globalThis._isSafari = true;
      dynascaleManager.setUseWebAudio(true);

      vi.useFakeTimers();
      const audioElement = document.createElement('audio');
      Object.defineProperties(audioElement, {
        srcObject: { writable: true },
        paused: { writable: true, configurable: true },
        readyState: { writable: true, configurable: true },
      });
      // @ts-expect-error simulate paused, ready-to-play element
      audioElement.paused = true;
      // @ts-expect-error simulate paused, ready-to-play element
      audioElement.readyState = 4;
      const play = vi.spyOn(audioElement, 'play').mockResolvedValue();

      // @ts-expect-error incomplete data
      call.state.updateOrAddParticipant('session-id', {
        userId: 'user-id',
        sessionId: 'session-id',
        publishedTracks: [],
      });

      const cleanup = dynascaleManager.bindAudioElement(
        audioElement,
        'session-id',
        'audioTrack',
      );

      call.state.updateParticipant('session-id', {
        audioStream: new MediaStream(),
      });
      vi.runOnlyPendingTimers();

      audioElement.dispatchEvent(new Event('pause'));
      await vi.advanceTimersByTimeAsync(0);

      expect(play).not.toHaveBeenCalled();

      cleanup?.();
    });

    it('audio: watchdog defers to BlockedAudioTracker when element is blocked', async () => {
      vi.useFakeTimers();
      const audioElement = document.createElement('audio');
      Object.defineProperties(audioElement, {
        srcObject: { writable: true },
        paused: { writable: true, configurable: true },
        readyState: { writable: true, configurable: true },
      });
      // @ts-expect-error simulate paused, ready-to-play element
      audioElement.paused = true;
      // @ts-expect-error simulate paused, ready-to-play element
      audioElement.readyState = 4;
      const play = vi
        .spyOn(audioElement, 'play')
        .mockRejectedValue(new DOMException('', 'NotAllowedError'));

      // @ts-expect-error incomplete data
      call.state.updateOrAddParticipant('session-id', {
        userId: 'user-id',
        sessionId: 'session-id',
        publishedTracks: [],
      });

      const cleanup = call.bindAudioElement(
        audioElement,
        'session-id',
        'audioTrack',
      );

      call.state.updateParticipant('session-id', {
        audioStream: new MediaStream(),
      });
      vi.runAllTimers();
      await vi.advanceTimersByTimeAsync(0);

      expect(call.blockedAudioTracker.isBlocked(audioElement)).toBe(true);

      play.mockClear();
      audioElement.dispatchEvent(new Event('pause'));
      await vi.advanceTimersByTimeAsync(60_000);

      expect(play).not.toHaveBeenCalled();

      cleanup?.();
    });

    it('video: should unsubscribe when element dimensions are zero', () => {
      // @ts-expect-error incomplete data
      call.state.updateOrAddParticipant('session-id', {
        userId: 'user-id',
        sessionId: 'session-id',
        publishedTracks: [TrackType.VIDEO],
        viewportVisibilityState: {
          videoTrack: VisibilityState.VISIBLE,
          screenShareTrack: VisibilityState.UNKNOWN,
        },
      });

      const updateSubscription = vi.spyOn(
        call.state,
        'updateParticipantTracks',
      );

      // @ts-expect-error simulate resize
      videoElement.clientHeight = 0;
      // @ts-expect-error simulate resize
      videoElement.clientWidth = 0;

      const cleanup = dynascaleManager.bindVideoElement(
        videoElement,
        'session-id',
        'videoTrack',
      );

      expect(updateSubscription).toHaveBeenCalledWith('videoTrack', {
        'session-id': { dimension: undefined },
      });

      cleanup?.();

      expect(updateSubscription).toHaveBeenLastCalledWith('videoTrack', {
        'session-id': { dimension: undefined },
      });
    });
  });

  describe('silent audio: mic release', () => {
    afterEach(() => {
      globalThis._isIOS = undefined;
    });

    const restartSpy = () =>
      vi
        .spyOn(dynascaleManager['silentAudioPlayer'], 'restart')
        .mockImplementation(() => {});

    it('restarts the silent element when the mic stream goes away', async () => {
      globalThis._isIOS = true;
      await call.setup();
      const restart = restartSpy();
      const subject = call.microphone.state['mediaStreamSubject'];

      setCurrentValue(subject, undefined);
      expect(restart).not.toHaveBeenCalled();

      setCurrentValue(subject, new MediaStream());
      setCurrentValue(subject, new MediaStream());
      expect(restart).not.toHaveBeenCalled();

      setCurrentValue(subject, undefined);
      expect(restart).toHaveBeenCalledTimes(1);
    });

    it('does not restart when the call settings turn silence off', () => {
      globalThis._isIOS = true;
      setCurrentValue(call.state['settingsSubject'], {
        // @ts-expect-error partial data
        extra_opts: { audio: { play_silence: false } },
      });
      const restart = restartSpy();
      dynascaleManager.onMicrophoneReleased();
      expect(restart).not.toHaveBeenCalled();
    });

    it('does nothing outside iOS', () => {
      const restart = restartSpy();
      dynascaleManager.onMicrophoneReleased();
      expect(restart).not.toHaveBeenCalled();
    });
  });

  describe('audio settings from the call', () => {
    const setAudioSettings = (audio: object | undefined) => {
      setCurrentValue(call.state['settingsSubject'], {
        // @ts-expect-error partial data
        extra_opts: { audio },
      });
    };
    const shouldUseWebAudio = () =>
      dynascaleManager['shouldUseWebAudio']() as boolean;

    afterEach(() => {
      globalThis._isWebKit = undefined;
      globalThis._isIOS = undefined;
    });

    it('does not use Web Audio by default, not even on WebKit', () => {
      globalThis._isWebKit = true;
      setAudioSettings(undefined);
      expect(shouldUseWebAudio()).toBe(false);
    });

    it('uses Web Audio on WebKit when the call settings turn it on', () => {
      globalThis._isWebKit = true;
      setAudioSettings({ use_web_audio: true });
      expect(shouldUseWebAudio()).toBe(true);
    });

    it('does not use Web Audio on WebKit when the call settings turn it off', () => {
      globalThis._isWebKit = true;
      setAudioSettings({ use_web_audio: false });
      expect(shouldUseWebAudio()).toBe(false);
    });

    it('ignores use_web_audio outside WebKit', () => {
      globalThis._isWebKit = false;
      setAudioSettings({ use_web_audio: true });
      expect(shouldUseWebAudio()).toBe(false);
    });

    it('keeps the first known use_web_audio value for the rest of the call', () => {
      globalThis._isWebKit = true;
      setCurrentValue(call.state['settingsSubject'], undefined);
      expect(shouldUseWebAudio()).toBe(false);

      setAudioSettings({ use_web_audio: true });
      expect(shouldUseWebAudio()).toBe(true);

      setAudioSettings({ use_web_audio: false });
      expect(shouldUseWebAudio()).toBe(true);
    });

    it('lets setUseWebAudio override the call settings', () => {
      globalThis._isWebKit = true;
      setAudioSettings({ use_web_audio: true });
      dynascaleManager.setUseWebAudio(false);
      expect(shouldUseWebAudio()).toBe(false);
    });

    it('plays silence unless the call settings turn it off', () => {
      const player = dynascaleManager['silentAudioPlayer'];
      const play = vi.spyOn(player, 'play').mockImplementation(() => {});
      setAudioSettings(undefined);
      dynascaleManager.keepAudioPlaybackUnlocked();
      expect(play).toHaveBeenCalledTimes(1);
      dynascaleManager.releaseAudioPlaybackUnlock();

      play.mockClear();
      setAudioSettings({ play_silence: false });
      dynascaleManager.keepAudioPlaybackUnlocked();
      expect(play).not.toHaveBeenCalled();
    });

    it('stops the silence when the call settings turn it off later', () => {
      const player = dynascaleManager['silentAudioPlayer'];
      vi.spyOn(player, 'play').mockImplementation(() => {});
      const dispose = vi.spyOn(player, 'dispose');
      setAudioSettings(undefined);
      dynascaleManager.keepAudioPlaybackUnlocked();
      expect(dispose).not.toHaveBeenCalled();

      setAudioSettings({ play_silence: false });
      expect(dispose).toHaveBeenCalled();
    });
  });

  describe('audio: autoplay blocking on the Web Audio path', () => {
    const withContext = async (
      initialState: AudioContextState,
      test: (
        context: { state: AudioContextState; resume: Mock },
        setContextState: (state: AudioContextState) => void,
      ) => Promise<void>,
    ) => {
      vi.useFakeTimers();
      const context = Object.assign(new EventTarget(), {
        state: initialState,
        currentTime: 0,
        destination: {},
        resume: vi.fn(async () => {}),
        suspend: vi.fn(async () => {}),
        close: vi.fn(async () => {}),
        createMediaStreamSource: () => ({
          connect: (node: unknown) => node,
          disconnect: vi.fn(),
        }),
        createGain: () => ({
          gain: { value: 1 },
          connect: (node: unknown) => node,
          disconnect: vi.fn(),
        }),
      });
      const setContextState = (state: AudioContextState) => {
        context.state = state;
        context.dispatchEvent(new Event('statechange'));
      };
      const { AudioContext } = globalThis;
      globalThis.AudioContext = vi.fn(function () {
        return context;
      }) as unknown as typeof AudioContext;
      try {
        await test(context, setContextState);
      } finally {
        globalThis.AudioContext = AudioContext;
        vi.useRealTimers();
      }
    };

    const bindRemoteAudio = () => {
      dynascaleManager.setUseWebAudio(true);
      const audioElement = document.createElement('audio');
      Object.defineProperty(audioElement, 'srcObject', { writable: true });
      const play = vi.spyOn(audioElement, 'play').mockResolvedValue();
      // @ts-expect-error incomplete data
      call.state.updateOrAddParticipant('session-id', {
        userId: 'user-id',
        sessionId: 'session-id',
        publishedTracks: [],
      });
      const cleanup = dynascaleManager.bindAudioElement(
        audioElement,
        'session-id',
        'audioTrack',
      );
      call.state.updateParticipant('session-id', {
        audioStream: new MediaStream(),
      });
      vi.runOnlyPendingTimers();
      return { audioElement, play, cleanup };
    };

    const isBlocked = () =>
      getCurrentValue(call.blockedAudioTracker.autoplayBlocked$);

    it('reports blocked audio until the shared context runs', async () => {
      await withContext('suspended', async (_, setContextState) => {
        const { audioElement, cleanup } = bindRemoteAudio();

        expect(isBlocked()).toBe(true);
        expect(
          getCurrentValue(call.blockedAudioTracker.blockedSessionIds$),
        ).toEqual(['session-id']);

        // the muted element playing doesn't mean the audio is audible
        audioElement.dispatchEvent(new Event('playing'));
        expect(isBlocked()).toBe(true);

        setContextState('running');
        expect(isBlocked()).toBe(false);
        cleanup?.();
      });
    });

    it('resumeAudio resumes the shared context', async () => {
      await withContext('suspended', async (context, setContextState) => {
        const { play, cleanup } = bindRemoteAudio();
        expect(isBlocked()).toBe(true);

        context.resume.mockClear();
        context.resume.mockImplementation(async () => {
          setContextState('running');
        });
        await call.resumeAudio();

        expect(context.resume).toHaveBeenCalledTimes(1);
        expect(play).not.toHaveBeenCalled();
        expect(isBlocked()).toBe(false);
        cleanup?.();
      });
    });

    it('keeps reporting blocked audio when the context stays suspended', async () => {
      await withContext('suspended', async (context) => {
        const { cleanup } = bindRemoteAudio();
        context.resume.mockRejectedValue(new Error('NotAllowedError'));

        await call.resumeAudio();

        expect(isBlocked()).toBe(true);
        cleanup?.();
        expect(isBlocked()).toBe(false);
      });
    });

    it('does not report an interrupted context as blocked', async () => {
      await withContext('running', async (context, setContextState) => {
        const { cleanup } = bindRemoteAudio();
        expect(isBlocked()).toBe(false);

        context.resume.mockClear();
        setContextState('interrupted');
        expect(isBlocked()).toBe(false);

        // a tap ends an interruption of a context that was running
        await call.resumeAudio();
        expect(context.resume).toHaveBeenCalledTimes(1);
        cleanup?.();
      });
    });

    it('stops reporting blocked audio and never resumes once interrupted', async () => {
      await withContext('suspended', async (context, setContextState) => {
        const { cleanup } = bindRemoteAudio();
        expect(isBlocked()).toBe(true);

        context.resume.mockClear();
        setContextState('interrupted');
        expect(isBlocked()).toBe(false);

        await call.resumeAudio();
        expect(context.resume).not.toHaveBeenCalled();
        cleanup?.();
      });
    });

    it('resumes an interrupted context that was running on a user gesture', async () => {
      await withContext('running', async (context, setContextState) => {
        const { cleanup } = bindRemoteAudio();
        context.resume.mockClear();
        setContextState('interrupted');

        await vi.advanceTimersByTimeAsync(30_000);
        expect(context.resume).not.toHaveBeenCalled();

        // a tap fires touchend and then click: one resume
        document.dispatchEvent(new Event('touchend'));
        document.dispatchEvent(new Event('click'));
        expect(context.resume).toHaveBeenCalledTimes(1);

        setContextState('running');
        context.resume.mockClear();
        document.dispatchEvent(new Event('click'));
        expect(context.resume).not.toHaveBeenCalled();
        cleanup?.();
      });
    });

    it('does not resume an interrupted context that never ran on a user gesture', async () => {
      await withContext('suspended', async (context, setContextState) => {
        const { cleanup } = bindRemoteAudio();
        setContextState('interrupted');
        context.resume.mockClear();

        document.dispatchEvent(new Event('click'));
        expect(context.resume).not.toHaveBeenCalled();
        cleanup?.();
      });
    });
  });

  describe('Safari 27 paused remote audio (WebKit bug 328988)', () => {
    afterEach(() => {
      dynascaleManager.releaseAudioPlaybackUnlock();
      globalThis._isSafari = undefined;
      globalThis._isIOS = undefined;
      globalThis._isWebKit = undefined;
      vi.useRealTimers();
    });

    const bindStuckAudioElement = (sessionId = 'session-id') => {
      const audioElement = document.createElement('audio');
      Object.defineProperties(audioElement, {
        srcObject: { writable: true },
        paused: { value: true, writable: true, configurable: true },
        readyState: { value: 4, writable: true, configurable: true },
        ended: { value: false, writable: true, configurable: true },
      });
      // Simulate Safari 27 leaving the element paused without rejecting with
      // NotAllowedError (e.g. InvisibleAutoplay interruption).
      const play = vi
        .spyOn(audioElement, 'play')
        .mockImplementation(() => new Promise(() => {}));

      // @ts-expect-error incomplete data
      call.state.updateOrAddParticipant(sessionId, {
        userId: 'user-id',
        sessionId,
        publishedTracks: [TrackType.AUDIO],
      });
      const cleanup = call.bindAudioElement(
        audioElement,
        sessionId,
        'audioTrack',
      );
      call.state.updateParticipant(sessionId, {
        audioStream: new MediaStream(),
      });
      return { audioElement, play, cleanup };
    };

    it('detects remote audio stuck paused after canplay and resumes it on the next user gesture', async () => {
      vi.useFakeTimers();
      globalThis._isSafari = true;
      dynascaleManager.keepAudioPlaybackUnlocked();

      const { audioElement, play, cleanup } = bindStuckAudioElement();
      await vi.advanceTimersByTimeAsync(0);
      expect(play).toHaveBeenCalledTimes(1);
      expect(getCurrentValue(call.blockedAudioTracker.autoplayBlocked$)).toBe(
        false,
      );

      // Safari 27 fires loadedmetadata and canplay while paused stays true,
      // and never fires play, playing, or pause.
      audioElement.dispatchEvent(new Event('loadedmetadata'));
      audioElement.dispatchEvent(new Event('canplay'));

      // After the grace delay, the watchdog attempts play(); when that still
      // does not start playback, it marks the element blocked for the UI and
      // gesture recovery.
      await vi.advanceTimersByTimeAsync(2500);
      expect(play).toHaveBeenCalledTimes(2);
      expect(getCurrentValue(call.blockedAudioTracker.autoplayBlocked$)).toBe(
        true,
      );
      expect(
        getCurrentValue(call.blockedAudioTracker.blockedSessionIds$),
      ).toEqual(['session-id']);

      // On the next user gesture, play() succeeds and clears the blocked state.
      play.mockImplementation(async () => {
        // @ts-expect-error simulate playback starting on gesture
        audioElement.paused = false;
        audioElement.dispatchEvent(new Event('playing'));
      });
      document.dispatchEvent(new Event('click'));
      await vi.advanceTimersByTimeAsync(0);

      expect(audioElement.paused).toBe(false);
      expect(getCurrentValue(call.blockedAudioTracker.autoplayBlocked$)).toBe(
        false,
      );
      expect(
        getCurrentValue(call.blockedAudioTracker.blockedSessionIds$),
      ).toEqual([]);

      cleanup?.();
    });

    it('watches gestures on non-Safari WebKit hosts (e.g. macOS WKWebView)', async () => {
      vi.useFakeTimers();
      globalThis._isWebKit = true;
      dynascaleManager.keepAudioPlaybackUnlocked();

      const { audioElement, play, cleanup } = bindStuckAudioElement();
      await vi.advanceTimersByTimeAsync(0);
      play.mockClear();
      play.mockImplementation(async () => {
        // @ts-expect-error simulate playback starting on gesture
        audioElement.paused = false;
        audioElement.dispatchEvent(new Event('playing'));
      });

      document.dispatchEvent(new Event('click'));
      await vi.advanceTimersByTimeAsync(0);

      expect(play).toHaveBeenCalledTimes(1);
      expect(audioElement.paused).toBe(false);

      cleanup?.();
    });
  });
});
