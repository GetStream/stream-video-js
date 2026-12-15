/**
 * @vitest-environment happy-dom
 */

import '../rtc/__tests__/mocks/webrtc.mocks';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Call } from '../Call';
import { StreamClient } from '../coordinator/connection/client';
import { ClientEventReporter } from '../reporting';
import { generateUUIDv4 } from '../coordinator/connection/utils';
import { StreamVideoWriteableStateStore } from '../store';
import { getCurrentValue } from '../store/rxUtils';
import {
  HlsPlaybackError,
  HlsStatsTracer,
  setHlsPlaybackSupportProvider,
  type HlsPlayer,
  type HlsPlayerCallbacks,
} from '../hls';
import { UnsupportedPlaybackError } from '../errors/UnsupportedPlaybackError';
import { CallingState } from '../store/CallingState';
import { WebsocketReconnectStrategy } from '../gen/video/sfu/models/models';
import { OwnCapability, type JoinCallRequest } from '../gen/coordinator';
import type { JoinCallRequestShim } from '../gen/shims';
import {
  autoplayBlocked,
  createFakeHls,
  createVideo,
  dispatchVideoEvent,
  PLAYLIST_URL,
} from '../hls/__tests__/mocks';

const createCall = (streamClient = new StreamClient('abc')) =>
  new Call({
    type: 'livestream',
    id: generateUUIDv4(),
    streamClient,
    clientEventReporter: new ClientEventReporter({
      streamClient,
      enabled: false,
    }),
    clientStore: new StreamVideoWriteableStateStore(),
  });

