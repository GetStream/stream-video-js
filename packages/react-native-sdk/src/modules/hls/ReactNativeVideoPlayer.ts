import {
  HlsPlaybackError,
  HlsStatsTracer,
  type HlsPlaybackState,
  type HlsPlayer,
  type HlsPlayerCallbacks,
  type HlsPlayerMetrics,
} from '@stream-io/video-client';
import type {
  OnBandwidthUpdateData,
  OnBufferData,
  OnLoadData,
  OnPlaybackStateChangedData,
  OnProgressData,
  OnVideoErrorData,
  VideoRef,
} from 'react-native-video';

/**
 * How long a stream may load before its first frame: a stream that never
 * becomes playable fails with `load_timeout`, as on the web, iOS and Android.
 */
export const FIRST_FRAME_TIMEOUT_MS = 60_000;

/** The delays between reloads after a network error: 1, 2, 4, 8, 8… s. */
const RELOAD_BASE_DELAY_MS = 1000;
const RELOAD_MAX_DELAY_MS = 8000;

/**
 * How long playback may be paused, or the app away, before resuming reloads
 * the stream: a reloaded live stream starts at the player's own live
 * position, instead of where it stopped.
 */
const MAX_RESUME_WITHOUT_RELOAD_MS = 10_000;

/**
 * `currentPlaybackTime` (the `#EXT-X-PROGRAM-DATE-TIME` of the playhead) is
 * in seconds on iOS and in milliseconds on Android: values below this are
 * seconds.
 */
const PROGRAM_DATE_TIME_SECONDS_MAX = 1e11;

/** Progress reports further apart than this are gaps, not watched media. */
const MAX_PROGRESS_STEP_S = 5;

/**
 * Why playback failed, as the native SDKs report it. `network` errors are
 * retried with a reload; the others end playback.
 */
export type HlsErrorReason = 'network' | 'source' | 'decoder' | 'other';

/** CoreMedia's HTTP 403 and 404 for a playlist or a segment. */
const IOS_PERMANENT_HTTP_ERRORS = new Set([-12660, -12938]);
/** AVFoundation: can't open, unsupported format, decode failed. */
const IOS_SOURCE_ERRORS = new Set([-11828, -11829, -11850]);
const IOS_DECODER_ERRORS = new Set([-11821, -11833]);

/**
 * Sorts a `react-native-video` error into a reason, and the code the stats
 * reports carry (`error_code`): `<reason> <platform code>`.
 *
 * Android reports Media3's `PlaybackException` error code: 1xxx misc (1002
 * is behind the live window, fixed by a reload), 2xxx IO, 3xxx parsing,
 * 4xxx decoding. iOS reports an `NSError` domain and code.
 */
export const classifyVideoError = ({
  error,
}: OnVideoErrorData): { reason: HlsErrorReason; code: string } => {
  const { domain, code, errorCode } = error;

  let reason: HlsErrorReason = 'other';
  let raw: string;
  if (domain) {
    raw = `${domain} ${code ?? 0}`;
    if (domain === 'NSURLErrorDomain') {
      reason = 'network';
    } else if (code !== undefined && IOS_PERMANENT_HTTP_ERRORS.has(code)) {
      reason = 'source';
    } else if (code !== undefined && IOS_SOURCE_ERRORS.has(code)) {
      reason = 'source';
    } else if (code !== undefined && IOS_DECODER_ERRORS.has(code)) {
      reason = 'decoder';
    } else if (domain === 'CoreMediaErrorDomain') {
      // other CoreMedia errors are playlist and segment loading failures
      reason = 'network';
    }
  } else {
    raw = errorCode ?? String(code ?? 'unknown');
    const numeric = Number(raw);
    if (numeric === 1002 || (numeric >= 2000 && numeric < 3000)) {
      reason = 'network';
    } else if (numeric >= 3000 && numeric < 4000) {
      reason = 'source';
    } else if (numeric >= 4000 && numeric < 5000) {
      reason = 'decoder';
    }
  }

  return { reason, code: `${reason} ${raw}` };
};

