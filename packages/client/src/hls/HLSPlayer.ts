import type { HlsJsConstructor, HlsPlaybackState } from './types';
import type { HLSPlaybackStats } from '../gen/coordinator';
import { HlsStatsTracer } from '../stats/hls/HlsStatsTracer';

type HlsJsInstance = InstanceType<HlsJsConstructor>;

const HLS_MIME_TYPE = 'application/vnd.apple.mpegurl';

/** The `<video>` events, and the player state each one means. */
const VIDEO_STATES: Record<string, HlsPlaybackState> = {
  playing: 'playing',
  waiting: 'buffering',
  seeking: 'seeking',
  pause: 'paused',
  ended: 'ended',
};

const VIDEO_EVENTS = [...Object.keys(VIDEO_STATES), 'seeked'];

/** `HTMLMediaElement.HAVE_FUTURE_DATA`: enough data to play on. */
const HAVE_FUTURE_DATA = 3;

/**
 * How long a stream may load before its first frame: a stream that never
 * becomes playable fails with `load_timeout`, as on iOS and Android.
 */
const FIRST_FRAME_TIMEOUT_MS = 60_000;

/** Request Timeout and Too Many Requests: 4xx responses worth retrying. */
const TRANSIENT_CLIENT_ERRORS = new Set([408, 429]);

const isPermanentHttpError = (status: number | undefined = 0) =>
  status >= 400 && status < 500 && !TRANSIENT_CLIENT_ERRORS.has(status);

/**
 * Retries a failed load until it succeeds (after 1, 2, 4, 5, 5… s), so
 * playback resumes when the network returns. A 4xx other than 408 and 429
 * isn't retried: an expired URL or a gone stream doesn't recover. An error
 * without an HTTP status (a timeout, a broken segment) keeps hls.js's own
 * decision, so a broken segment isn't loaded forever.
 */
const RETRY_UNTIL_LOADED = {
  maxNumRetry: Infinity,
  retryDelayMs: 1000,
  maxRetryDelayMs: 5000,
  backoff: 'exponential',
  shouldRetry: (
    _retryConfig: unknown,
    _retryCount: number,
    _isTimeout: boolean,
    response: { code?: number } | undefined,
    retry: boolean,
  ) =>
    response?.code === undefined ? retry : !isPermanentHttpError(response.code),
};

const loadPolicy = (maxLoadTimeMs: number) => ({
  default: {
    maxTimeToFirstByteMs: 10_000,
    maxLoadTimeMs,
    timeoutRetry: RETRY_UNTIL_LOADED,
    errorRetry: RETRY_UNTIL_LOADED,
  },
});

const HLS_CONFIG = {
  manifestLoadPolicy: loadPolicy(20_000),
  playlistLoadPolicy: loadPolicy(20_000),
  fragLoadPolicy: loadPolicy(120_000),
  initialLiveManifestSize: 1,
  liveSyncDurationCount: 3,
  liveMaxLatencyDurationCount: 6,
  backBufferLength: 10,
  capLevelToPlayerSize: true,
};

/**
 * A playback failure. `code` goes to the stats reports (`error_code`): the
 * hls.js error details (with the HTTP status of a playlist 4xx), the
 * `play()` error name, or the native `MediaError` code.
 *
 * `code` comes from the player, so it isn't a fixed list: log or report it,
 * but don't branch on specific values.
 */
export class HlsPlaybackError extends Error {
  readonly code: string;

  constructor(code: string) {
    super(`HLS playback failed: ${code}`);
    this.name = 'HlsPlaybackError';
    this.code = code;
  }
}

/** What the player reads from the stream and the `<video>` for a report. */
export type HlsPlayerMetrics = Pick<
  HLSPlaybackStats,
  'width' | 'height' | 'dropped_frames' | 'buffer_length_ms' | 'live_latency_ms'
>;

/** The media buffered ahead of the playhead, in milliseconds. */
const getBufferLengthMs = ({ buffered, currentTime }: HTMLVideoElement) => {
  for (let i = 0; i < buffered.length; i++) {
    if (buffered.start(i) <= currentTime && currentTime <= buffered.end(i)) {
      return Math.round((buffered.end(i) - currentTime) * 1000);
    }
  }
  return 0;
};

/**
 * How far the playhead is behind the newest segment in the playlist, in
 * milliseconds. Leaves out the time before a segment is listed: use only
 * without the segments' recording time.
 */
