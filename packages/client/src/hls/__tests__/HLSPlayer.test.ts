/**
 * @vitest-environment happy-dom
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HLSPlayer } from '../HLSPlayer';
import {
  autoplayBlocked,
  createFakeHls,
  createVideo,
  dispatchVideoEvent,
  PLAYLIST_URL,
  timeRanges,
} from './mocks';

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const setVideo = (video: HTMLVideoElement, values: Record<string, unknown>) => {
  for (const [key, value] of Object.entries(values)) {
    Object.defineProperty(video, key, { configurable: true, value });
  }
};

describe('HLSPlayer', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('plays the playlist with hls.js', () => {
    const { Hls, instances } = createFakeHls();
    const video = createVideo();

    const player = new HLSPlayer(Hls, video, PLAYLIST_URL);
    player.start();
    player.start();

    expect(instances).toHaveLength(1);
    expect(instances[0].loadSource).toHaveBeenCalledWith(PLAYLIST_URL);
    expect(instances[0].attachMedia).toHaveBeenCalledWith(video);

    instances[0].emit(Hls.Events.MANIFEST_PARSED);
    expect(video.play).toHaveBeenCalled();
  });

  it('falls back to native playback when hls.js is not supported', () => {
    const { Hls, instances } = createFakeHls(false);
    const video = createVideo();
    vi.spyOn(video, 'canPlayType').mockReturnValue('maybe');

    const player = new HLSPlayer(Hls, video, PLAYLIST_URL);
    player.start();
    player.start();

    expect(instances).toHaveLength(0);
    expect(video.src).toBe(PLAYLIST_URL);
    expect(video.play).toHaveBeenCalledTimes(1);
  });

  it('retries loads until they succeed, but not a 4xx', () => {
    const { Hls, instances } = createFakeHls();
    new HLSPlayer(Hls, createVideo(), PLAYLIST_URL).start();
    const { config } = instances[0];

    for (const policy of [
      config.manifestLoadPolicy,
      config.playlistLoadPolicy,
      config.fragLoadPolicy,
    ]) {
      const { errorRetry, timeoutRetry } = policy.default;
      expect(errorRetry.maxNumRetry).toBe(Infinity);
      expect(timeoutRetry.maxNumRetry).toBe(Infinity);

      const shouldRetry = (
        response: { code: number } | undefined,
        retry = false,
      ) => errorRetry.shouldRetry(errorRetry, 0, false, response, retry);
      expect(shouldRetry({ code: 0 })).toBe(true);
      expect(shouldRetry({ code: 503 })).toBe(true);
      expect(shouldRetry({ code: 408 })).toBe(true);
      expect(shouldRetry({ code: 429 })).toBe(true);
      expect(shouldRetry({ code: 403 })).toBe(false);
      expect(shouldRetry({ code: 404 })).toBe(false);
      // no HTTP status: hls.js decides
      expect(shouldRetry(undefined, true)).toBe(true);
      expect(shouldRetry(undefined, false)).toBe(false);
    }
    expect(config.initialLiveManifestSize).toBe(1);
    expect(config.liveMaxLatencyDurationCount).toBe(6);
    expect(config.backBufferLength).toBe(10);
  });

  it('caps the quality to the size of its <video>', () => {
    const { Hls, instances } = createFakeHls();
    new HLSPlayer(Hls, createVideo(), PLAYLIST_URL).start();
    expect(instances[0].config.capLevelToPlayerSize).toBe(true);
  });

  it('fails once when a playlist answers with a 4xx', () => {
    const { Hls, instances } = createFakeHls();
    const onError = vi.fn();
    new HLSPlayer(Hls, createVideo(), PLAYLIST_URL, { onError }).start();
    const hls = instances[0];
    const playlistError = (code: number) => ({
      type: Hls.ErrorTypes.NETWORK_ERROR,
      details: 'levelLoadError',
      fatal: false,
      response: { code },
    });

    hls.emit(Hls.Events.ERROR, playlistError(503));
    expect(onError).not.toHaveBeenCalled();

    hls.emit(Hls.Events.ERROR, playlistError(404));
    hls.emit(Hls.Events.ERROR, playlistError(404));
    expect(hls.stopLoad).toHaveBeenCalled();
    expect(onError).toHaveBeenCalledTimes(1);
    expect(onError.mock.calls[0][0]).toMatchObject({
      message: 'HLS playback failed: levelLoadError 404',
      code: 'levelLoadError 404',
    });
  });

  it('feeds its stats tracer before the callbacks run, and stops it on failure', () => {
    const { Hls, instances } = createFakeHls();
    const video = createVideo();
    const seen: unknown[] = [];
    const player = new HLSPlayer(Hls, video, PLAYLIST_URL, {
      // the stats reporter reads the tracer from these callbacks
      onStateChange: () => seen.push(player.stats.sample().stall_count),
      onError: () => seen.push('error'),
    });
    player.start();

    dispatchVideoEvent(video, 'playing');
    dispatchVideoEvent(video, 'waiting'); // a stall
    // the initial loading, the first frame, the stall
    expect(seen).toEqual([0, 0, 1]);

    instances[0].emit(Hls.Events.ERROR, {
      type: Hls.ErrorTypes.NETWORK_ERROR,
      details: 'manifestLoadError',
      fatal: true,
    });
    expect(seen).toEqual([0, 0, 1, 'error']);
    expect(
      player.stats.take().snapshot.map(([type, , data]) => ({ type, data })),
    ).toEqual([
      { type: 'first_frame', data: null },
      { type: 'stall_start', data: null },
      // the failure ends the stall: nothing more is counted. It's no
      // timeline event: the `ended` report carries it
      expect.objectContaining({ type: 'stall_end' }),
    ]);
    expect(player.stats.getErrorCode()).toBe('manifestLoadError');
  });

  it('feeds its tracer the buffered segments of the main stream', () => {
    const { Hls, instances } = createFakeHls();
    const player = new HLSPlayer(Hls, createVideo(), PLAYLIST_URL);
    player.start();
    const buffered = (id: string, loaded: number, duration: number) =>
      instances[0].emit(Hls.Events.FRAG_BUFFERED, {
        id,
        frag: { duration },
        part: null,
        stats: { loaded },
      });

    buffered('main', 3_000_000, 6);
    buffered('audio', 500_000, 6); // a separate audio track isn't the video
    expect(player.stats.sample().bitrate_kbps).toBe(4_000);
  });

  it('records the network errors hls.js retries, not its other warnings', () => {
    const { Hls, instances } = createFakeHls();
    const player = new HLSPlayer(Hls, createVideo(), PLAYLIST_URL);
    player.start();
    instances[0].emit(Hls.Events.ERROR, {
      type: Hls.ErrorTypes.MEDIA_ERROR,
      details: 'bufferStalledError',
      fatal: false,
    });
    expect(player.stats.getErrorCode()).toBeUndefined();

    instances[0].emit(Hls.Events.ERROR, {
      type: Hls.ErrorTypes.NETWORK_ERROR,
      details: 'levelLoadError',
      fatal: false,
      response: { code: 500 },
    });
    expect(player.stats.getErrorCode()).toBe('levelLoadError 500');
  });

  it('codes a playlist that loaded but failed to parse without its 200', () => {
    const { Hls, instances } = createFakeHls();
    const player = new HLSPlayer(Hls, createVideo(), PLAYLIST_URL);
    player.start();
    const parsingError = (fatal: boolean) => ({
      type: Hls.ErrorTypes.NETWORK_ERROR,
      details: 'levelParsingError',
      fatal,
      response: { code: 200 },
    });

    instances[0].emit(Hls.Events.ERROR, parsingError(false));
    instances[0].emit(Hls.Events.ERROR, parsingError(true));

    expect(player.stats.getErrorCode()).toBe('levelParsingError');
    // the retried parse is on the timeline; the failure is the end reason
    expect(
      player.stats.take().snapshot.map(([type, , data]) => ({ type, data })),
    ).toEqual([{ type: 'error', data: { code: 'levelParsingError' } }]);
  });

  describe('a stream that never plays', () => {
    beforeEach(() => {
      vi.useFakeTimers();
    });
    afterEach(() => {
      vi.useRealTimers();
    });

    it('fails with load_timeout after 60 s without a first frame', () => {
      const { Hls, instances } = createFakeHls();
      const onError = vi.fn();
      new HLSPlayer(Hls, createVideo(), PLAYLIST_URL, { onError }).start();

      vi.advanceTimersByTime(59_999);
      expect(onError).not.toHaveBeenCalled();
      vi.advanceTimersByTime(1);
      expect(onError.mock.calls[0][0]).toMatchObject({ code: 'load_timeout' });
      expect(instances[0].stopLoad).toHaveBeenCalled();
    });

    it('does not time out once it played, or once destroyed', () => {
      const { Hls } = createFakeHls();
      const onError = vi.fn();
      const video = createVideo();
      new HLSPlayer(Hls, video, PLAYLIST_URL, { onError }).start();
      dispatchVideoEvent(video, 'playing');

      const other = new HLSPlayer(Hls, createVideo(), PLAYLIST_URL, {
        onError,
      });
      other.start();
      other.destroy();

      vi.advanceTimersByTime(120_000);
      expect(onError).not.toHaveBeenCalled();
    });

    it('does not time out while autoplay is blocked', async () => {
      const { Hls, instances } = createFakeHls();
      const onError = vi.fn();
      const video = createVideo();
      video.play = vi.fn().mockRejectedValue(autoplayBlocked());
      new HLSPlayer(Hls, video, PLAYLIST_URL, { onError }).start();
      instances[0].emit(Hls.Events.MANIFEST_PARSED);
      await vi.advanceTimersByTimeAsync(0); // the blocked `play()`

      await vi.advanceTimersByTimeAsync(120_000);
      expect(onError).not.toHaveBeenCalled();
    });
  });

  it('leaves a segment 4xx to hls.js', () => {
    const { Hls, instances } = createFakeHls();
    const onError = vi.fn();
    new HLSPlayer(Hls, createVideo(), PLAYLIST_URL, { onError }).start();
    const hls = instances[0];
    const segmentError = (fatal: boolean) => ({
      type: Hls.ErrorTypes.NETWORK_ERROR,
      details: 'fragLoadError',
      fatal,
      response: { code: 404 },
    });

    hls.emit(Hls.Events.ERROR, segmentError(false));
    expect(hls.stopLoad).not.toHaveBeenCalled();
    expect(onError).not.toHaveBeenCalled();

    hls.emit(Hls.Events.ERROR, segmentError(true));
    expect(onError.mock.calls[0][0]).toMatchObject({ code: 'fragLoadError' });
  });

  it('recovers from one media error and fails on the next', () => {
    const { Hls, instances } = createFakeHls();
    const onError = vi.fn();
    new HLSPlayer(Hls, createVideo(), PLAYLIST_URL, { onError }).start();
    const hls = instances[0];
    const mediaError = {
      fatal: true,
      type: Hls.ErrorTypes.MEDIA_ERROR,
      details: 'bufferStalledError',
    };

    hls.emit(Hls.Events.ERROR, mediaError);
    expect(hls.recoverMediaError).toHaveBeenCalledTimes(1);
    expect(onError).not.toHaveBeenCalled();

    hls.emit(Hls.Events.ERROR, mediaError);
    expect(onError).toHaveBeenCalledTimes(1);
  });

  it('reports blocked autoplay as paused, not as an error', async () => {
    const { Hls, instances } = createFakeHls();
    const video = createVideo();
    video.play = vi.fn().mockRejectedValue(autoplayBlocked());
    const onError = vi.fn();
    const onAutoplayBlocked = vi.fn();
    const onStateChange = vi.fn();
    new HLSPlayer(Hls, video, PLAYLIST_URL, {
      onError,
      onAutoplayBlocked,
      onStateChange,
    }).start();

    instances[0].emit(Hls.Events.MANIFEST_PARSED);
    await flush();

    expect(onAutoplayBlocked).toHaveBeenCalledTimes(1);
    expect(onStateChange).toHaveBeenLastCalledWith('paused');
    expect(onError).not.toHaveBeenCalled();

    // hls.js moves to its start position while the stream waits
    video.dispatchEvent(new Event('seeking'));
    expect(onStateChange).toHaveBeenLastCalledWith('paused');

    dispatchVideoEvent(video, 'playing');
    expect(onStateChange).toHaveBeenLastCalledWith('playing');
  });

  it('ignores errors and blocked autoplay once it has failed', async () => {
    const { Hls, instances } = createFakeHls();
    const video = createVideo();
    let rejectPlay!: (err: Error) => void;
    video.play = vi.fn(
      () => new Promise<void>((_, reject) => (rejectPlay = reject)),
    );
    const onError = vi.fn();
    const onAutoplayBlocked = vi.fn();
    new HLSPlayer(Hls, video, PLAYLIST_URL, {
      onError,
      onAutoplayBlocked,
    }).start();
    const hls = instances[0];
    hls.emit(Hls.Events.MANIFEST_PARSED);

    hls.emit(Hls.Events.ERROR, {
      fatal: true,
      type: Hls.ErrorTypes.NETWORK_ERROR,
      details: 'levelParsingError',
    });
    hls.emit(Hls.Events.ERROR, {
      fatal: true,
      type: Hls.ErrorTypes.MEDIA_ERROR,
      details: 'bufferAppendError',
    });
    rejectPlay(autoplayBlocked());
    await flush();

    expect(onError).toHaveBeenCalledTimes(1);
    expect(hls.recoverMediaError).not.toHaveBeenCalled();
    expect(onAutoplayBlocked).not.toHaveBeenCalled();
  });

  it('measures the buffer and the distance to the live edge', () => {
    const { Hls } = createFakeHls();
    const video = createVideo();
    const player = new HLSPlayer(Hls, video, PLAYLIST_URL);
    const sample = (currentTime: number, buffered: TimeRanges) => {
      setVideo(video, {
        currentTime,
        buffered,
        seekable: timeRanges([20, 50]),
      });
      return player.getMetrics();
    };

    expect(sample(40, timeRanges([30, 46]))).toMatchObject({
      buffer_length_ms: 6_000,
      live_latency_ms: 10_000,
    });
    // behind the start of the live window
    expect(sample(10, timeRanges([8, 12]))).toMatchObject({
      buffer_length_ms: 2_000,
      live_latency_ms: 40_000,
    });
  });

  it('measures the delay from the recording time when the playlist has it', () => {
    vi.useFakeTimers({ now: new Date('2026-11-30T14:00:11.500Z') });
    try {
      const { Hls, instances } = createFakeHls();
      const video = createVideo();
      const player = new HLSPlayer(Hls, video, PLAYLIST_URL);
      player.start();
      setVideo(video, {
        currentTime: 40,
        buffered: timeRanges([30, 46]),
        seekable: timeRanges([20, 50]),
      });

      // no #EXT-X-PROGRAM-DATE-TIME: behind the newest segment
      expect(player.getMetrics().live_latency_ms).toBe(10_000);

      // the frame on screen was recorded at 14:00:00
      instances[0].playingDate = new Date('2026-11-30T14:00:00.000Z');
      expect(player.getMetrics().live_latency_ms).toBe(11_500);

      // a viewer clock behind the recording clock isn't a negative delay
      instances[0].playingDate = new Date('2026-11-30T14:00:20.000Z');
      expect(player.getMetrics().live_latency_ms).toBe(0);
    } finally {
      vi.useRealTimers();
    }
  });

  describe('state', () => {
    /**
     * A started player on a fresh video, and the states it reports after the
     * initial `loading`.
     */
    const setup = () => {
      const { Hls, instances } = createFakeHls();
      const video = createVideo();
      const states: string[] = [];
      new HLSPlayer(Hls, video, PLAYLIST_URL, {
        onStateChange: (state) => states.push(state),
      }).start();
      // the player reports its initial state when it starts
      expect(states).toEqual(['loading']);
      states.length = 0;
      return { Hls, hls: instances[0], video, states };
    };

    it('follows the video', () => {
      const { video, states } = setup();
      video.controls = true; // the viewer pauses: no auto-resume
      for (const event of ['playing', 'waiting', 'playing', 'pause', 'ended']) {
        dispatchVideoEvent(video, event);
      }
      expect(states).toEqual([
        'playing',
        'buffering',
        'playing',
        'paused',
        'ended',
      ]);
    });

    it('stays loading until the first frame', () => {
      const { video, states } = setup();
      dispatchVideoEvent(video, 'waiting');
      dispatchVideoEvent(video, 'seeking');
      dispatchVideoEvent(video, 'playing');
      dispatchVideoEvent(video, 'waiting');
      expect(states).toEqual(['playing', 'buffering']);
    });

    it('ignores `playing` while autoplay is blocked (Safari)', () => {
      const { video, states } = setup();
      // what Safari fires when it refuses play()
      dispatchVideoEvent(video, 'play');
      dispatchVideoEvent(video, 'pause');
      video.dispatchEvent(new Event('playing')); // while still paused
      expect(states).toEqual(['paused']);

      dispatchVideoEvent(video, 'play');
      dispatchVideoEvent(video, 'playing');
      expect(states).toEqual(['paused', 'playing']);
    });

    it('plays on after a seek, with or without `playing` (Safari)', () => {
      const { video, states } = setup();
      dispatchVideoEvent(video, 'playing');
      dispatchVideoEvent(video, 'seeking');
      setVideo(video, { readyState: 1 });
      dispatchVideoEvent(video, 'seeked'); // no data yet: waits for `playing`
      expect(states).toEqual(['playing', 'seeking']);

      dispatchVideoEvent(video, 'playing');
      dispatchVideoEvent(video, 'seeking');
      setVideo(video, { readyState: 4 });
      dispatchVideoEvent(video, 'seeked'); // buffered: no `playing` follows
      expect(states).toEqual([
        'playing',
        'seeking',
        'playing',
        'seeking',
        'playing',
      ]);
    });

    it('is paused again after a seek of a paused video (hls.js to the live edge)', () => {
      const { video, states } = setup();
      video.controls = true; // the viewer pauses: no auto-resume
      dispatchVideoEvent(video, 'playing');
      dispatchVideoEvent(video, 'pause');
      dispatchVideoEvent(video, 'seeking');
      dispatchVideoEvent(video, 'seeked');
      expect(states).toEqual(['playing', 'paused', 'seeking', 'paused']);
    });

    it('is still loading after a seek before the first frame', () => {
      const { video, states } = setup();
      // hls.js seeks to its start position while the video is still paused
      dispatchVideoEvent(video, 'seeking');
      dispatchVideoEvent(video, 'seeked');
      expect(states).toEqual([]);
    });

    it('stays seeking while a seek waits for data, and counts no stall', () => {
      const { Hls, instances } = createFakeHls();
      const video = createVideo();
      const states: string[] = [];
      const player = new HLSPlayer(Hls, video, PLAYLIST_URL, {
        onStateChange: (state) => states.push(state),
      });
      player.start();
      expect(instances).toHaveLength(1);

      dispatchVideoEvent(video, 'playing');
      dispatchVideoEvent(video, 'seeking');
      dispatchVideoEvent(video, 'waiting'); // the new position isn't buffered
      dispatchVideoEvent(video, 'playing');

      expect(states).toEqual(['loading', 'playing', 'seeking', 'playing']);
      expect(player.stats.sample().stall_count).toBe(0);
    });

    it('reports a stall while playing as buffering', () => {
      const { video, states } = setup();
      dispatchVideoEvent(video, 'playing');
      dispatchVideoEvent(video, 'waiting');

      expect(states).toEqual(['playing', 'buffering']);
    });

    it('reports no state once it has failed', () => {
      const { Hls, hls, video, states } = setup();
      hls.emit(Hls.Events.ERROR, {
        fatal: true,
        type: Hls.ErrorTypes.NETWORK_ERROR,
        details: 'levelParsingError',
      });
      dispatchVideoEvent(video, 'playing');
      expect(states).toEqual([]);
    });
  });

  describe('a pause from outside the app (headphones, media keys)', () => {
    /** A playing stream, and the states it reports from then on. */
    const setup = () => {
      const { Hls } = createFakeHls();
      const video = createVideo();
      const states: string[] = [];
      const onAutoplayBlocked = vi.fn();
      new HLSPlayer(Hls, video, PLAYLIST_URL, {
        onStateChange: (state) => states.push(state),
        onAutoplayBlocked,
      }).start();
      dispatchVideoEvent(video, 'playing');
      states.length = 0;
      vi.mocked(video.play).mockClear();
      return { video, states, onAutoplayBlocked };
    };

    afterEach(() => {
      delete (document as any).visibilityState;
      delete (document as any).pictureInPictureElement;
    });

    it('resumes without reporting paused', async () => {
      const { video, states } = setup();
      dispatchVideoEvent(video, 'pause');
      await flush();
      dispatchVideoEvent(video, 'playing');

      expect(video.play).toHaveBeenCalledTimes(1);
      expect(states).toEqual([]);
    });

    it.each([
      ['ended', (video: HTMLVideoElement) => setVideo(video, { ended: true })],
      ['with controls', (video: HTMLVideoElement) => (video.controls = true)],
      [
        'in Picture-in-Picture',
        (video: HTMLVideoElement) =>
          setVideo(document as any, { pictureInPictureElement: video }),
      ],
      [
        'in a hidden page',
        () => setVideo(document as any, { visibilityState: 'hidden' }),
      ],
    ])('does not resume %s', (_, arrange) => {
      const { video, states } = setup();
      arrange(video);
      dispatchVideoEvent(video, 'pause');

      expect(video.play).not.toHaveBeenCalled();
      expect(states).toEqual(['paused']);
    });

    it('reports paused and blocked autoplay when the browser refuses the resume', async () => {
      const { video, states, onAutoplayBlocked } = setup();
      video.play = vi.fn().mockRejectedValue(autoplayBlocked());
      dispatchVideoEvent(video, 'pause');
      await flush();
      expect(states).toEqual(['paused']);
      expect(onAutoplayBlocked).toHaveBeenCalledTimes(1);
    });

    it('gives up after 10 resumes in a row, and counts again after 1 s of playback', () => {
      vi.useFakeTimers();
      try {
        const { video, states } = setup();
        const pauseAndResume = () => {
          dispatchVideoEvent(video, 'pause');
          dispatchVideoEvent(video, 'playing');
        };

        // played for 1 s after each resume: no limit
        for (let i = 0; i < 12; i++) {
          pauseAndResume();
          vi.advanceTimersByTime(1_000);
        }
        expect(video.play).toHaveBeenCalledTimes(12);
        expect(states).toEqual([]);

        // paused again right after each resume
        vi.mocked(video.play).mockClear();
        for (let i = 0; i < 11; i++) pauseAndResume();
        expect(video.play).toHaveBeenCalledTimes(10);
        expect(states).toEqual(['paused', 'playing']);

        // 1 s of playback resets the count
        vi.advanceTimersByTime(1_000);
        dispatchVideoEvent(video, 'pause');
        expect(video.play).toHaveBeenCalledTimes(11);
      } finally {
        vi.useRealTimers();
      }
    });
  });
});
