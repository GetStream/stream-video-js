import {
  type SharedAudioContext,
  sharedAudioContext,
} from '../helpers/SharedAudioContext';

/**
 * How long to wait after an interruption ends before checking the device, so
 * a track the system unmutes or restarts by itself is left alone. Kept short:
 * every moment of waiting is a moment the others see and hear nothing.
 */
const CHECK_DELAY_MS = 500;
/**
 * How long to wait after a track ended before turning the device on again.
 */
const ENABLE_DELAY_MS = 1000;
const ENABLE_RETRY_DELAY_MS = 2000;
const MAX_ENABLE_ATTEMPTS = 3;
/**
 * How long after the last attempt an ended track gets a fresh attempt budget.
 */
const ENABLE_BUDGET_RESET_MS = 30_000;

export type TrackRecoveryOptions = {
  /**
   * Whether the device is a microphone, which is also restarted when it was
   * muted at the end of an interruption and unmuted afterwards.
   */
  isMicrophone: boolean;
  /**
   * Whether the device may be recovered at all (`resumeAfterInterruption`).
   */
  canRecover: () => boolean;
  /**
   * Whether the device is enabled.
   */
  isEnabled: () => boolean;
  /**
   * Whether a live track of the raw device stream is muted.
   */
  isMuted: () => boolean;
  /**
   * The raw microphone track, before any filter.
   */
  getAudioTrack: () => MediaStreamTrack | undefined;
  /**
   * Turns the device on again. Rejects when it is still unavailable.
   */
  enable: () => Promise<void>;
  /**
   * Restarts the device's stream, keeping it enabled.
   */
  restart: () => Promise<void>;
  trace: (phase: string, attempt?: number) => void;
  audioContext?: Pick<
    SharedAudioContext,
    'acquire' | 'isInterrupted' | 'watchInterruptions'
  >;
};

/**
 * Brings a microphone or camera back after an interruption (Siri, a phone
 * call, another app taking the device) on iOS. Depending on how the system
 * left the track, it:
 *
 * 1. turns the device on again when the track **ended** during the
 *    interruption, with a bounded number of attempts;
 * 2. restarts the stream when the track is still **muted** once the
 *    interruption is over: iOS can leave it muted for good, with no
 *    `unmute` event. A microphone that was still muted when the interruption
 *    ended is restarted even if it was unmuted since: WebKit unmutes it when
 *    another capture starts (e.g. the camera), but the capture stays stopped.
 *    Such a track isn't muted by the next interruption and delivers only
 *    zeros after it, with no event. See
 *    https://bugs.webkit.org/show_bug.cgi?id=319003.
 *
 * The device is checked when the shared audio context reports the end of an
 * interruption, never on a timer alone, so a device the system still holds
 * (an ongoing phone call) isn't restarted over and over. A check skipped
 * because the page was hidden or interrupted runs again once it is back.
 */
export class TrackRecovery {
  private readonly options: TrackRecoveryOptions;
  private readonly audioContext: NonNullable<
    TrackRecoveryOptions['audioContext']
  >;

  private started = false;
  // A cancelled enable can settle after another track has ended.
  private pendingEnable: symbol | undefined;
  private unwatch: (() => void) | undefined;
  private timer: ReturnType<typeof setTimeout> | undefined;
  private skipped = false;
  private inFlight = false;
  /**
   * A check came while a recovery was in flight, so it runs once that
   * recovery is done.
   */
  private checkDeferred = false;
  /**
   * The microphone track that was still muted when an interruption ended.
   * It is replaced even if it is unmuted by the time it is checked.
   */
  private mutedAtInterruptionEnd: MediaStreamTrack | undefined;
  private enableAttempts = 0;
  private lastEnableAttemptAt: number | undefined;
  /**
   * Bumped whenever a pending check becomes stale, so the result of one that
   * settles afterwards is ignored.
   */
  private generation = 0;

  constructor(opts: TrackRecoveryOptions) {
    this.options = opts;
    this.audioContext = opts.audioContext ?? sharedAudioContext;
  }

  /**
   * Checks the device after each interruption while it is enabled.
   */
  start = () => {
    this.started = true;
    this.updateWatching();
  };

  /**
   * Stops the checks once the device is disabled. An ended track waiting to
   * be turned on again keeps waiting.
   */
  stop = () => {
    this.started = false;
    this.mutedAtInterruptionEnd = undefined;
    if (!this.pendingEnable) this.reset();
    this.updateWatching();
  };

  /**
   * A user action decides what happens to the device from now on, so
   * anything pending is dropped and the result of an attempt in flight is
   * ignored.
   */
  cancel = () => {
    if (this.pendingEnable) this.options.trace('cancelled');
    this.pendingEnable = undefined;
    this.reset();
    this.updateWatching();
  };

  /**
   * Whether an ended track waits to be turned on again: the device reads as
   * disabled meanwhile.
   */
  isRecoveringEndedTrack = () => !!this.pendingEnable;

