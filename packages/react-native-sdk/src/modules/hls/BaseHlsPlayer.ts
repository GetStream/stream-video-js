import {
  HlsPlaybackError,
  HlsStatsTracer,
  type HlsPlaybackState,
  type HlsPlayer,
  type HlsPlayerCallbacks,
  type HlsPlayerMetrics,
} from '@stream-io/video-client';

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

/** Progress reports further apart than this are gaps, not watched media. */
const MAX_PROGRESS_STEP_S = 5;

/**
 * Why playback failed, as the native SDKs report it. `network` errors are
 * retried with a reload; the others end playback.
 */
export type HlsErrorReason = 'network' | 'source' | 'decoder' | 'other';

export type BaseHlsPlayerOptions = {
  /**
   * How many reloads in a row may fail after the first frame before playback
   * fails. Unset: network errors are retried for as long as they come.
   */
  maxReloadAttempts?: number;
};

let nextPlayerId = 0;

/**
 * The playback logic an RN HLS player shares, whatever native player it
 * drives: the call's playback state, the first-frame timeout, reloads with
 * backoff, pause and resume, the time the app is away, and the stats.
 *
 * A subclass turns its native player's events into calls to the protected
 * members, and reloads or resumes the native player when asked. It also
 * holds a snapshot its view subscribes to (`useSyncExternalStore`).
 *
 * @internal
 */
export abstract class BaseHlsPlayer<
  Snapshot extends object,
