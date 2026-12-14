import type {
  HlsPlaybackError,
  HlsPlaybackState,
} from '@stream-io/video-client';
import type { VideoPlayerStatus, VideoSource } from 'expo-video';
import { getExpoVideoLib } from '../../src/utils/internal/optionallibs';
import {
  classifyExpoVideoError,
  EXPO_VIDEO_MAX_RELOAD_ATTEMPTS,
  ExpoVideoPlayer,
  FIRST_FRAME_TIMEOUT_MS,
  getExpoLiveLatencyMs,
} from '../../src/modules/hls';

jest.mock('../../src/utils/internal/optionallibs', () => ({
  ...jest.requireActual('../../src/utils/internal/optionallibs'),
  getExpoVideoLib: jest.fn(),
}));

jest.useFakeTimers();

const URL = 'https://hls.example.com/playlist.m3u8';

/** A stand-in for `expo-video`'s native player, driven by the tests. */
class FakeVideoPlayer {
  status: VideoPlayerStatus = 'idle';
  playing = false;
  volume = 1;
  muted = false;
  timeUpdateEventInterval = 0;
  staysActiveInBackground = true;
  videoTrack: unknown = null;
  play = jest.fn();
  pause = jest.fn();
  release = jest.fn();
  replaceAsync = jest.fn().mockResolvedValue(undefined);
  private listeners = new Map<string, Set<(payload: any) => void>>();

  constructor(readonly source: VideoSource) {}

  addListener = (event: string, listener: (payload: any) => void) => {
    const listeners = this.listeners.get(event) ?? new Set();
    listeners.add(listener);
    this.listeners.set(event, listeners);
    return { remove: () => listeners.delete(listener) };
  };

  emit = (event: string, payload?: unknown) => {
    this.listeners.get(event)?.forEach((listener) => listener(payload));
  };

  listenerCount = () =>
    [...this.listeners.values()].reduce((n, set) => n + set.size, 0);

  setStatus = (status: VideoPlayerStatus, message?: string) => {
    this.status = status;
    this.emit('statusChange', {
      status,
      ...(message !== undefined && { error: { message } }),
    });
  };

  setPlaying = (playing: boolean) => {
    this.playing = playing;
    this.emit('playingChange', { isPlaying: playing });
  };
}

/** The native players `createVideoPlayer` created, newest last. */
let natives: FakeVideoPlayer[] = [];

beforeEach(() => {
  natives = [];
  jest.mocked(getExpoVideoLib).mockReturnValue({
    createVideoPlayer: (source: VideoSource) => {
      const native = new FakeVideoPlayer(source);
      natives.push(native);
      return native;
    },
  } as any);
});

const createPlayer = () => {
  const states: HlsPlaybackState[] = [];
  const errors: HlsPlaybackError[] = [];
  const player = new ExpoVideoPlayer(URL, {
    onStateChange: (state) => states.push(state),
    onError: (error) => errors.push(error),
    onAutoplayBlocked: () => {},
  });
  player.start();
  return { player, native: natives[0]!, states, errors };
};

/** The native player plays with media ready. */
const play = (native: FakeVideoPlayer) => {
  native.setStatus('readyToPlay');
  native.setPlaying(true);
};

/** Lets `replaceAsync` settle. */
const flushPromises = () => Promise.resolve().then(() => Promise.resolve());

const ANDROID_NETWORK_ERROR =
  'A playback exception has occurred: Source error Unable to connect to https://hls.example.com/playlist.m3u8';