/**
 * How far the playhead is behind live, in milliseconds: by its program date
 * time (`#EXT-X-PROGRAM-DATE-TIME`) against the device clock where the stream
 * has one, as the native SDKs report it, otherwise by the end of the seekable
 * range.
 */
export const getLiveLatencyMs = (
  currentTime: number,
  seekableDuration: number,
  programDateTime: number | undefined,
) => {
  if (programDateTime && programDateTime > 0) {
    const programDateTimeMs =
      programDateTime < PROGRAM_DATE_TIME_SECONDS_MAX
        ? programDateTime * 1000
        : programDateTime;
    return Math.max(0, Math.round(Date.now() - programDateTimeMs));
  }
  if (!(seekableDuration > 0)) return 0;
  return Math.max(0, Math.round((seekableDuration - currentTime) * 1000));
};

export type ReactNativeVideoPlayerSnapshot = {
  /** Changes to reload the stream: the `<Video>` is re-keyed with it. */
  readonly reloadKey: number;
  readonly volume: number;
};

let nextPlayerId = 0;

/**
 * Plays one HLS playlist in a `react-native-video` `<Video>`, for
 * `call.bindHlsPlayer()`. `<HlsVideo />` renders the `<Video>` and forwards
 * its events here; the player turns them into the call's playback state,
 * stats and errors, and tells the view when to reload or resume.
 *
 * @internal
 */
export class ReactNativeVideoPlayer implements HlsPlayer {
  readonly id = ++nextPlayerId;
  readonly playlistUrl: string;
  readonly stats = new HlsStatsTracer();

  private readonly onStateChange: HlsPlayerCallbacks['onStateChange'];
  private readonly onError: HlsPlayerCallbacks['onError'];

  private snapshot: ReactNativeVideoPlayerSnapshot = {
    reloadKey: 0,
    volume: 1,
  };
  private readonly listeners = new Set<() => void>();
  private view: VideoRef | null = null;

  private state: HlsPlaybackState = 'loading';
  private hasStarted = false;
  private hasPlayed = false;
  private isDestroyed = false;
  private hasFailed = false;
  private isPaused = false;
  private isBuffering = false;
  private isSeeking = false;

  private firstFrameTimer: ReturnType<typeof setTimeout> | undefined;
  private reloadTimer: ReturnType<typeof setTimeout> | undefined;
  private reloadAttempts = 0;

  private width = 0;
  private height = 0;
  private bitrate = 0;
  private bufferLengthMs = 0;
  private liveLatencyMs = 0;
  private lastProgressTime: number | undefined;
  /** When the viewer paused, to reload a resume after a long pause. */
  private pausedAt: number | undefined;
  /** When the app left the foreground, to reload after a long time away. */
  private inactiveSince: number | undefined;

  constructor(playlistUrl: string, callbacks: HlsPlayerCallbacks) {
    this.playlistUrl = playlistUrl;
    this.onStateChange = callbacks.onStateChange;
    this.onError = callbacks.onError;
  }

  start = () => {
    if (this.isDestroyed || this.hasStarted) return;
    this.hasStarted = true;
    this.onStateChange(this.state);
    this.firstFrameTimer = setTimeout(() => {
      this.fail('load_timeout');
    }, FIRST_FRAME_TIMEOUT_MS);
  };

  destroy = () => {
    if (this.isDestroyed) return;
    this.isDestroyed = true;
    clearTimeout(this.firstFrameTimer);
    clearTimeout(this.reloadTimer);
    this.stats.stop();
    this.view = null;
    this.listeners.clear();
  };

  getMetrics = (): HlsPlayerMetrics => ({
    width: this.width,
    height: this.height,
    // not reported by react-native-video
    dropped_frames: 0,
    buffer_length_ms: this.bufferLengthMs,
    live_latency_ms: this.liveLatencyMs,
  });

