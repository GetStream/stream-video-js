import { videoLoggerSystem } from '../logger';
import type { Tracer } from '../stats';
import { retryInterval, timeboxed } from '../coordinator/connection/utils';
import { isWebKit } from './browsers';

type MediaKind = 'audio' | 'video';

/** Reloads allowed per stall episode. */
const MAX_RELOADS = 3;
/** The wait before the first retry of a reload, doubled for each next one. */
const RELOAD_BACKOFF_MS = 5000;
/** A stall reported after this quiet period starts a new episode. */
const RELOAD_EPISODE_GAP_MS = 30000;
/**
 * Wait after `canplay` before treating a still-paused audio element as
 * stalled on startup (e.g. WebKit bug 328988 on Safari 27, where remote
 * audio stays paused through `canplay` without firing `playing` or `pause`).
 * Gives an in-flight initial `play()` time to start.
 */
const CANPLAY_PAUSED_DELAY_MS = 500;

export type MediaPlaybackWatchdogOptions = {
  element: HTMLMediaElement;
  kind: MediaKind;
  tracer: Tracer;
  sessionId?: string;
  trackType?: string;
  isBlocked?: () => boolean;
  isInterrupted?: () => boolean;
  retryOnPause?: boolean;
  rearmDelay?: number;
  onGiveUp?: () => void;
  onPlayBlocked?: () => void;
};

/**
 * Watches a single audio or video element and attempts to recover playback
 * after the element transitions to a paused or suspended state unexpectedly.
 */
export class MediaPlaybackWatchdog {
  private logger = videoLoggerSystem.getLogger('MediaPlaybackWatchdog');
  readonly kind: MediaKind;
  private readonly traceInfo: {
    kind: MediaKind;
    sessionId?: string;
    trackType?: string;
  };
  private readonly isBlocked: () => boolean;
  private readonly isInterrupted: () => boolean;
  private readonly retryOnPause: boolean;
  private readonly rearmDelay: number;
  private readonly onGiveUp: () => void;
  private readonly onPlayBlocked: () => void;
  private element: HTMLMediaElement;
  private tracer: Tracer;
  private controller = new AbortController();
  private pendingTimer: ReturnType<typeof setTimeout> | undefined;
  private canPlayTimer: ReturnType<typeof setTimeout> | undefined;
  private verifyPlaybackAfterCanPlay = false;
  private settleTimer: ReturnType<typeof setTimeout> | undefined;
  private attempt = 0;
  private reloads = 0;
  private nextReloadAt = 0;
  private lastStallAt: number | undefined;
  private detachedSource: MediaProvider | undefined;
  private ownPause = false;
  private disposed = false;
  private stopped = false;

  constructor(opts: MediaPlaybackWatchdogOptions) {
    this.element = opts.element;
    this.kind = opts.kind;
    this.traceInfo = {
      kind: opts.kind,
      sessionId: opts.sessionId,
      trackType: opts.trackType,
    };
    this.tracer = opts.tracer;
    this.isBlocked = opts.isBlocked ?? (() => false);
    this.isInterrupted = opts.isInterrupted ?? (() => false);
    this.retryOnPause = opts.retryOnPause ?? true;
    this.rearmDelay = opts.rearmDelay ?? 0;
    this.onGiveUp = opts.onGiveUp ?? (() => {});
    this.onPlayBlocked = opts.onPlayBlocked ?? (() => {});
    this.attach();
  }

  private attach = () => {
    if (this.disposed) return;
    const { signal } = this.controller;
    this.element.addEventListener('pause', this.onPauseOrSuspend, { signal });
    this.element.addEventListener('suspend', this.onPauseOrSuspend, { signal });
    this.element.addEventListener('playing', this.onPlaying, { signal });
    // Only WebKit needs this check. Elsewhere, a play() that is still pending
    // (e.g., in a background tab) would be mistaken for an autoplay block.
    if (this.kind === 'audio' && isWebKit()) {
      this.element.addEventListener('canplay', this.onCanPlay, { signal });
    }
  };