describe('Call HLS playback', () => {
  let call: Call;

  /**
   * Joins `call` over HLS through `joinHlsPlayback`, with these `playback`
   * and `stats_options` fields. Drops an earlier HLS join first, so a test
   * can join again.
   */
  const joinOverHls = (playback: object = {}, statsOptions: object = {}) => {
    (call as any).hlsPlaybackManager?.dispose();
    (call as any).unifiedSessionId ??= 'unified';
    const grant = { type: 'hls', playlist_url: PLAYLIST_URL, ...playback };
    (call as any).joinHlsPlayback(
      {
        call: { session: { id: 'session' } },
        playback: grant,
        stats_options: statsOptions,
      },
      grant,
      {},
    );
  };

  beforeEach(() => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      headers: { get: () => 'AMS1-P2' },
    } as unknown as Response);
    // the speaker watches for device changes; happy-dom has no mediaDevices
    vi.stubGlobal('navigator', {
      ...navigator,
      mediaDevices: {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        enumerateDevices: vi.fn().mockResolvedValue([]),
      },
    });
    call = createCall();
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    setHlsPlaybackSupportProvider(() => true);
  });

  describe('join', () => {
    /** The join request's HLS fields, for a join with this opt-in. */
    const declared = async (enableHlsPlayback?: boolean) => {
      const streamClient = new StreamClient('abc');
      const joining = createCall(streamClient);
      const post = vi
        .spyOn(streamClient, 'post')
        .mockRejectedValue(new Error('not sent'));
      await joining
        .join({ enableHlsPlayback, maxJoinRetries: 1 })
        .catch(() => {});
      const request: (JoinCallRequest & JoinCallRequestShim) | undefined =
        post.mock.calls[0]?.[1];
      return {
        capabilities: request?.playback_capabilities,
        hasSessionId: typeof request?.unified_session_id === 'string',
      };
    };

    it('declares HLS only when the join opts in', async () => {
      expect(await declared(true)).toEqual({
        capabilities: ['hls'],
        hasSessionId: true,
      });
      expect(await declared(false)).toEqual({
        capabilities: undefined,
        hasSessionId: false,
      });
      expect(await declared()).toEqual({
        capabilities: undefined,
        hasSessionId: false,
      });
    });

    it('declares HLS only where the platform can play it', async () => {
      setHlsPlaybackSupportProvider(() => false);
      expect(await declared(true)).toEqual({
        capabilities: undefined,
        hasSessionId: false,
      });

      setHlsPlaybackSupportProvider(() => {
        throw new Error('no player');
      });
      expect(await declared(true)).toEqual({
        capabilities: undefined,
        hasSessionId: false,
      });

      setHlsPlaybackSupportProvider(() => true);
      expect(await declared(true)).toEqual({
        capabilities: ['hls'],
        hasSessionId: true,
      });
    });

    it('keeps the opt-in out of the coordinator request', async () => {
      const streamClient = new StreamClient('abc');
      const joining = createCall(streamClient);
      const post = vi
        .spyOn(streamClient, 'post')
        .mockRejectedValue(new Error('not sent'));
      await joining
        .join({ enableHlsPlayback: true, maxJoinRetries: 1 })
        .catch(() => {});
      expect(post.mock.calls[0]?.[1]).not.toHaveProperty('enableHlsPlayback');
    });

    describe('playback grant check', () => {
      const grantResponse = (type = 'hls') => ({
        call: { id: 'x' },
        members: [],
        own_capabilities: [],
        playback: { type, playlist_url: PLAYLIST_URL },
      });

      /** A call whose coordinator join answers with `response`. */
      const callAnswering = (enableHlsPlayback: boolean, response: unknown) => {
        const streamClient = new StreamClient('abc');
        const joining = createCall(streamClient);
        // what `join({ enableHlsPlayback })` sets before the request
        (joining as any).enableHlsPlayback = enableHlsPlayback;
        const join = vi
          .spyOn(streamClient, 'post')
          .mockResolvedValue(response as never);
        // only whether the response is applied matters here
        const applied = vi
          .spyOn(joining.state, 'updateFromCallResponse')
          .mockImplementation(() => {});
        return { joining, join, applied };
      };

      it('accepts an HLS grant the join asked for', async () => {
        const { joining, applied } = callAnswering(true, grantResponse());

        await expect(joining.doJoinRequest()).resolves.toMatchObject({
          playback: { type: 'hls' },
        });
        expect(applied).toHaveBeenCalled();
      });

      it('rejects a grant when the app did not opt in, before applying the response', async () => {
        const { joining, applied } = callAnswering(false, grantResponse());

        await expect(joining.doJoinRequest()).rejects.toThrow(
          UnsupportedPlaybackError,
        );
        expect(applied).not.toHaveBeenCalled();
      });

      it('rejects a grant on a rejoin, which never asks for HLS', async () => {
        const { joining, join } = callAnswering(true, grantResponse());
        joining['reconnectStrategy'] = WebsocketReconnectStrategy.REJOIN;

        await expect(joining.doJoinRequest()).rejects.toThrow(
          UnsupportedPlaybackError,
        );
        expect(join.mock.calls[0][1]).not.toHaveProperty(
          'playback_capabilities',
        );
      });

      it('rejects a playback type other than HLS', async () => {
        const { joining } = callAnswering(true, grantResponse('dash'));

        await expect(joining.doJoinRequest()).rejects.toThrow(
          'Received a dash playback grant that this join did not ask for',
        );
      });

      it('rejects a grant without an https URL, before applying the response', async () => {
        const response = grantResponse();
        response.playback.playlist_url = 'http://example.com/live.m3u8';
        const { joining, applied } = callAnswering(true, response);

        await expect(joining.doJoinRequest()).rejects.toThrow(
          new UnsupportedPlaybackError(
            'Received an HLS playback grant without an https URL',
          ),
        );
        expect(applied).not.toHaveBeenCalled();
      });

      it('fails the join without retrying it', async () => {
        const { joining, join } = callAnswering(false, grantResponse());
        vi.spyOn(joining, 'get').mockResolvedValue({} as never);

        await expect(joining.join()).rejects.toThrow(UnsupportedPlaybackError);
        expect(join).toHaveBeenCalledTimes(1);
        expect(joining.state.callingState).not.toBe(CallingState.JOINED);
        expect(joining.state.playbackType).toEqual({ type: 'webrtc' });
      });
    });

    it('plays the granted playlist until the viewer leaves', async () => {
      expect(call.state.playbackType).toEqual({ type: 'webrtc' });
      expect((call as any).hlsPlaybackManager).toBeUndefined();

      joinOverHls();
      expect(call.state.playbackType).toEqual({
        type: 'hls',
        playlistUrl: PLAYLIST_URL,
      });

      await call.leave();
      expect(call.state.playbackType).toEqual({ type: 'webrtc' });
      expect((call as any).hlsPlaybackManager).toBeUndefined();
    });
  });

  describe('a viewer joined over HLS', () => {
    const setSession = (session: object) =>
      (call.state as any).sessionSubject.next({ id: 'session', ...session });

    it('leaves when the session ends, without the call.ended event', async () => {
      await call.setup();
      const leave = vi.spyOn(call, 'leave').mockResolvedValue();
      joinOverHls();

      // ending the live sets the call's ended_at, not the session's
      setSession({ live_ended_at: 1 });
      expect(leave).not.toHaveBeenCalled();

      // e.g. the re-watch after the WS reconnects, the event lost meanwhile
      setSession({ live_ended_at: 1, ended_at: 2 });
      expect(leave).toHaveBeenCalledTimes(1);
      expect(leave).toHaveBeenCalledWith(
        expect.objectContaining({ reason: 'ended' }),
      );
    });

    it('does not leave a WebRTC call when the session ends', async () => {
      await call.setup();
      const leave = vi.spyOn(call, 'leave').mockResolvedValue();

      // the `call.ended` event handles that case
      setSession({ ended_at: 2 });
      expect(leave).not.toHaveBeenCalled();
    });

    it('leaves when the live ends and it may not stay backstage', async () => {
      await call.setup();
      const leave = vi.spyOn(call, 'leave').mockResolvedValue();
      joinOverHls();

      call.state.setBackstage(false); // live
      expect(leave).not.toHaveBeenCalled();
      call.state.setBackstage(true); // the host stopped the live
      expect(leave).toHaveBeenCalledTimes(1);
    });

    it('stays when the live ends and it may join backstage', async () => {
      await call.setup();
      const leave = vi.spyOn(call, 'leave').mockResolvedValue();
      call.permissionsContext.setPermissions([OwnCapability.JOIN_BACKSTAGE]);
      joinOverHls();

      call.state.setBackstage(false);
      call.state.setBackstage(true);
      expect(leave).not.toHaveBeenCalled();
    });

    it('does not leave a WebRTC call going backstage: SFU events handle it', async () => {
      await call.setup();
      const leave = vi.spyOn(call, 'leave').mockResolvedValue();
      call.state.setPlaybackType({ type: 'webrtc' });

      call.state.setBackstage(false);
      call.state.setBackstage(true);
      expect(leave).not.toHaveBeenCalled();
    });

    it('stops watching the session once it leaves', async () => {
      await call.setup();
      joinOverHls();
      await call.leave();
      const leave = vi.spyOn(call, 'leave');

      setSession({ ended_at: 2 });
      expect(leave).not.toHaveBeenCalled();
    });

    it('neither goes offline nor reconnects on network changes', async () => {
      await call.setup();
      joinOverHls();
      // as after a WebRTC join, so only the HLS check stops the handling
      (call as any).hasJoinedOnce = true;
      const handleNetworkChanged = vi.spyOn(
        (call as any).offlineState,
        'handleNetworkChanged',
      );

      call.streamClient.dispatchEvent({
        type: 'network.changed',
        online: false,
      });
      call.streamClient.dispatchEvent({
        type: 'network.changed',
        online: true,
      });

      expect(handleNetworkChanged).not.toHaveBeenCalled();
      expect(call.state.callingState).toBe(CallingState.JOINED);
    });
  });

  describe('bindHlsVideoElement', () => {
    beforeEach(() => joinOverHls());

    it('throws when the call is not on HLS playback', () => {
      const { Hls } = createFakeHls();

      expect(() =>
        createCall().bindHlsVideoElement(createVideo(), Hls),
      ).toThrow('The call is not on HLS playback');
    });

    it('keeps the player state in the call state', () => {
      const { Hls } = createFakeHls();
      const video = createVideo();
      const unbind = call.bindHlsVideoElement(video, Hls);
      expect(call.state.hlsPlaybackState).toBe('loading');

      dispatchVideoEvent(video, 'playing');
      dispatchVideoEvent(video, 'waiting');
      expect(call.state.hlsPlaybackState).toBe('buffering');

      unbind();
      dispatchVideoEvent(video, 'playing');
      expect(call.state.hlsPlaybackState).toBeUndefined();
    });

    it('keeps the player error in the call state', () => {
      const { Hls, instances } = createFakeHls();
      const video = createVideo();
      const unbind = call.bindHlsVideoElement(video, Hls);
      dispatchVideoEvent(video, 'playing');

      instances[0].emit(Hls.Events.ERROR, {
        fatal: true,
        type: Hls.ErrorTypes.MEDIA_ERROR,
        details: 'bufferAppendError',
      });
      expect(call.state.hlsPlaybackError).toBeUndefined(); // recovered once
      instances[0].emit(Hls.Events.ERROR, {
        fatal: true,
        type: Hls.ErrorTypes.MEDIA_ERROR,
        details: 'bufferAppendError',
      });
      expect(call.state.hlsPlaybackError).toBeInstanceOf(HlsPlaybackError);
      expect(call.state.hlsPlaybackError?.code).toBe('bufferAppendError');
      // the last state stays next to the error, as on Android
      expect(call.state.hlsPlaybackState).toBe('playing');

      unbind();
      expect(call.state.hlsPlaybackError).toBeUndefined();
    });

    it('marks blocked autoplay like blocked WebRTC audio', async () => {
      const { Hls, instances } = createFakeHls();
      const video = createVideo();
      video.play = vi
        .fn()
        .mockRejectedValueOnce(autoplayBlocked())
        .mockResolvedValue(undefined);
      call.bindHlsVideoElement(video, Hls);
      const blocked = () =>
        getCurrentValue(call.blockedAudioTracker.autoplayBlocked$);

      instances[0].emit(Hls.Events.MANIFEST_PARSED);
      await vi.waitFor(() => expect(blocked()).toBe(true));
      expect(call.state.hlsPlaybackError).toBeUndefined();

      await call.resumeAudio();
      expect(video.play).toHaveBeenCalledTimes(2);
      expect(blocked()).toBe(false);
    });

    it('unmarks blocked autoplay when unregistered', async () => {
      const { Hls, instances } = createFakeHls();
      const video = createVideo();
      video.play = vi.fn().mockRejectedValue(autoplayBlocked());
      const unbind = call.bindHlsVideoElement(video, Hls);
      instances[0].emit(Hls.Events.MANIFEST_PARSED);
      await vi.waitFor(() =>
        expect(call.blockedAudioTracker.isBlocked(video)).toBe(true),
      );

      unbind();

      expect(call.blockedAudioTracker.isBlocked(video)).toBe(false);
    });

    it('follows the speaker device and volume', () => {
      Object.defineProperty(call.speaker.state, 'isDeviceSelectionSupported', {
        value: true,
      });
      const { Hls } = createFakeHls();
      const video = createVideo();
      video.setSinkId = vi.fn().mockResolvedValue(undefined);
      const unbind = call.bindHlsVideoElement(video, Hls);

      call.speaker.select('headphones');
      call.speaker.setVolume(0.3);
      expect(video.setSinkId).toHaveBeenLastCalledWith('headphones');
      expect(video.volume).toBe(0.3);

      unbind();
      call.speaker.select('speaker');
      call.speaker.setVolume(0.8);
      expect(video.setSinkId).toHaveBeenLastCalledWith('headphones');
      expect(video.volume).toBe(0.3);
    });

    it('keeps following the speaker across a broadcast restart', () => {
      const { Hls } = createFakeHls();
      const video = createVideo();
      const unbind = call.bindHlsVideoElement(video, Hls);

      call.state.setPlaybackType({
        type: 'hls',
        playlistUrl: 'https://cdn.example.com/restarted.m3u8',
      });
      call.speaker.setVolume(0.4);
      expect(video.volume).toBe(0.4);

      unbind();
      call.speaker.setVolume(0.9);
      expect(video.volume).toBe(0.4);
    });

    it('cleans up when the player fails to start', () => {
      const { Hls } = createFakeHls();
      const Throwing = class extends Hls {
        attachMedia = vi.fn(() => {
          throw new Error('attach failed');
        });
      };
      const video = createVideo();

      expect(() => call.bindHlsVideoElement(video, Throwing)).toThrow(
        'attach failed',
      );
      expect(call.state.hlsPlaybackState).toBeUndefined();
      call.speaker.setVolume(0.2);
      expect(video.volume).toBe(1);
    });

    it('follows a restarted broadcast to its new URL', () => {
      const { Hls, instances } = createFakeHls();
      const video = createVideo();
      const unbind = call.bindHlsVideoElement(video, Hls);

      const restartedUrl = 'https://cdn.example.com/restarted.m3u8';
      call.state.setPlaybackType({ type: 'hls', playlistUrl: restartedUrl });

      expect(instances[0].destroy).toHaveBeenCalledTimes(1);
      expect(instances[1].loadSource).toHaveBeenCalledWith(restartedUrl);
      expect(instances[1].attachMedia).toHaveBeenCalledWith(video);

      unbind();
      expect(instances[1].destroy).toHaveBeenCalledTimes(1);
      call.state.setPlaybackType({ type: 'hls', playlistUrl: PLAYLIST_URL });
      expect(instances).toHaveLength(2);
    });

    it('replaces the previous player', async () => {
      const { Hls, instances } = createFakeHls();
      const first = call.bindHlsVideoElement(createVideo(), Hls);
      const second = createVideo();
      call.bindHlsVideoElement(second, Hls);
      expect(instances[0].destroy).toHaveBeenCalledTimes(1);

      // the first player's late cleanup leaves the new one alone
      dispatchVideoEvent(second, 'playing');
      first();
      expect(call.state.hlsPlaybackState).toBe('playing');

      await call.leave();
      expect(instances[1].destroy).toHaveBeenCalledTimes(1);
      expect(call.state.hlsPlaybackState).toBeUndefined();
    });

    /** Joins over HLS with this stats token and these stats options. */
    const joinWithStats = (statsToken: string | undefined, enabled = true) =>
      joinOverHls(
        { stats_token: statsToken },
        { enable_hls_stats: enabled, reporting_hls_interval_ms: 3_600_000 },
      );
    /** The bodies of the call's `hls_stats` requests. */
    const captureReports = () => {
      const reports: any[] = [];
      vi.spyOn((call as any).streamClient, 'doAxiosRequest').mockImplementation(
        async (...args: any[]) => {
          reports.push(args[2]);
        },
      );
      return reports;
    };

    it('reports no stats when they are off or unsigned', async () => {
      const reports = captureReports();
      const { Hls } = createFakeHls();
      for (const join of [
        () => joinWithStats('token', false),
        () => joinWithStats(undefined),
      ]) {
        join();
        const video = createVideo();
        const unbind = call.bindHlsVideoElement(video, Hls);
        dispatchVideoEvent(video, 'playing');
        unbind();
      }

      await new Promise((resolve) => setTimeout(resolve, 0));
      expect(reports).toEqual([]);
    });

    it('sends `started` as the player starts, before the first frame', async () => {
      const reports = captureReports();
      joinWithStats('token');
      const { Hls } = createFakeHls();
      call.bindHlsVideoElement(createVideo(), Hls);

      // still loading: no frame yet
      await vi.waitFor(() => expect(reports).toHaveLength(1));
      expect(reports[0]).toMatchObject({ type: 'started', events: [] });
    });

    it('reports stats for a player registered as the call turns to HLS', async () => {
      const reports = captureReports();
      call.state.setPlaybackType({ type: 'webrtc' });
      const { Hls } = createFakeHls();
      const video = createVideo();
      call.state.playbackType$.subscribe(({ type }) => {
        if (type === 'hls') call.bindHlsVideoElement(video, Hls);
      });

      joinWithStats('token');
      dispatchVideoEvent(video, 'playing');

      await vi.waitFor(() => expect(reports).toHaveLength(1));
      expect(reports[0].type).toBe('started');
    });

    it('reports stats with the player sample and its errors', async () => {
      const reports = captureReports();
      joinWithStats('token');
      const { Hls, instances } = createFakeHls();
      const video = createVideo();
      const unbind = call.bindHlsVideoElement(video, Hls);
      // a 4 s segment of 1.5 MB: 3,000 kbps
      instances[0].emit(Hls.Events.FRAG_BUFFERED, {
        id: 'main',
        frag: { duration: 4 },
        part: null,
        stats: { loaded: 1_500_000 },
      });

      dispatchVideoEvent(video, 'playing');
      instances[0].emit(Hls.Events.ERROR, {
        fatal: true,
        type: Hls.ErrorTypes.NETWORK_ERROR,
        details: 'levelParsingError',
      });
      unbind();

      await vi.waitFor(() => expect(reports).toHaveLength(2));
      expect(reports[0].type).toBe('started');
      expect(reports[1]).toMatchObject({
        type: 'ended',
        end_reason: 'error',
        error_code: 'levelParsingError',
        stats: { bitrate_kbps: 3_000 },
      });
    });
  });

  describe('bindHlsPlayer', () => {
    beforeEach(() => joinOverHls());

    /** A player that records what the call does with it. */
    const createFakePlayer = () => {
      const players: Array<
        HlsPlayer & {
          url: string;
          callbacks: HlsPlayerCallbacks;
          volume: number | undefined;
        }
      > = [];
      const createPlayer = vi.fn(
        (url: string, callbacks: HlsPlayerCallbacks) => {
          const player = {
            url,
            callbacks,
            volume: undefined as number | undefined,
            stats: new HlsStatsTracer(),
            start: vi.fn(() => callbacks.onStateChange('loading')),
            destroy: vi.fn(),
            getMetrics: vi.fn(() => ({})),
            setVolume: vi.fn((volume: number) => {
              player.volume = volume;
            }),
          };
          players.push(player);
          return player;
        },
      );
      return { createPlayer, players };
    };

    it('throws when the call is not on HLS playback', () => {
      const { createPlayer } = createFakePlayer();

      expect(() => createCall().bindHlsPlayer(createPlayer)).toThrow(
        'The call is not on HLS playback',
      );
      expect(createPlayer).not.toHaveBeenCalled();
    });

    it('starts a player on the granted playlist', () => {
      const { createPlayer, players } = createFakePlayer();
      call.bindHlsPlayer(createPlayer);

      expect(players).toHaveLength(1);
      expect(players[0].url).toBe(PLAYLIST_URL);
      expect(players[0].start).toHaveBeenCalledOnce();
      expect(call.state.hlsPlaybackState).toBe('loading');
    });

    it('keeps the player state and error in the call state', () => {
      const { createPlayer, players } = createFakePlayer();
      call.bindHlsPlayer(createPlayer);
      const { callbacks } = players[0];

      callbacks.onStateChange('playing');
      expect(call.state.hlsPlaybackState).toBe('playing');

      const error = new HlsPlaybackError('network');
      callbacks.onError(error);
      expect(call.state.hlsPlaybackError).toBe(error);

      callbacks.onStateChange('playing');
      expect(call.state.hlsPlaybackError).toBeUndefined();
    });

    it('follows the speaker volume, without an output device to select', () => {
      Object.defineProperty(call.speaker.state, 'isDeviceSelectionSupported', {
        value: true,
      });
      const { createPlayer, players } = createFakePlayer();
      call.bindHlsPlayer(createPlayer);
      expect(players[0].volume).toBe(1);

      call.speaker.select('headphones');
      call.speaker.setVolume(0.3);
      expect(players[0].volume).toBe(0.3);
    });

    it('ignores blocked autoplay from a player without a media element', () => {
      const { createPlayer, players } = createFakePlayer();
      call.bindHlsPlayer(createPlayer);

      players[0].callbacks.onAutoplayBlocked();
      expect(getCurrentValue(call.blockedAudioTracker.autoplayBlocked$)).toBe(
        false,
      );
    });

    it('plays a restarted broadcast in a new player, on the speaker volume', () => {
      const { createPlayer, players } = createFakePlayer();
      call.bindHlsPlayer(createPlayer);
      call.speaker.setVolume(0.4);

      const restartedUrl = 'https://cdn.example.com/restarted.m3u8';
      call.state.setPlaybackType({ type: 'hls', playlistUrl: restartedUrl });

      expect(players).toHaveLength(2);
      expect(players[0].destroy).toHaveBeenCalledOnce();
      expect(players[1].url).toBe(restartedUrl);
      expect(players[1].start).toHaveBeenCalledOnce();
      expect(players[1].volume).toBe(0.4);

      call.speaker.setVolume(0.6);
      expect(players[0].volume).toBe(0.4);
      expect(players[1].volume).toBe(0.6);
    });

    it('stops the player when unbound, and when the call leaves', async () => {
      const { createPlayer, players } = createFakePlayer();
      const unbind = call.bindHlsPlayer(createPlayer);
      unbind();

      expect(players[0].destroy).toHaveBeenCalledOnce();
      expect(call.state.hlsPlaybackState).toBeUndefined();

      call.bindHlsPlayer(createPlayer);
      await call.leave();
      expect(players[1].destroy).toHaveBeenCalledOnce();
    });

    it('reports the stats the player traces', async () => {
      const reports: any[] = [];
      vi.spyOn(call.streamClient, 'doAxiosRequest').mockImplementation(
        async (_method, _url, report) => {
          reports.push(report);
          return {} as never;
        },
      );
      joinOverHls(
        { stats_token: 'token' },
        { enable_hls_stats: true, reporting_hls_interval_ms: 3_600_000 },
      );
      const { createPlayer, players } = createFakePlayer();
      const unbind = call.bindHlsPlayer(createPlayer);
      const { stats, callbacks } = players[0];
      // the player feeds its own tracer: a 4 s segment of 1.5 MB
      stats.onSegment(1_500_000, 4);
      stats.fail('network');
      callbacks.onError(new HlsPlaybackError('network'));
      unbind();

      await vi.waitFor(() => expect(reports).toHaveLength(2));
      expect(reports[0].type).toBe('started');
      expect(reports[1]).toMatchObject({
        type: 'ended',
        end_reason: 'error',
        error_code: 'network',
        stats: { bitrate_kbps: 3_000 },
      });
    });
  });
});
