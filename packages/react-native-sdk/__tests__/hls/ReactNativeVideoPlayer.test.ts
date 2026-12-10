import type {
  HlsPlaybackError,
  HlsPlaybackState,
} from '@stream-io/video-client';
import {
  classifyVideoError,
  FIRST_FRAME_TIMEOUT_MS,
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

  it('jumps to the live edge after a stall, when far behind it', () => {
    const { player } = createPlayer();
    const seek = jest.fn();
    player.setView({ seek });
    play(player);
    player.handleBuffer({ isBuffering: true });
    player.handleProgress({
      currentTime: 10,
      playableDuration: 10,
      seekableDuration: 30,
    });
    play(player);

    expect(seek).toHaveBeenCalledWith(30);
  });

  it('stays put when close to the live edge', () => {
    const { player } = createPlayer();
    const seek = jest.fn();
    player.setView({ seek });
    player.handleProgress({
      currentTime: 25,
      playableDuration: 28,
      seekableDuration: 30,
    });
    player.seekToLiveEdge();

    expect(seek).not.toHaveBeenCalled();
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