  /**
   * The media the watched element plays.
   */
  getSource = () => this.element.srcObject;

  /**
   * Whether the watched element has a source and is playing it.
   */
  isPlaying = () => {
    const { srcObject, paused, ended } = this.element;
    return !this.disposed && !!srcObject && !paused && !ended;
  };

  dispose = () => {
    if (this.disposed) return;
    this.disposed = true;
    this.controller.abort();
    this.clearTimers();
    this.detachedSource = undefined;
  };

  /**
   * Takes the source away from the element and cancels any scheduled
   * recovery, e.g. so Chromium can release a dead audio output that the
   * element keeps in use. {@link reattach} gives the same source back.
   *
   * @returns whether a source was detached.
   */
  detach = (): boolean => {
    if (this.disposed || this.detachedSource) return false;
    const { srcObject } = this.element;
    if (!srcObject) return false;
    this.clearTimers();
    this.attempt = 0;
    this.stopped = false;
    this.verifyPlaybackAfterCanPlay = false;
    this.detachedSource = srcObject;
    this.element.srcObject = null;
    return true;
  };

  /**
   * Gives back the source {@link detach} took and plays it. Does nothing if
   * nothing is detached, the watchdog was disposed, or the element got
   * another source meanwhile.
   */
  reattach = () => {
    const source = this.detachedSource;
    this.detachedSource = undefined;
    if (!source || this.disposed || this.element.srcObject) return;
    this.element.srcObject = source;
    this.attemptPlay().catch((err) => {
      this.logger.warn(`Failed to reattach ${this.kind} playback`, err);
    });
  };

  /**
   * Starts a fresh recovery cycle, e.g. after a media interruption ended.
   * Unlike a regular pause-triggered recovery, it also tries elements that
   * were skipped as blocked or not ready, since those conditions may have
   * cleared together with the interruption.
   */
  rearm = () => {
    if (this.disposed) return;
    this.clearTimers();
    this.attempt = 0;
    this.stopped = false;
    const { paused, srcObject, ended } = this.element;
    if (!paused || !srcObject || ended) return;
    this.pendingTimer = setTimeout(this.attemptPlay, this.rearmDelay);
  };

  /**
   * Cancels a scheduled recovery attempt, e.g. one a restart replaces.
   */
  cancel = () => {
    this.clearTimers();
  };

  /**
   * Pauses a playing element as the first half of a restart, without that
   * pause starting a recovery. {@link playNow} completes the restart.
   */
  pauseForRestart = () => {
    if (this.disposed) return;
    this.clearTimers();
    const { paused, srcObject, ended } = this.element;
    if (paused || !srcObject || ended) return;
    this.tracer.trace('mediaPlayback.recover.restart', this.traceInfo);
    this.ownPause = true;
    this.element.pause();
  };

  /**
   * Plays a paused element right away, with a fresh recovery budget.
   */
  playNow = () => {
    if (this.disposed) return;
    this.clearTimers();
    this.attempt = 0;
    this.stopped = false;
    const { paused, srcObject, ended } = this.element;
    if (!paused || !srcObject || ended) return;
    void this.attemptPlay();
  };

  /**
   * Plays a paused element inside a user gesture, unless a recovery attempt
   * is already scheduled. Unlike {@link playNow}, it keeps the recovery
   * budget, so repeated gestures don't restart a failing recovery.
   */
  playOnGesture = () => {
    if (this.disposed || this.pendingTimer) return;
    const { paused, srcObject, ended } = this.element;
    if (!paused || !srcObject || ended) return;
    void this.attemptPlay();
  };