describe('ExpoVideoPlayer', () => {
  afterEach(() => {
    jest.clearAllTimers();
  });

  it('creates an HLS player on start, set up for the call, and plays it', () => {
    const { player, native } = createPlayer();
    player.start();

    expect(natives).toHaveLength(1);
    expect(native.source).toEqual({ uri: URL, contentType: 'hls' });
    expect(native.timeUpdateEventInterval).toBe(1);
    expect(native.staysActiveInBackground).toBe(false);
    expect(native.play).toHaveBeenCalledTimes(1);
    expect(player.getSnapshot().videoPlayer).toBe(native);
  });

  it('reports loading, then playing once the native player plays', () => {
    const { native, states } = createPlayer();
    native.setStatus('loading');
    play(native);

    expect(states).toEqual(['loading', 'playing']);
  });

  it('reports playing on the first frame', () => {
    const { player, states } = createPlayer();
    player.handleFirstFrameRender();

    expect(states).toEqual(['loading', 'playing']);
  });

  it('reports buffering on a stall after playing, and counts it', () => {
    const { player, native, states } = createPlayer();
    play(native);
    native.setStatus('loading');
    native.setStatus('readyToPlay');

    expect(states).toEqual(['loading', 'playing', 'buffering', 'playing']);
    expect(player.stats.sample().stall_count).toBe(1);
  });

  it('pauses and resumes the native player when the viewer asks', () => {
    const { player, native, states } = createPlayer();
    play(native);
    player.setPaused(true);
    native.setPlaying(false);
    expect(native.pause).toHaveBeenCalledTimes(1);
    expect(states).toEqual(['loading', 'playing', 'paused']);

    player.setPaused(false);
    native.setPlaying(true);
    expect(native.play).toHaveBeenCalledTimes(2);
    expect(states).toEqual([
      'loading',
      'playing',
      'paused',
      'buffering',
      'playing',
    ]);
  });

  it('does not play on start when paused before it', () => {
    const player = new ExpoVideoPlayer(URL, {
      onStateChange: () => {},
      onError: () => {},
      onAutoplayBlocked: () => {},
    });
    player.setPaused(true);
    player.start();

    expect(natives).toHaveLength(1);
    expect(natives[0]!.play).not.toHaveBeenCalled();
  });

  it('reports ended', () => {
    const { native, states } = createPlayer();
    play(native);
    native.emit('playToEnd');
    native.setPlaying(false);

    expect(states).toEqual(['loading', 'playing', 'ended']);
  });

  it('fails with load_timeout when the first frame never comes', () => {
    const { errors } = createPlayer();
    jest.advanceTimersByTime(FIRST_FRAME_TIMEOUT_MS);

    expect(errors.map((e) => e.code)).toEqual(['load_timeout']);
  });

  it('reloads the source after a network error, with backoff', async () => {
    const { native, errors } = createPlayer();
    native.setStatus('error', ANDROID_NETWORK_ERROR);
    jest.advanceTimersByTime(999);
    expect(native.replaceAsync).not.toHaveBeenCalled();
    jest.advanceTimersByTime(1);
    expect(native.replaceAsync).toHaveBeenCalledWith({
      uri: URL,
      contentType: 'hls',
    });
    await flushPromises();
    expect(native.play).toHaveBeenCalledTimes(2);

    native.setStatus('error', ANDROID_NETWORK_ERROR);
    jest.advanceTimersByTime(1999);
    expect(native.replaceAsync).toHaveBeenCalledTimes(1);
    jest.advanceTimersByTime(1);
    expect(native.replaceAsync).toHaveBeenCalledTimes(2);
    expect(errors).toEqual([]);
  });

  it('fails right away on a playlist that is gone', () => {
    const { native, errors } = createPlayer();
    play(native);
    native.setStatus(
      'error',
      'A playback exception has occurred: Source error Response code: 404',
    );
    jest.advanceTimersByTime(10_000);

    expect(errors.map((e) => e.code)).toEqual([
      'source expo: A playback exception has occurred: Source error Response code: 404',
    ]);
    expect(native.replaceAsync).not.toHaveBeenCalled();
  });

  it('stops retrying after too many failed reloads in a row', () => {
    const { native, errors } = createPlayer();
    play(native);
    for (let i = 0; i < EXPO_VIDEO_MAX_RELOAD_ATTEMPTS; i++) {
      native.setStatus('error', ANDROID_NETWORK_ERROR);
      jest.advanceTimersByTime(8000);
    }
    expect(errors).toEqual([]);
    expect(native.replaceAsync).toHaveBeenCalledTimes(
      EXPO_VIDEO_MAX_RELOAD_ATTEMPTS,
    );

    native.setStatus('error', ANDROID_NETWORK_ERROR);
    expect(errors.map((e) => e.code)).toEqual([
      `network expo: ${ANDROID_NETWORK_ERROR}`,
    ]);
  });

  it('fails when expo-video is not installed', () => {
    jest.mocked(getExpoVideoLib).mockReturnValue(undefined);
    const { player, errors } = createPlayer();

    expect(errors.map((e) => e.code)).toEqual([
      'other expo: expo-video is not installed',
    ]);
    expect(player.getSnapshot().videoPlayer).toBeNull();
  });

  it('reads the metrics from time updates and the video track', () => {
    const { player, native } = createPlayer();
    native.emit('videoTrackChange', {
      videoTrack: {
        size: { width: 1280, height: 720 },
        bitrate: 3_500_000,
        averageBitrate: 3_000_000,
        peakBitrate: 4_000_000,
      },
    });
    native.emit('timeUpdate', {
      currentTime: 10,
      bufferedPosition: 13.5,
      currentOffsetFromLive: 4.25,
      currentLiveTimestamp: null,
    });

    expect(player.getMetrics()).toEqual({
      width: 1280,
      height: 720,
      dropped_frames: 0,
      buffer_length_ms: 3500,
      live_latency_ms: 4250,
    });
  });

  it('feeds the bitrate of the time played into the stats', () => {
    const { player, native } = createPlayer();
    native.emit('videoTrackChange', {
      videoTrack: {
        size: { width: 1280, height: 720 },
        bitrate: null,
        averageBitrate: 3_000_000,
        peakBitrate: null,
      },
    });
    play(native);
    const timeUpdate = (currentTime: number) =>
      native.emit('timeUpdate', {
        currentTime,
        bufferedPosition: -1,
        currentOffsetFromLive: null,
        currentLiveTimestamp: null,
      });
    timeUpdate(10);
    timeUpdate(11);
    timeUpdate(12);

    expect(player.stats.sample().bitrate_kbps).toBe(3000);
  });

  it('applies the volume and mute to the native player', () => {
    const { player, native } = createPlayer();
    player.setVolume(0.4);
    player.setMuted(true);

    expect(native.volume).toBe(0.4);
    expect(native.muted).toBe(true);
  });

  describe('resume', () => {
    const NOW = 1_800_000_000_000;

    beforeEach(() => {
      jest.setSystemTime(NOW);
    });

    it('resumes in place after a short time away', () => {
      const { player, native } = createPlayer();
      play(native);
      player.markInactive();
      jest.setSystemTime(NOW + 3000);
      player.resumeAfterInactive();

      expect(native.play).toHaveBeenCalledTimes(2);
      expect(native.replaceAsync).not.toHaveBeenCalled();
    });

    it('reloads after a long time away, to play live again', () => {
      const { player, native, states } = createPlayer();
      play(native);
      player.markInactive();
      native.setPlaying(false);
      jest.setSystemTime(NOW + 30_000);
      player.resumeAfterInactive();

      expect(native.replaceAsync).toHaveBeenCalledTimes(1);
      expect(states).toEqual(['loading', 'playing', 'paused', 'buffering']);
    });

    it('reloads after a long pause', () => {
      const { player, native } = createPlayer();
      play(native);
      player.setPaused(true);
      jest.setSystemTime(NOW + 15_000);
      player.setPaused(false);

      expect(native.replaceAsync).toHaveBeenCalledTimes(1);
    });
  });

  it('releases the native player on destroy, and ignores later events', () => {
    const { player, native, states } = createPlayer();
    player.destroy();
    play(native);

    expect(native.release).toHaveBeenCalledTimes(1);
    expect(native.listenerCount()).toBe(0);
    expect(states).toEqual(['loading']);
  });
});