  /**
   * The system ended the track during an interruption, and the device was
   * disabled. Turns it on again once the interruption is over. Attempts count
   * across ends that follow each other closely, so a device that keeps
   * ending right after it was turned on isn't retried forever.
   */
  onTrackEnded = () => {
    if (this.pendingEnable || !this.options.canRecover()) return;
    this.reset();
    const last = this.lastEnableAttemptAt;
    if (last === undefined || Date.now() - last >= ENABLE_BUDGET_RESET_MS) {
      this.enableAttempts = 0;
    }
    if (this.enableAttempts >= MAX_ENABLE_ATTEMPTS) {
      return this.options.trace('gaveUp', this.enableAttempts);
    }
    this.pendingEnable = Symbol();
    this.options.trace('ended');
    this.updateWatching();
    this.scheduleCheck(ENABLE_DELAY_MS);
  };

  private reset = () => {
    this.generation += 1;
    this.skipped = false;
    this.checkDeferred = false;
    clearTimeout(this.timer);
    this.timer = undefined;
  };

  private scheduleCheck = (delayMs = CHECK_DELAY_MS) => {
    clearTimeout(this.timer);
    this.timer = setTimeout(() => {
      this.timer = undefined;
      void this.check();
    }, delayMs);
  };

  private updateWatching = () => {
    const watching = this.started || this.isRecoveringEndedTrack();
    if (watching && !this.unwatch) {
      // the shared context reports interruptions only once it exists
      const lease = this.options.isMicrophone
        ? this.audioContext.acquire()
        : undefined;
      const unwatchContext = this.audioContext.watchInterruptions(
        this.onInterruptionChange,
      );
      document.addEventListener('visibilitychange', this.onVisibilityChange);
      this.unwatch = () => {
        document.removeEventListener(
          'visibilitychange',
          this.onVisibilityChange,
        );
        unwatchContext();
        lease?.release();
      };
    } else if (!watching && this.unwatch) {
      this.unwatch();
      this.unwatch = undefined;
    }
  };

  /**
   * A new interruption drops the pending check: the device is likely
   * unavailable again, and the next end schedules one.
   */
  private onInterruptionChange = (interrupted: boolean) => {
    this.reset();
    if (interrupted) return;
    if (this.options.isMicrophone && this.options.isMuted()) {
      this.mutedAtInterruptionEnd = this.options.getAudioTrack();
    }
    this.scheduleCheck();
  };

  /**
   * An interruption can end while the page is hidden, which skips the check,
   * so returning to the page runs it. Only a skipped check runs, so a device
   * the system still holds isn't restarted.
   */
  private onVisibilityChange = () => {
    if (document.hidden || !this.skipped) return;
    this.skipped = false;
    this.scheduleCheck();
  };

  private isInterrupted = () =>
    this.audioContext.isInterrupted() ||
    (typeof document !== 'undefined' && document.hidden);

  private check = async () => {
    if (this.inFlight) {
      this.checkDeferred = true;
      return;
    }
    const { isEnabled, canRecover, isMuted, getAudioTrack, trace } =
      this.options;
    const pending = this.pendingEnable;
    if (!pending && (!isEnabled() || !canRecover())) return;
    if (this.isInterrupted()) {
      this.skipped = true;
      return trace('skipped');
    }

    this.inFlight = true;
    try {
      if (pending) {
        await this.enableEndedTrack(pending);
      } else if (isMuted()) {
        trace('muted');
        await this.restartTrack();
      } else if (
        this.mutedAtInterruptionEnd &&
        this.mutedAtInterruptionEnd === getAudioTrack()
      ) {
        trace('unmutedAfterInterruption');
        await this.restartTrack();
      }
    } finally {
      this.inFlight = false;
      if (this.checkDeferred) {
        this.checkDeferred = false;
        if (!this.timer) this.scheduleCheck();
      }
    }
  };

  private enableEndedTrack = async (pending: symbol) => {
    const { enable, trace } = this.options;
    const attempt = ++this.enableAttempts;
    this.lastEnableAttemptAt = Date.now();
    trace('enable', attempt);
    let enabled = true;
    try {
      await enable();
    } catch {
      enabled = false;
    }
    if (pending !== this.pendingEnable) return;
    if (!enabled && attempt < MAX_ENABLE_ATTEMPTS) {
      return this.scheduleCheck(ENABLE_RETRY_DELAY_MS);
    }
    trace(enabled ? 'enabled' : 'gaveUp', attempt);
    this.pendingEnable = undefined;
    this.updateWatching();
  };

  private restartTrack = async () => {
    const { restart, trace, isMuted } = this.options;
    const generation = this.generation;
    try {
      await restart();
    } catch {
      if (generation === this.generation) trace('restartFailed');
      return;
    }
    if (generation !== this.generation) return;
    trace(isMuted() ? 'stillMuted' : 'restarted');
  };
}