> implements HlsPlayer {
  readonly id = ++nextPlayerId;
  readonly playlistUrl: string;
  readonly stats = new HlsStatsTracer();

  private readonly onStateChange: HlsPlayerCallbacks['onStateChange'];
  private readonly onError: HlsPlayerCallbacks['onError'];
  private readonly maxReloadAttempts: number | undefined;

  private snapshot: Snapshot;
  private readonly listeners = new Set<() => void>();

  protected state: HlsPlaybackState = 'loading';
  protected hasPlayed = false;
  protected isPaused = false;
  protected isBuffering = false;
  protected isSeeking = false;
  /** When the app left the foreground, to reload after a long time away. */
  protected inactiveSince: number | undefined;

  protected width = 0;
  protected height = 0;
  protected bitrate = 0;
  protected bufferLengthMs = 0;
  protected liveLatencyMs = 0;

  private hasStarted = false;
  protected isDestroyed = false;
  private hasFailed = false;
  private firstFrameTimer: ReturnType<typeof setTimeout> | undefined;
  private reloadTimer: ReturnType<typeof setTimeout> | undefined;
  private reloadAttempts = 0;
  private lastProgressTime: number | undefined;
  /** When the viewer paused, to reload a resume after a long pause. */
  private pausedAt: number | undefined;

  constructor(
    playlistUrl: string,
    callbacks: HlsPlayerCallbacks,
    initialSnapshot: Snapshot,
    options: BaseHlsPlayerOptions = {},
  ) {
    this.playlistUrl = playlistUrl;
    this.onStateChange = callbacks.onStateChange;
    this.onError = callbacks.onError;
    this.snapshot = initialSnapshot;
    this.maxReloadAttempts = options.maxReloadAttempts;
  }

  /** Reloads the native player, so a live stream plays live again. */
  protected abstract reloadMedia: () => void;
  /** Resumes the native player after the app was away for a short time. */
  protected abstract resumeMedia: () => void;
  /** Whether there is a native player to resume. */
  protected abstract canResumeMedia: () => boolean;
  /** Releases the native player, once, on `destroy()`. */
  protected abstract releaseMedia: () => void;
  /** Sets the native player's volume, from 0 to 1. */
  abstract setVolume: (volume: number) => void;

  start = () => {
    if (this.isDestroyed || this.hasStarted) return;
    this.hasStarted = true;
    this.onStateChange(this.state);
    this.firstFrameTimer = setTimeout(() => {
      this.fail('load_timeout');
    }, FIRST_FRAME_TIMEOUT_MS);
    this.startMedia();
  };

  destroy = () => {
    if (this.isDestroyed) return;
    this.isDestroyed = true;
    clearTimeout(this.firstFrameTimer);
    clearTimeout(this.reloadTimer);
    this.stats.stop();
    this.releaseMedia();
    this.listeners.clear();
  };

  getMetrics = (): HlsPlayerMetrics => ({
    width: this.width,
    height: this.height,
    // reported by neither react-native-video nor expo-video
    dropped_frames: 0,
    buffer_length_ms: this.bufferLengthMs,
    live_latency_ms: this.liveLatencyMs,
  });

  /** Pauses or resumes playback, as the viewer asked. */
  setPaused = (paused: boolean) => {
    if (paused === this.isPaused) return;
    this.isPaused = paused;
    if (!this.isStopped) this.pauseMedia(paused);
    if (paused) {
      this.pausedAt = Date.now();
      if (this.hasPlayed) this.setState('paused');
      return;
    }
    const { pausedAt } = this;
    this.pausedAt = undefined;
    if (this.state !== 'paused') return;
    // the native player reports playing again once it resumes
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

  /** When the app leaves the foreground (inactive or in the background). */
  markInactive = () => {
    if (this.inactiveSince === undefined) this.inactiveSince = Date.now();
  };

  /**
   * When the app becomes active again: unless the viewer paused, resumes
   * playback, or reloads the stream after a long time away, so it plays live
   * again instead of where it stopped. iOS pauses the player when the app
   * turns inactive (Notification Center, Control Center) and may not resume
   * it on its own.
   */
  resumeAfterInactive = () => {
    const { inactiveSince } = this;
    this.inactiveSince = undefined;
    if (this.isStopped || !this.canResumeMedia() || this.isPaused) return;
    if (inactiveSince !== undefined && this.isAwayTooLong(inactiveSince)) {
      this.reload();
      return;
    }
    this.resumeMedia();
  };

  // For subclasses

  /** Starts the native player, on `start()`. */
  protected startMedia = () => {};

  /**
   * Pauses or resumes the native player, when the viewer asks. Not needed
   * where the view passes `paused` to the native player itself.
   */
  protected pauseMedia: (paused: boolean) => void = () => {};

  /** Destroyed, or failed: events that arrive late are ignored. */
  protected get isStopped() {
    return this.isDestroyed || this.hasFailed;
  }

  /**
   * The first frame. Some players send it again on pause and resume, so
   * after the first frame the state follows the playing events only.
   */
  protected firstFrame = () => {
    if (this.isStopped || this.hasPlayed) return;
    if (this.isPaused || this.isBuffering) return;
    this.setState('playing');
  };

  /**
   * The playhead moved to `currentTime` (seconds): feeds the bitrate of the
   * time played into the stats.
   */
  protected progress = (currentTime: number) => {
    const previous = this.lastProgressTime;
    this.lastProgressTime = currentTime;
    if (this.state !== 'playing' || previous === undefined) return;
    const step = currentTime - previous;
    if (step > 0 && step <= MAX_PROGRESS_STEP_S && this.bitrate > 0) {
      this.stats.onSegment((this.bitrate / 8) * step, step);
    }
  };

  /** A failed playback: retried with a reload for network errors. */
  protected playbackError = (reason: HlsErrorReason, code: string) => {
    if (this.isStopped) return;
    if (reason !== 'network') {
      this.fail(code);
      return;
    }
    if (
      this.hasPlayed &&
      this.maxReloadAttempts !== undefined &&
      this.reloadAttempts >= this.maxReloadAttempts
    ) {
      this.fail(code);
      return;
    }
    // the first-frame timeout bounds the retries before the first frame
    if (!this.hasPlayed) this.stats.traceError(code);
    if (this.hasPlayed && !this.isPaused) this.setState('buffering');
    this.scheduleReload();
  };

  protected setState = (state: HlsPlaybackState) => {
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

  protected update = (change: Partial<Snapshot>) => {
    this.snapshot = { ...this.snapshot, ...change };
    this.listeners.forEach((listener) => listener());
  };

  /** Whether a pause or a time away since `since` calls for a reload. */
  private isAwayTooLong = (since: number) =>
    Date.now() - since > MAX_RESUME_WITHOUT_RELOAD_MS;

  /**
   * Reloads the stream: a live stream starts again at the player's own live
   * position.
   */
  private reload = () => {
    if (this.isStopped) return;
    clearTimeout(this.reloadTimer);
    this.reloadTimer = undefined;
    this.lastProgressTime = undefined;
    if (this.hasPlayed && !this.isPaused) this.setState('buffering');
    this.reloadMedia();
  };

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
      this.reloadMedia();
    }, delay);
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
}