  setVolume = (volume: number) => {
    if (volume === this.snapshot.volume) return;
    this.update({ volume });
  };

  /** Pauses or resumes playback, as the viewer asked. */
  setPaused = (paused: boolean) => {
    if (paused === this.isPaused) return;
    this.isPaused = paused;
    if (paused) {
      this.pausedAt = Date.now();
      if (this.hasPlayed) this.setState('paused');
      return;
    }
    const { pausedAt } = this;
    this.pausedAt = undefined;
    if (this.state !== 'paused') return;
    // the `<Video>` reports playing again once it resumes
    this.setState('buffering');
    if (pausedAt !== undefined && this.isAwayTooLong(pausedAt)) this.reload();
  };

  // The view

  /** Subscribes the view to snapshot changes (`useSyncExternalStore`). */
  subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  };

  getSnapshot = () => this.snapshot;

  /** The `<Video>` ref, to resume with. */
  setView = (view: VideoRef | null) => {
    this.view = this.isDestroyed ? null : view;
  };

  /** When the app leaves the foreground (inactive or in the background). */
  markInactive = () => {
    if (this.inactiveSince === undefined) this.inactiveSince = Date.now();
  };

  /**
   * When the app becomes active again: unless the viewer paused, resumes
   * playback, or reloads the stream after a long time away, so it plays live
   * again instead of where it stopped. iOS pauses the `<Video>` when the app
   * turns inactive (Notification Center, Control Center) and may not resume
   * it on its own.
   */
  resumeAfterInactive = () => {
    const { view, inactiveSince } = this;
    this.inactiveSince = undefined;
    if (this.isStopped || !view || this.isPaused) return;
    if (inactiveSince !== undefined && this.isAwayTooLong(inactiveSince)) {
      this.reload();
      return;
    }
    view.resume();
  };

  // `<Video>` events

  handleLoadStart = () => {
    if (this.isStopped || this.hasPlayed) return;
    this.setState('loading');
  };

  handleLoad = (data: Pick<OnLoadData, 'naturalSize'>) => {
    if (this.isStopped) return;
    this.width = Math.round(data.naturalSize.width);
    this.height = Math.round(data.naturalSize.height);
  };

  /**
   * The first frame. Android sends it again on every pause and resume (on any
   * `playWhenReady` change), so after the first frame the state follows
   * `onPlaybackStateChanged` only.
   */
  handleReadyForDisplay = () => {
    if (this.isStopped || this.hasPlayed) return;
    if (this.isPaused || this.isBuffering) return;
    this.setState('playing');
  };

  handlePlaybackStateChanged = (data: OnPlaybackStateChangedData) => {
    if (this.isStopped) return;
    this.isSeeking = data.isSeeking;
    if (data.isPlaying) {
      this.isBuffering = false;
      this.setState('playing');
      return;
    }
    if (this.isPaused || this.state === 'ended') return;
    if (data.isSeeking) {
      this.setState(this.hasPlayed ? 'seeking' : 'loading');
      return;
    }
    // paused because the app left the foreground: neither watched nor a stall
    if (this.inactiveSince !== undefined && this.hasPlayed) {
      this.setState('paused');
      return;
    }
    // not paused by the viewer: waiting for data
    this.setState(this.hasPlayed ? 'buffering' : 'loading');
  };

  handleBuffer = (data: OnBufferData) => {
    if (this.isStopped) return;
    this.isBuffering = data.isBuffering;
    if (!data.isBuffering || this.isPaused || this.state === 'ended') return;
    // still paused while the app is away
    if (this.inactiveSince !== undefined && this.state === 'paused') return;
    if (!this.hasPlayed) {
      this.setState('loading');
    } else if (!this.isSeeking) {
      this.setState('buffering');
    }
  };

  handleProgress = (data: OnProgressData) => {
    if (this.isStopped) return;
    const { currentTime, playableDuration, seekableDuration } = data;
    // the program date time of the playhead: sent natively, but missing from
    // the typings (seconds on iOS, milliseconds on Android)
    const { currentPlaybackTime } = data as OnProgressData & {
      currentPlaybackTime?: number;
    };
    this.bufferLengthMs = Math.max(
      0,
      Math.round((playableDuration - currentTime) * 1000),
    );
    this.liveLatencyMs = getLiveLatencyMs(
      currentTime,
      seekableDuration,
      currentPlaybackTime,
    );

    // the media bitrate, weighted by the time played at each bitrate
    const previous = this.lastProgressTime;
    this.lastProgressTime = currentTime;
    if (this.state !== 'playing' || previous === undefined) return;
    const step = currentTime - previous;
    if (step > 0 && step <= MAX_PROGRESS_STEP_S && this.bitrate > 0) {
      this.stats.onSegment((this.bitrate / 8) * step, step);
    }
  };

  handleBandwidthUpdate = (data: OnBandwidthUpdateData) => {
    if (this.isStopped) return;
    this.bitrate = data.bitrate;
    if (data.width && data.height) {
      this.width = Math.round(data.width);
      this.height = Math.round(data.height);
    }
  };

  handleEnd = () => {
    if (this.isStopped) return;
    this.setState('ended');
  };

  handleError = (data: OnVideoErrorData) => {
    if (this.isStopped) return;
    const { reason, code } = classifyVideoError(data);
    if (reason !== 'network') {
      this.fail(code);
      return;
    }
    // the first-frame timeout bounds the retries before the first frame
    if (!this.hasPlayed) this.stats.traceError(code);
    if (this.hasPlayed && !this.isPaused) this.setState('buffering');
    this.scheduleReload();
  };

  /** Whether a pause or a time away since `since` calls for a reload. */
  private isAwayTooLong = (since: number) =>
    Date.now() - since > MAX_RESUME_WITHOUT_RELOAD_MS;

  /**
   * Reloads the stream: the view re-keys the `<Video>`, and a live stream
   * starts again at the player's own live position.
   */
  private reload = () => {
    if (this.isStopped) return;
    clearTimeout(this.reloadTimer);
    this.reloadTimer = undefined;
    this.lastProgressTime = undefined;
    if (this.hasPlayed && !this.isPaused) this.setState('buffering');
    this.update({ reloadKey: this.snapshot.reloadKey + 1 });
  };

  /** Destroyed, or failed: events that arrive late are ignored. */
  private get isStopped() {
    return this.isDestroyed || this.hasFailed;
  }

  private scheduleReload = () => {
    if (this.reloadTimer !== undefined) return;
    const delay = Math.min(
      RELOAD_BASE_DELAY_MS * 2 ** this.reloadAttempts,
      RELOAD_MAX_DELAY_MS,
    );
    this.reloadAttempts++;
    this.reloadTimer = setTimeout(() => {
      this.reloadTimer = undefined;
      if (this.isStopped) return;
      this.lastProgressTime = undefined;
      this.update({ reloadKey: this.snapshot.reloadKey + 1 });
    }, delay);
  };

  private setState = (state: HlsPlaybackState) => {
    if (state === this.state) return;
    this.state = state;
    if (state === 'playing') {
      this.hasPlayed = true;
      this.reloadAttempts = 0;
      clearTimeout(this.firstFrameTimer);
    }
    this.stats.onState(state);
    this.onStateChange(state);
  };

  private fail = (code: string) => {
    if (this.isStopped) return;
    this.hasFailed = true;
    clearTimeout(this.firstFrameTimer);
    clearTimeout(this.reloadTimer);
    this.stats.fail(code);
    this.stats.stop();
    this.onError(new HlsPlaybackError(code));
  };

  private update = (change: Partial<ReactNativeVideoPlayerSnapshot>) => {
    this.snapshot = { ...this.snapshot, ...change };
    this.listeners.forEach((listener) => listener());
  };
}