describe('classifyExpoVideoError', () => {
  it.each([
    [
      'A playback exception has occurred: Source error Response code: 403',
      'source',
    ],
    [
      'A playback exception has occurred: Source error Response code: 503',
      'network',
    ],
    [
      'The operation couldn’t be completed. (CoreMediaErrorDomain error -12938.)',
      'source',
    ],
    [
      'The operation couldn’t be completed. (CoreMediaErrorDomain error -12888.)',
      'network',
    ],
    [
      'The operation couldn’t be completed. (AVFoundationErrorDomain error -11821.)',
      'decoder',
    ],
    [
      'The Internet connection appears to be offline. (NSURLErrorDomain error -1009.)',
      'network',
    ],
    ['Something unexpected', 'network'],
  ])('sorts "%s" as %s', (message, reason) => {
    expect(classifyExpoVideoError(message).reason).toBe(reason);
  });

  it('carries the trimmed message in the code', () => {
    expect(classifyExpoVideoError(undefined).code).toBe(
      'network expo: unknown',
    );
    expect(classifyExpoVideoError('x'.repeat(500)).code).toHaveLength(
      'network expo: '.length + 120,
    );
  });
});

describe('getExpoLiveLatencyMs', () => {
  it('converts the offset from live to milliseconds', () => {
    expect(getExpoLiveLatencyMs(2.5)).toBe(2500);
    expect(getExpoLiveLatencyMs(null)).toBe(0);
    expect(getExpoLiveLatencyMs(-1)).toBe(0);
  });
});
