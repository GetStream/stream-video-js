import { Tracer } from '../rtc/Tracer';
import type { TraceSlice } from '../rtc/types';
import type { HLSPlaybackStats } from '../../gen/coordinator';
import type { HlsPlaybackState } from '../../hls/types';

type HlsPlaybackTotals = Pick<
  HLSPlaybackStats,
  | 'watch_duration_ms'
  | 'stall_count'
  | 'stall_duration_ms'
  | 'max_stall_duration_ms'
  | 'bitrate_kbps'
>;

/**
 * Counts an HLS player's watch time, stalls and media bitrate, and buffers
 * its events. A stall is waiting for data after playing; it ends on the next
 * state.
 *
 * @internal
 */
export class HlsStatsTracer {
  private readonly events = new Tracer(null, 100);

  private state: HlsPlaybackState = 'loading';
  private stateSince = performance.now();

  private watchMs = 0;
  private stallCount = 0;
  private stallMs = 0;
  private maxStallMs = 0;
  private mediaBytes = 0;
  private mediaSeconds = 0;

  /** The code the session ends with, unless playback recovers. */
  private errorCode: string | undefined;
  private hasPlayed = false;
  private isStalled = false;
  private isStopped = false;

  onState = (next: HlsPlaybackState) => {
    if (this.isStopped || next === this.state) return;

    this.closeSpan();
    if (next === 'playing') this.errorCode = undefined;
    if (next === 'playing' && !this.hasPlayed) {
      this.hasPlayed = true;
      this.events.trace('first_frame', null);
    }
    if (next === 'buffering' && this.state === 'playing') {
      this.isStalled = true;
      this.stallCount++;
      this.events.trace('stall_start', null);
    }

    if (next === 'ended') this.events.trace('stream_ended', null);
    this.state = next;
  };

  /** A segment of the stream was buffered: `bytes` for `seconds` of media. */
  onSegment = (bytes: number, seconds: number) => {
    if (this.isStopped || !(bytes > 0) || !(seconds > 0)) return;
    this.mediaBytes += bytes;
    this.mediaSeconds += seconds;
  };

  stop = () => {
    if (this.isStopped) return;
    this.closeSpan();
    this.isStopped = true;
  };

  sample = (): HlsPlaybackTotals => {
    const open = this.isStopped ? 0 : performance.now() - this.stateSince;
    const watching = this.state === 'playing' ? open : 0;
    const stalled = this.isStalled ? open : 0;

    return {
      watch_duration_ms: Math.round(this.watchMs + watching),
      stall_count: this.stallCount,
      stall_duration_ms: Math.round(this.stallMs + stalled),
      max_stall_duration_ms: Math.round(Math.max(this.maxStallMs, stalled)),
      bitrate_kbps: this.mediaSeconds
        ? Math.round((8 * this.mediaBytes) / this.mediaSeconds / 1000)
        : 0,
    };
  };

  /**
   * An error playback may still recover from, such as a load hls.js retries:
   * an `error` event on the timeline. The session ends with it unless
   * playback recovers. A repeat of the same code isn't traced again.
   */
  traceError = (code: string) => {
    if (code !== this.errorCode) this.events.trace('error', { code });
    this.errorCode = code;
  };

  /**
   * The failure playback ended with. Not a timeline event: the `ended`
   * report carries it, as `end_reason: 'error'` and `error_code`. Also after
   * `stop()`, so the final report carries it.
   */
  fail = (code: string) => {
    this.errorCode = code;
  };

  /**
   * The code the session ends with: the failure, or the error playback
   * hasn't recovered from, if any.
   */
  getErrorCode = () => this.errorCode;

  take = (): TraceSlice => this.events.take();

  private closeSpan = () => {
    const now = performance.now();
    const elapsed = now - this.stateSince;
    this.stateSince = now;
    if (this.state === 'playing') this.watchMs += elapsed;
    if (this.isStalled) {
      this.isStalled = false;
      this.stallMs += elapsed;
      this.maxStallMs = Math.max(this.maxStallMs, elapsed);
      this.events.trace('stall_end', { duration_ms: Math.round(elapsed) });
    }
  };
}