const getLiveLatencyMs = ({ seekable, currentTime }: HTMLVideoElement) => {
  if (!seekable.length) return 0;
  const liveEdge = seekable.end(seekable.length - 1);

  return Math.max(0, Math.round((liveEdge - currentTime) * 1000));
};

export type HLSPlayerOptions = {
  /** Called with the initial `loading` on `start()`, then on each change. */
  onStateChange?: (state: HlsPlaybackState) => void;
  /** Called when playback can't start or can't recover. */
  onError?: (error: HlsPlaybackError) => void;
  /** Called when the browser blocks autoplay; the stream itself is fine. */
  onAutoplayBlocked?: () => void;
};

/**
 * Plays an HLS playlist in a `<video>`: with hls.js where the browser
 * supports it, otherwise with the browser's native HLS playback (Safari
 * without Media Source Extensions). One player per `<video>`.
 *
 * Internal: apps play HLS through `call.bindHlsVideoElement()`.
 */
export class HLSPlayer {
  private readonly Hls: HlsJsConstructor;
  private readonly video: HTMLVideoElement;
  private readonly playlistUrl: string;
  private readonly onStateChange: (state: HlsPlaybackState) => void;
  private readonly onError: (error: HlsPlaybackError) => void;
  private readonly onAutoplayBlocked: () => void;

  readonly stats = new HlsStatsTracer();

  private hls: HlsJsInstance | undefined;
  private state: HlsPlaybackState = 'loading';
  private hasPlayed = false;
  private hasRecoveredMedia = false;
  private hasStarted = false;
  private isDestroyed = false;
  private hasFailed = false;
  private firstFrameTimer: ReturnType<typeof setTimeout> | undefined;
  private resumes = 0;
  private settleTimer: ReturnType<typeof setTimeout> | undefined;

  constructor(
    Hls: HlsJsConstructor,
    video: HTMLVideoElement,
    playlistUrl: string,
    options: HLSPlayerOptions = {},
  ) {
    this.Hls = Hls;
    this.video = video;
    this.playlistUrl = playlistUrl;
    this.onStateChange = options.onStateChange ?? (() => {});
    this.onError = options.onError ?? (() => {});
    this.onAutoplayBlocked = options.onAutoplayBlocked ?? (() => {});
  }

  start = () => {
    if (this.isDestroyed || this.hasStarted) return;
    this.hasStarted = true;
    this.onStateChange(this.state);
    this.firstFrameTimer = setTimeout(() => {
      this.hls?.stopLoad();
      this.fail('load_timeout');
    }, FIRST_FRAME_TIMEOUT_MS);
    const { Hls, video } = this;
    for (const event of VIDEO_EVENTS) {
      video.addEventListener(event, this.onVideoEvent);
    }

    if (Hls.isSupported()) {
      const hls = new Hls(HLS_CONFIG);
      this.hls = hls;
      hls.on(Hls.Events.MANIFEST_PARSED, this.play);
      hls.on(Hls.Events.FRAG_BUFFERED, (_event, { id, frag, part, stats }) => {
        if (id !== 'main') return;
        this.stats.onSegment(stats.loaded, (part ?? frag).duration);
      });
      const playlistLoadErrors = new Set<string>([
        Hls.ErrorDetails.MANIFEST_LOAD_ERROR,
        Hls.ErrorDetails.LEVEL_LOAD_ERROR,
        Hls.ErrorDetails.AUDIO_TRACK_LOAD_ERROR,
      ]);

      hls.on(Hls.Events.ERROR, (_event, data) => {
        if (this.isStopped) return;
        if (
          data.type === Hls.ErrorTypes.NETWORK_ERROR &&
          playlistLoadErrors.has(data.details) &&
          isPermanentHttpError(data.response?.code)
        ) {
          hls.stopLoad();
          this.fail(`${data.details} ${data.response.code}`);
          return;
        }
        const traceRecoverable = (code: string) => {
          if (!this.hasPlayed) this.stats.traceError(code);
        };
        if (!data.fatal) {
          if (data.type === Hls.ErrorTypes.NETWORK_ERROR) {
            const status = data.response?.code;
            traceRecoverable(
              status >= 400 ? `${data.details} ${status}` : data.details,
            );
          }
          return;
        }

        if (
          data.type === Hls.ErrorTypes.MEDIA_ERROR &&
          !this.hasRecoveredMedia
        ) {
          this.hasRecoveredMedia = true;
          traceRecoverable(data.details);
          hls.recoverMediaError();
          return;
        }
        this.fail(data.details);
      });
      hls.loadSource(this.playlistUrl);
      hls.attachMedia(video);
    } else if (video.canPlayType(HLS_MIME_TYPE)) {
      video.addEventListener('error', this.onNativeError);
      video.src = this.playlistUrl;
      this.play();
    } else {
      this.fail('hlsNotSupported');
    }
  };

