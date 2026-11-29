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
>;

/**
 * Counts an HLS player's watch time and stalls, and buffers its events.
 * A stall is waiting for data after playing; it ends on the next state.
 */
export class HlsStatsTracer {
  private readonly events = new Tracer(null, 100);

  private state: HlsPlaybackState = 'loading';
  private stateSince = performance.now();

  private watchMs = 0;
  private stallCount = 0;
  private stallMs = 0;
  private maxStallMs = 0;

  private isStalled = false;
  private isStopped = false;

  onState = (next: HlsPlaybackState) => {
    if (this.isStopped || next === this.state) return;

    this.closeSpan();
    if (next === 'buffering' && this.state === 'playing') {
      this.isStalled = true;
      this.stallCount++;
      this.events.trace('stall_start', null);
    }

    if (next === 'ended') this.events.trace('stream_ended', null);
    this.state = next;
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
    };
  };

  /** Also after `stop()`, so the final report carries the failure. */
  traceError = (code: string) => {
    this.events.trace('error', { code });
  };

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
