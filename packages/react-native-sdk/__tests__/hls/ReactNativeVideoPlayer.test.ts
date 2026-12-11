import type {
  HlsPlaybackError,
  HlsPlaybackState,
} from '@stream-io/video-client';
import type { VideoRef } from 'react-native-video';
import {
  classifyVideoError,
  FIRST_FRAME_TIMEOUT_MS,
  getLiveLatencyMs,
  ReactNativeVideoPlayer,
} from '../../src/modules/hls';

jest.useFakeTimers();

const URL = 'https://hls.example.com/playlist.m3u8';

const createPlayer = () => {
  const states: HlsPlaybackState[] = [];
  const errors: HlsPlaybackError[] = [];
  const player = new ReactNativeVideoPlayer(URL, {
    onStateChange: (state) => states.push(state),
    onError: (error) => errors.push(error),
    onAutoplayBlocked: () => {},
  });
  player.start();
  return { player, states, errors };
};

const play = (player: ReactNativeVideoPlayer) =>
  player.handlePlaybackStateChanged({ isPlaying: true, isSeeking: false });

describe('ReactNativeVideoPlayer', () => {
  afterEach(() => {
    jest.clearAllTimers();
  });

  it('reports loading, then playing on the first frame', () => {
    const { player, states } = createPlayer();
    player.handleLoadStart();
    player.handleBuffer({ isBuffering: true });
    player.handleBuffer({ isBuffering: false });
    player.handleReadyForDisplay();

    expect(states).toEqual(['loading', 'playing']);
  });

  it('reports buffering after playing, and counts it as a stall', () => {
    const { player, states } = createPlayer();
    play(player);
    player.handleBuffer({ isBuffering: true });
    player.handlePlaybackStateChanged({ isPlaying: false, isSeeking: false });
    play(player);

    expect(states).toEqual(['loading', 'playing', 'buffering', 'playing']);
    expect(player.stats.sample().stall_count).toBe(1);
  });

  it('reports seeking, without buffering in between', () => {
    const { player, states } = createPlayer();
    play(player);
    player.handlePlaybackStateChanged({ isPlaying: false, isSeeking: true });
    player.handleBuffer({ isBuffering: true });
    play(player);

    expect(states).toEqual(['loading', 'playing', 'seeking', 'playing']);
  });

  it('reports paused only when the viewer pauses', () => {
    const { player, states } = createPlayer();
    play(player);
    player.setPaused(true);
    player.handlePlaybackStateChanged({ isPlaying: false, isSeeking: false });
    player.handleBuffer({ isBuffering: true });
    expect(states).toEqual(['loading', 'playing', 'paused']);

    player.setPaused(false);
    play(player);
    expect(states).toEqual([
      'loading',
      'playing',
      'paused',
      'buffering',
      'playing',
    ]);
  });

  it('reports ended, and stays ended', () => {
    const { player, states } = createPlayer();
    play(player);
    player.handleEnd();
    player.handlePlaybackStateChanged({ isPlaying: false, isSeeking: false });

    expect(states).toEqual(['loading', 'playing', 'ended']);
  });

  it('fails with load_timeout when the first frame never comes', () => {
    const { player, errors } = createPlayer();
    jest.advanceTimersByTime(FIRST_FRAME_TIMEOUT_MS);

    expect(errors.map((e) => e.code)).toEqual(['load_timeout']);
    expect(player.stats.getErrorCode()).toBe('load_timeout');
  });

  it('does not time out once playing', () => {
    const { player, errors } = createPlayer();
    play(player);
    jest.advanceTimersByTime(FIRST_FRAME_TIMEOUT_MS);

    expect(errors).toEqual([]);
  });

  it('reloads after a network error, with backoff', () => {
    const { player, errors } = createPlayer();
    const reloads = () => player.getSnapshot().reloadKey;
    const networkError = { error: { errorCode: '2001' } };

    player.handleError(networkError);
    jest.advanceTimersByTime(999);
    expect(reloads()).toBe(0);
    jest.advanceTimersByTime(1);
    expect(reloads()).toBe(1);

    player.handleError(networkError);
    jest.advanceTimersByTime(1999);
    expect(reloads()).toBe(1);
    jest.advanceTimersByTime(1);
    expect(reloads()).toBe(2);

    expect(errors).toEqual([]);
    expect(player.stats.getErrorCode()).toBe('network 2001');
  });

  it('resets the backoff once playing again', () => {
    const { player } = createPlayer();
    const networkError = { error: { errorCode: '2001' } };
    player.handleError(networkError);
    jest.advanceTimersByTime(1000);
    player.handleError(networkError);
    jest.advanceTimersByTime(2000);
    play(player);

    player.handleError(networkError);
    jest.advanceTimersByTime(1000);
    expect(player.getSnapshot().reloadKey).toBe(3);
  });

  it('buffers while reloading after it played', () => {
    const { player, states } = createPlayer();
    play(player);
    player.handleError({ error: { errorCode: '2001' } });

    expect(states).toEqual(['loading', 'playing', 'buffering']);
  });

  it('fails on an error that a reload does not fix, and ignores later events', () => {
    const { player, states, errors } = createPlayer();
    play(player);
    player.handleError({ error: { errorCode: '4001' } });
    play(player);
    player.handleError({ error: { errorCode: '2001' } });
    jest.advanceTimersByTime(10_000);

    expect(errors.map((e) => e.code)).toEqual(['decoder 4001']);
    expect(states).toEqual(['loading', 'playing']);
    expect(player.getSnapshot().reloadKey).toBe(0);
  });

  it('reads the metrics from progress and bandwidth reports', () => {
    const { player } = createPlayer();
    player.handleLoad({
      naturalSize: { width: 1280, height: 720, orientation: 'landscape' },
    });
    player.handleBandwidthUpdate({ bitrate: 2_000_000 });
    player.handleProgress({
      currentTime: 10,
      playableDuration: 14.5,
      seekableDuration: 16,
    });

    expect(player.getMetrics()).toEqual({
      width: 1280,
      height: 720,
      dropped_frames: 0,
      buffer_length_ms: 4500,
      live_latency_ms: 6000,
    });
  });

  it('feeds the bitrate of the time played into the stats', () => {
    const { player } = createPlayer();
    play(player);
    player.handleBandwidthUpdate({ bitrate: 3_000_000 });
    player.handleProgress({
      currentTime: 10,
      playableDuration: 12,
      seekableDuration: 12,
    });
    player.handleProgress({
      currentTime: 11,
      playableDuration: 13,
      seekableDuration: 13,
    });

    expect(player.stats.sample().bitrate_kbps).toBe(3000);
  });

  describe('resume', () => {
    const NOW = 1_800_000_000_000;

    const attachView = (player: ReactNativeVideoPlayer) => {
      const resume = jest.fn();
      player.setView({ resume } as unknown as VideoRef);
      return resume;
    };

    beforeEach(() => {
      jest.setSystemTime(NOW);
    });

    it('resumes in place after a short pause', () => {
      const { player, states } = createPlayer();
      play(player);
      player.setPaused(true);
      jest.setSystemTime(NOW + 5000);
      player.setPaused(false);

      expect(player.getSnapshot().reloadKey).toBe(0);
      expect(states).toEqual(['loading', 'playing', 'paused', 'buffering']);
    });

    it('reloads after a long pause, to play live again', () => {
      const { player, states } = createPlayer();
      play(player);
      player.setPaused(true);
      jest.setSystemTime(NOW + 15_000);
      player.setPaused(false);

      expect(player.getSnapshot().reloadKey).toBe(1);
      expect(states).toEqual(['loading', 'playing', 'paused', 'buffering']);
    });

    it('resumes in place after a short time away', () => {
      const { player } = createPlayer();
      const resume = attachView(player);
      play(player);
      player.markInactive();
      jest.setSystemTime(NOW + 3000);
      player.resumeAfterInactive();

      expect(resume).toHaveBeenCalledTimes(1);
      expect(player.getSnapshot().reloadKey).toBe(0);
    });

    it('reloads after a long time away, to play live again', () => {
      const { player, states } = createPlayer();
      const resume = attachView(player);
      play(player);
      player.markInactive();
      jest.setSystemTime(NOW + 30_000);
      player.resumeAfterInactive();

      expect(resume).not.toHaveBeenCalled();
      expect(player.getSnapshot().reloadKey).toBe(1);
      expect(states).toEqual(['loading', 'playing', 'buffering']);
    });

    it('counts the time away from when the app first left', () => {
      const { player } = createPlayer();
      attachView(player);
      play(player);
      player.markInactive(); // inactive
      jest.setSystemTime(NOW + 8000);
      player.markInactive(); // then in the background
      jest.setSystemTime(NOW + 12_000);
      player.resumeAfterInactive();

      expect(player.getSnapshot().reloadKey).toBe(1);
    });

    it('neither resumes nor reloads when the viewer paused', () => {
      const { player } = createPlayer();
      const resume = attachView(player);
      play(player);
      player.setPaused(true);
      player.markInactive();
      jest.setSystemTime(NOW + 30_000);
      player.resumeAfterInactive();

      expect(resume).not.toHaveBeenCalled();
      expect(player.getSnapshot().reloadKey).toBe(0);
    });

    it('reports paused, not buffering, when the app pauses the stream', () => {
      const { player, states } = createPlayer();
      attachView(player);
      play(player);
      player.markInactive();
      player.handlePlaybackStateChanged({ isPlaying: false, isSeeking: false });
      player.handleBuffer({ isBuffering: true });

      expect(states).toEqual(['loading', 'playing', 'paused']);
      expect(player.stats.sample().stall_count).toBe(0);
    });

    it('plays again when the stream resumes after a short time away', () => {
      const { player, states } = createPlayer();
      attachView(player);
      play(player);
      player.markInactive();
      player.handlePlaybackStateChanged({ isPlaying: false, isSeeking: false });
      jest.setSystemTime(NOW + 3000);
      player.resumeAfterInactive();
      play(player);

      expect(states).toEqual(['loading', 'playing', 'paused', 'playing']);
    });

    it('buffers, then plays, after a reload from a long time away', () => {
      const { player, states } = createPlayer();
      attachView(player);
      play(player);
      player.markInactive();
      player.handlePlaybackStateChanged({ isPlaying: false, isSeeking: false });
      jest.setSystemTime(NOW + 30_000);
      player.resumeAfterInactive();
      play(player);

      expect(player.getSnapshot().reloadKey).toBe(1);
      expect(states).toEqual([
        'loading',
        'playing',
        'paused',
        'buffering',
        'playing',
      ]);
    });

    it('still reports a stall in the foreground', () => {
      const { player, states } = createPlayer();
      play(player);
      player.handlePlaybackStateChanged({ isPlaying: false, isSeeking: false });

      expect(states).toEqual(['loading', 'playing', 'buffering']);
    });
  });

  it('ignores the first-frame event after the first frame', () => {
    // Android sends it again on every pause and resume
    const { player, states } = createPlayer();
    play(player);
    player.handlePlaybackStateChanged({ isPlaying: false, isSeeking: false });
    player.handleReadyForDisplay();

    expect(states).toEqual(['loading', 'playing', 'buffering']);
  });

  describe('getLiveLatencyMs', () => {
    beforeEach(() => {
      jest.setSystemTime(1_800_000_000_000);
    });

    it('uses the program date time: seconds on iOS, milliseconds on Android', () => {
      expect(getLiveLatencyMs(10, 8, 1_800_000_000 - 15)).toBe(15_000);
      expect(getLiveLatencyMs(10, 22, 1_800_000_000_000 - 18_000)).toBe(18_000);
    });

    it('falls back to the end of the seekable range', () => {
      expect(getLiveLatencyMs(10, 16, undefined)).toBe(6000);
      expect(getLiveLatencyMs(10, 8, 0)).toBe(0);
      expect(getLiveLatencyMs(10, 0, undefined)).toBe(0);
    });
  });

  it('notifies the view of volume changes', () => {
    const { player } = createPlayer();
    const listener = jest.fn();
    player.subscribe(listener);
    player.setVolume(0.5);
    player.setVolume(0.5);

    expect(listener).toHaveBeenCalledTimes(1);
    expect(player.getSnapshot().volume).toBe(0.5);
  });

  it('ignores events after destroy', () => {
    const { player, states, errors } = createPlayer();
    player.destroy();
    play(player);
    jest.advanceTimersByTime(FIRST_FRAME_TIMEOUT_MS);

    expect(states).toEqual(['loading']);
    expect(errors).toEqual([]);
  });
});

describe('classifyVideoError', () => {
  it.each([
    [{ errorCode: '2001' }, 'network 2001'],
    [{ errorCode: '1002' }, 'network 1002'],
    [{ errorCode: '3002' }, 'source 3002'],
    [{ errorCode: '4003' }, 'decoder 4003'],
    [{ errorCode: '1000' }, 'other 1000'],
    [
      { domain: 'NSURLErrorDomain', code: -1009 },
      'network NSURLErrorDomain -1009',
    ],
    [
      { domain: 'CoreMediaErrorDomain', code: -12938 },
      'source CoreMediaErrorDomain -12938',
    ],
    [
      { domain: 'CoreMediaErrorDomain', code: -12888 },
      'network CoreMediaErrorDomain -12888',
    ],
    [
      { domain: 'AVFoundationErrorDomain', code: -11821 },
      'decoder AVFoundationErrorDomain -11821',
    ],
    [
      { domain: 'AVFoundationErrorDomain', code: -11800 },
      'other AVFoundationErrorDomain -11800',
    ],
  ])('classifies %o as %s', (error, code) => {
    expect(classifyVideoError({ error }).code).toBe(code);
  });
});