  /** What the player reads from the stream and the `<video>` right now. */
  getMetrics = (): HlsPlayerMetrics => {
    const { video, hls } = this;
    const playingDate = hls?.playingDate;

    return {
      width: video.videoWidth,
      height: video.videoHeight,
      dropped_frames: video.getVideoPlaybackQuality?.().droppedVideoFrames ?? 0,
      buffer_length_ms: getBufferLengthMs(video),
      live_latency_ms: playingDate
        ? Math.max(0, Math.round(Date.now() - playingDate.getTime()))
        : getLiveLatencyMs(video),
    };
  };

  destroy = () => {
    if (this.isDestroyed) return;
    this.isDestroyed = true;
    clearTimeout(this.firstFrameTimer);
    clearTimeout(this.settleTimer);
    this.stats.stop();
    for (const event of VIDEO_EVENTS) {
      this.video.removeEventListener(event, this.onVideoEvent);
    }
    this.video.removeEventListener('error', this.onNativeError);
    this.hls?.destroy();
    this.hls = undefined;
    this.video.removeAttribute('src');
    this.video.load();
  };

  /** Destroyed, or failed: callbacks that arrive late are ignored. */
  private get isStopped() {
    return this.isDestroyed || this.hasFailed;
  }

  private play = () => {
    if (this.isStopped) return;
    this.video.play().catch((err: unknown) => {
      if (this.isStopped) return;
      const name = (err as Error | undefined)?.name;
      if (name === 'AbortError' || name === 'NotSupportedError') return;
      if (name === 'NotAllowedError') {
        clearTimeout(this.firstFrameTimer);
        this.setState('paused');
        this.onAutoplayBlocked();
        return;
      }
      this.fail(name || 'playFailed');
    });
  };

  /**
   * Whether to play on after a pause from outside the app (headphones taken
   * out, a media key): a live stream doesn't pause, like WebRTC playback.
   * Not when the viewer can pause it (native controls, Picture-in-Picture),
   * not in a hidden page. Like `MediaPlaybackWatchdog`, it gives up after 10
   * resumes in a row; 1 s of playback resets the count.
   */
  private shouldResume = () => {
    const { video } = this;
    if (
      !this.hasPlayed ||
      video.ended ||
      video.controls ||
      document.pictureInPictureElement === video ||
      document.visibilityState !== 'visible'
    ) {
      return false;
    }
    if (this.resumes >= 10) return false;
    this.resumes += 1;
    return true;
  };

  private onSettled = () => {
    this.settleTimer = undefined;
    if (!this.video.paused) this.resumes = 0;
  };

  private onVideoEvent = (event: Event) => {
    if (this.isStopped) return;
    if (event.type === 'pause') {
      clearTimeout(this.settleTimer);
      this.settleTimer = undefined;
      if (this.shouldResume()) {
        this.play();
        return;
      }
    }
    const { paused, readyState } = this.video;
    if (event.type === 'playing' && paused) return;
    if (event.type === 'playing' && this.resumes > 0) {
      this.settleTimer ??= setTimeout(this.onSettled, 1000);
    }
    if (event.type === 'seeked') {
      if (paused) {
        if (this.hasPlayed) this.setState('paused');
      } else if (readyState >= HAVE_FUTURE_DATA) {
        this.setState('playing');
      }
      return;
    }
    let state = VIDEO_STATES[event.type];
    if (state === 'buffering' && this.state === 'seeking') return;
    if (!this.hasPlayed && (state === 'buffering' || state === 'seeking')) {
      if (this.state === 'paused' && paused) return;
      state = 'loading';
    }
    this.setState(state);
  };

  private setState = (state: HlsPlaybackState) => {
    if (state === this.state) return;
    this.state = state;
    if (state === 'playing') {
      this.hasPlayed = true;
      clearTimeout(this.firstFrameTimer);
    }
    this.stats.onState(state);
    this.onStateChange(state);
  };

  private onNativeError = () => {
    this.fail(`mediaError ${this.video.error?.code ?? 0}`);
  };

  private fail = (code: string) => {
    if (this.isStopped) return;
    this.hasFailed = true;
    clearTimeout(this.firstFrameTimer);
    this.stats.fail(code);
    this.stats.stop();
    this.onError(new HlsPlaybackError(code));
  };
}