  /**
   * Reloads a playing element whose media no longer plays out, e.g. remote
   * audio that keeps arriving but is never rendered after an audio focus
   * loss on Android. The element reports it is playing, so a `play()` alone
   * does nothing; re-assigning the source rebuilds its renderer.
   *
   * Meant to be called on every stall report. Retries back off, and an
   * episode gives up after {@link MAX_RELOADS} reloads. A report that comes
   * after a quiet period starts a new episode with a fresh budget. A page
   * that has never had a user gesture isn't reloaded: the autoplay policy
   * could reject the new `play()`.
   *
   * @returns whether the element was reloaded.
   */
  reload = (): boolean => {
    const now = Date.now();
    const lastStallAt = this.lastStallAt;
    this.lastStallAt = now;
    if (
      lastStallAt === undefined ||
      now - lastStallAt > RELOAD_EPISODE_GAP_MS
    ) {
      this.reloads = 0;
      this.nextReloadAt = 0;
    }
    if (this.disposed || this.isInterrupted()) return false;
    const { srcObject, paused, ended } = this.element;
    if (!srcObject || paused || ended) return false;
    if (!hasHadUserGesture()) return false;
    if (now < this.nextReloadAt) return false;
    if (this.reloads >= MAX_RELOADS) {
      if (this.reloads === MAX_RELOADS) {
        this.reloads += 1;
        this.tracer.trace('mediaPlayback.reload.giveUp', this.traceInfo);
      }
      return false;
    }
    this.reloads += 1;
    this.nextReloadAt = now + RELOAD_BACKOFF_MS * 2 ** (this.reloads - 1);
    this.tracer.trace('mediaPlayback.reload', {
      ...this.traceInfo,
      reloads: this.reloads,
    });
    this.clearTimers();
    this.attempt = 0;
    this.stopped = false;
    this.element.srcObject = null;
    this.element.srcObject = srcObject;
    this.attemptPlay().catch((err) => {
      this.logger.warn(`Failed to reload ${this.kind} playback`, err);
    });
    return true;
  };

  private clearTimers = () => {
    if (this.pendingTimer) clearTimeout(this.pendingTimer);
    this.pendingTimer = undefined;
    if (this.canPlayTimer) clearTimeout(this.canPlayTimer);
    this.canPlayTimer = undefined;
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = undefined;
  };

  private onPlaying = () => {
    // Safari can deliver a queued playing event after the element has paused.
    if (this.element.paused) return;
    this.verifyPlaybackAfterCanPlay = false;
    if (this.pendingTimer) clearTimeout(this.pendingTimer);
    this.pendingTimer = undefined;
    if (this.canPlayTimer) clearTimeout(this.canPlayTimer);
    this.canPlayTimer = undefined;
    if (this.attempt === 0 || this.settleTimer) return;
    this.settleTimer ??= setTimeout(this.onSettled, 1000);
  };

  private onSettled = () => {
    this.settleTimer = undefined;
    if (this.element.paused) return;
    this.tracer.trace('mediaPlayback.recover.success', {
      ...this.traceInfo,
      attempts: this.attempt,
    });
    this.attempt = 0;
    this.stopped = false;
  };

  /**
   * Media elements backed by a MediaStream fire `suspend` routinely (after
   * the initial load, on source swaps, on layer switches), so a `suspend`
   * that needs no recovery is ignored without a trace. An explicit `pause`
   * is rare and always traced, along with the reason recovery was skipped.
   */
  private onPauseOrSuspend = (event: Event) => {
    if (event.type === 'pause' && this.ownPause) {
      this.ownPause = false;
      return;
    }
    if (this.disposed || this.stopped || this.pendingTimer) return;
    const skipReason = this.computeSkipReason();
    if (skipReason) {
      if (event.type === 'pause') {
        this.tracer.trace('mediaPlayback.paused', {
          ...this.traceInfo,
          reason: event.type,
          skipped: skipReason,
        });
      }
      return;
    }
    if (!this.retryOnPause) {
      if (event.type === 'pause') {
        this.tracer.trace('mediaPlayback.paused', {
          ...this.traceInfo,
          reason: event.type,
          skipped: 'awaitingRearm',
        });
      }
      return;
    }
    this.tracer.trace('mediaPlayback.paused', {
      ...this.traceInfo,
      reason: event.type,
    });
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = undefined;
    this.scheduleRecovery();
  };

  private scheduleRecovery = () => {
    if (this.disposed || this.stopped || this.pendingTimer) return;
    const skipReason = this.computeSkipReason();
    if (skipReason) {
      this.tracer.trace('mediaPlayback.recover.skipped', {
        ...this.traceInfo,
        reason: skipReason,
      });
      return;
    }

    if (this.attempt >= 10) {
      this.stopped = true;
      this.clearTimers();
      this.tracer.trace('mediaPlayback.recover.giveUp', {
        ...this.traceInfo,
        attempts: this.attempt,
      });
      this.onGiveUp();
      return;
    }
    const delay = this.attempt === 0 ? 0 : retryInterval(this.attempt);
    this.pendingTimer = setTimeout(this.attemptPlay, delay);
  };

  private computeSkipReason = (): string | undefined => {
    if (this.disposed) return 'disposed';
    if (!this.element.srcObject) return 'noSrc';
    if (this.element.ended) return 'ended';
    if (this.isInterrupted()) return 'interrupted';
    if (this.isBlocked()) return 'blocked';
    const HAVE_CURRENT_DATA = 2;
    if (this.element.readyState < HAVE_CURRENT_DATA) return 'notReady';
    if (!this.element.paused) return 'notPaused';
    return undefined;
  };

  /**
   * Detects remote audio that became playable (`canplay`) while remaining
   * paused (WebKit bug 328988: Safari 27 leaves renderer-less `<audio>`
   * elements paused even while capturing the microphone, firing `canplay`
   * without `play`, `playing`, or `pause`). Waits briefly so an in-flight
   * initial `play()` can finish, then tries `play()` and marks the element
   * blocked if it still does not play, so the UI surfaces it and the next
   * user gesture resumes it.
   */
  private onCanPlay = () => {
    if (this.stopped || this.computeSkipReason()) return;
    this.verifyPlaybackAfterCanPlay = true;
    if (this.pendingTimer || this.canPlayTimer) return;
    this.canPlayTimer = setTimeout(
      this.onPausedAfterCanPlay,
      CANPLAY_PAUSED_DELAY_MS,
    );
  };

  private onPausedAfterCanPlay = async () => {
    this.canPlayTimer = undefined;
    if (this.disposed || this.stopped || this.pendingTimer) return;
    if (this.computeSkipReason()) return;
    this.tracer.trace('mediaPlayback.paused', {
      ...this.traceInfo,
      reason: 'canplay',
    });
    if (this.settleTimer) clearTimeout(this.settleTimer);
    this.settleTimer = undefined;
    await this.attemptPlay();
  };

  private attemptPlay = async () => {
    this.pendingTimer = undefined;
    if (this.disposed) return;
    if (this.isInterrupted()) {
      this.tracer.trace('mediaPlayback.recover.skipped', {
        ...this.traceInfo,
        reason: 'interrupted',
      });
      return;
    }
    const verifyPlayback = this.verifyPlaybackAfterCanPlay;
    this.verifyPlaybackAfterCanPlay = false;
    clearTimeout(this.canPlayTimer);
    this.canPlayTimer = undefined;
    this.attempt += 1;
    this.tracer.trace('mediaPlayback.recover.attempt', {
      ...this.traceInfo,
      attempt: this.attempt,
    });
    try {
      await timeboxed([this.element.play()], 2000);
      if (!verifyPlayback) return;
    } catch (err) {
      if (this.disposed) return;
      this.logger.warn(`Failed to recover ${this.kind} playback`, err);
      const policyBlocked =
        this.kind === 'audio' &&
        (err as Error | undefined)?.name === 'NotAllowedError';
      if (!policyBlocked && !verifyPlayback) {
        this.scheduleRecovery();
        return;
      }
    }
    if (verifyPlayback && this.computeSkipReason()) return;
    this.tracer.trace('mediaPlayback.recover.blocked', this.traceInfo);
    this.onPlayBlocked();
  };
}

/**
 * Whether the page has had a user gesture, so the autoplay policy lets a
 * reloaded element play. Assumed true where the browser doesn't tell.
 */
const hasHadUserGesture = () => {
  if (typeof navigator === 'undefined') return true;
  return navigator.userActivation?.hasBeenActive ?? true;
};
