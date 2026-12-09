export interface AdaptiveAudioJitterBufferOptions {
  /** Sampling cadence in milliseconds. Defaults to 1000 ms. */
  pollIntervalMs?: number;
  /** Minimum target delay in ms when packet loss is active. Defaults to 90 ms. */
  minBoostMs?: number;
  /** Hard upper ceiling in ms so receiver jitter buffer memory stays strictly bounded. Defaults to 155 ms. */
  maxCapMs?: number;
  /** Step size in ms when decaying target back toward browser default on clean intervals. Defaults to 25 ms. */
  decayStepMs?: number;
  /** Number of consecutive clean ticks before stepping target back down. Defaults to 2. */
  cleanTicksBeforeDecay?: number;
  /** Default RTT estimate (ms) used until a candidate-pair RTT stat is observed. Defaults to 60 ms. */
  fallbackRttMs?: number;
  /** Interval packet loss % threshold that engages/maintains buffer boost. Defaults to 1.0%. */
  lossThresholdPct?: number;
}

type AugmentedAudioReceiver = RTCRtpReceiver & {
  jitterBufferTarget?: number | null;
  playoutDelayHint?: number | null;
};

interface ReceiverSnapshot {
  packetsReceived: number;
  packetsLost: number;
  totalSamplesReceived: number;
  concealedSamples: number;
}

interface TrackedReceiverState {
  receiver: AugmentedAudioReceiver;
  track: MediaStreamTrack;
  onEnded: () => void;
  prev?: ReceiverSnapshot;
  currentTargetMs: number | null;
  cleanTicks: number;
}

const DEFAULT_POLL_INTERVAL_MS = 1000;
const DEFAULT_MIN_BOOST_MS = 90;
const DEFAULT_MAX_CAP_MS = 155;
const DEFAULT_DECAY_STEP_MS = 25;
const DEFAULT_CLEAN_TICKS_BEFORE_DECAY = 2;
const DEFAULT_FALLBACK_RTT_MS = 60;
const DEFAULT_LOSS_THRESHOLD_PCT = 1.0;
const SEVERE_LOSS_PCT = 5.0;
const CONGESTION_RTT_GUARD_MS = 250;
const MAX_TRACKED_RECEIVERS = 64;

/**
 * Dynamically adapts WebRTC's audio `RTCRtpReceiver.jitterBufferTarget` (with
 * `playoutDelayHint` fallback) per remote audio receiver.
 *
 * - On clean networks, leaves `jitterBufferTarget` at `null` (browser default
 *   ~20-50 ms) so clean calls pay zero latency or memory overhead.
 * - On lossy / bursty networks, raises the target proportionally to observed
 *   RTT so audio NACK retransmissions and NetEQ PLC/RED have enough playout
 *   headroom to arrive before decode.
 * - Enforces a strict upper cap (`maxCapMs`, default 200 ms ≈ 10 Opus frames)
 *   and decays smoothly back to `null` once the network recovers so memory and
 *   latency remain strictly bounded.
 */
export class AdaptiveAudioJitterBufferController {
  private readonly pc: RTCPeerConnection;
  private readonly pollIntervalMs: number;
  private readonly minBoostMs: number;
  private readonly maxCapMs: number;
  private readonly decayStepMs: number;
  private readonly cleanTicksBeforeDecay: number;
  private readonly fallbackRttMs: number;
  private readonly lossThresholdPct: number;

  private readonly tracked = new Map<RTCRtpReceiver, TrackedReceiverState>();
  private timer?: ReturnType<typeof setInterval>;
  private polling = false;
  private disposed = false;

  constructor(
    pc: RTCPeerConnection,
    opts: AdaptiveAudioJitterBufferOptions = {},
  ) {
    this.pc = pc;
    this.pollIntervalMs = opts.pollIntervalMs ?? DEFAULT_POLL_INTERVAL_MS;
    this.minBoostMs = Math.max(40, opts.minBoostMs ?? DEFAULT_MIN_BOOST_MS);
    this.maxCapMs = Math.max(
      this.minBoostMs,
      opts.maxCapMs ?? DEFAULT_MAX_CAP_MS,
    );
    this.decayStepMs = Math.max(10, opts.decayStepMs ?? DEFAULT_DECAY_STEP_MS);
    this.cleanTicksBeforeDecay = Math.max(
      1,
      opts.cleanTicksBeforeDecay ?? DEFAULT_CLEAN_TICKS_BEFORE_DECAY,
    );
    this.fallbackRttMs = opts.fallbackRttMs ?? DEFAULT_FALLBACK_RTT_MS;
    this.lossThresholdPct = opts.lossThresholdPct ?? DEFAULT_LOSS_THRESHOLD_PCT;
  }

  trackReceiver(receiver: RTCRtpReceiver, track: MediaStreamTrack): void {
    if (this.disposed) return;
    if (track.kind !== 'audio' || track.readyState === 'ended') return;
    const existing = this.tracked.get(receiver);
    if (existing) {
      if (existing.track === track) return;
      this.untrackReceiver(receiver);
    }
    if (this.tracked.size >= MAX_TRACKED_RECEIVERS) {
      this.pruneEnded();
      if (this.tracked.size >= MAX_TRACKED_RECEIVERS) return;
    }

    const onEnded = () => {
      this.untrackReceiver(receiver);
    };
    track.addEventListener?.('ended', onEnded);

    this.tracked.set(receiver, {
      receiver: receiver as AugmentedAudioReceiver,
      track,
      onEnded,
      currentTargetMs: null,
      cleanTicks: 0,
    });
    this.ensureTimer();
  }

  untrackReceiver(receiver: RTCRtpReceiver): void {
    const entry = this.tracked.get(receiver);
    if (!entry) return;
    entry.track.removeEventListener?.('ended', entry.onEnded);
    this.applyTarget(entry, null);
    this.tracked.delete(receiver);
    if (this.tracked.size === 0) {
      this.stopTimer();
    }
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopTimer();
    for (const entry of this.tracked.values()) {
      entry.track.removeEventListener?.('ended', entry.onEnded);
      this.applyTarget(entry, null);
    }
    this.tracked.clear();
  }

  /** Exposed for deterministic unit tests. */
  async pollOnce(): Promise<void> {
    if (this.disposed || this.polling || this.tracked.size === 0) return;
    this.polling = true;
    try {
      this.pruneEnded();
      if (this.tracked.size === 0) return;
      const rttMs = await this.readCurrentRttMs();
      const entries = Array.from(this.tracked.values());
      await Promise.all(
        entries.map((entry) => this.updateReceiver(entry, rttMs)),
      );
    } finally {
      this.polling = false;
    }
  }

  private ensureTimer(): void {
    if (this.timer !== undefined || this.disposed) return;
    this.timer = setInterval(() => {
      void this.pollOnce();
    }, this.pollIntervalMs);
  }

  private stopTimer(): void {
    if (this.timer !== undefined) {
      clearInterval(this.timer);
      this.timer = undefined;
    }
  }

  private pruneEnded(): void {
    for (const [receiver, entry] of this.tracked.entries()) {
      if (entry.track.readyState === 'ended') {
        this.untrackReceiver(receiver);
      }
    }
  }

  private async readCurrentRttMs(): Promise<number> {
    if (typeof this.pc.getStats !== 'function') {
      return this.fallbackRttMs;
    }
    try {
      const stats = await this.pc.getStats();
      let rttMs: number | undefined;
      stats.forEach((report: Record<string, any>) => {
        if (
          report.type === 'candidate-pair' &&
          (report.state === 'succeeded' || report.nominated) &&
          typeof report.currentRoundTripTime === 'number' &&
          report.currentRoundTripTime > 0
        ) {
          rttMs = report.currentRoundTripTime * 1000;
        }
      });
      return rttMs ?? this.fallbackRttMs;
    } catch {
      return this.fallbackRttMs;
    }
  }

  private async updateReceiver(
    entry: TrackedReceiverState,
    rttMs: number,
  ): Promise<void> {
    if (this.disposed || entry.track.readyState === 'ended') return;
    if (typeof entry.receiver.getStats !== 'function') return;

    let snapshot: ReceiverSnapshot | undefined;
    try {
      const stats = await entry.receiver.getStats();
      stats.forEach((report: Record<string, any>) => {
        if (
          report.type === 'inbound-rtp' &&
          (report.kind === 'audio' || report.mediaType === 'audio')
        ) {
          snapshot = {
            packetsReceived: Number(report.packetsReceived ?? 0),
            packetsLost: Math.max(0, Number(report.packetsLost ?? 0)),
            totalSamplesReceived: Number(report.totalSamplesReceived ?? 0),
            concealedSamples: Number(report.concealedSamples ?? 0),
          };
        }
      });
    } catch {
      return;
    }

    if (
      this.disposed ||
      this.tracked.get(entry.receiver) !== entry ||
      (entry.track.readyState as MediaStreamTrackState) === 'ended'
    ) {
      return;
    }

    if (!snapshot) return;
    const prev = entry.prev;
    entry.prev = snapshot;
    if (!prev) return;

    const dRecv = Math.max(0, snapshot.packetsReceived - prev.packetsReceived);
    const dLost = Math.max(0, snapshot.packetsLost - prev.packetsLost);
    const dTotalPkts = dRecv + dLost;
    const lossPct = dTotalPkts > 0 ? (100 * dLost) / dTotalPkts : 0;

    const dSamples = Math.max(
      0,
      snapshot.totalSamplesReceived - prev.totalSamplesReceived,
    );

    if (dTotalPkts === 0 && dSamples === 0) {
      // Idle/muted track: do not inflate buffer; allow decay if already boosted.
      this.stepDown(entry);
      return;
    }

    // Only boost jitterBufferTarget when there is actual RTP packet loss (so
    // audio NACK retransmissions have headroom before playout), and never add
    // artificial playout delay during pure queue-bloat congestion (0% loss or
    // RTT > 250 ms), where extra buffering only compounds mouth-to-ear delay.
    const lossy =
      lossPct >= this.lossThresholdPct && rttMs <= CONGESTION_RTT_GUARD_MS;

    if (lossy) {
      entry.cleanTicks = 0;
      const severe = lossPct >= SEVERE_LOSS_PCT;
      // Give NACK + NetEQ 1.2*RTT + burst margin, strictly capped at maxCapMs
      // (155 ms default) so one-way delay stays near the ITU-T G.107 knee and
      // receiver buffer memory stays strictly bounded (~8 Opus frames).
      const desired = Math.min(
        this.maxCapMs,
        Math.max(this.minBoostMs, Math.round(rttMs * 1.2 + (severe ? 95 : 70))),
      );
      const nextTarget =
        entry.currentTargetMs === null
          ? desired
          : Math.min(this.maxCapMs, Math.max(entry.currentTargetMs, desired));
      this.applyTarget(entry, nextTarget);
    } else {
      this.stepDown(entry);
    }
  }

  private stepDown(entry: TrackedReceiverState): void {
    if (entry.currentTargetMs === null) return;
    entry.cleanTicks++;
    if (entry.cleanTicks < this.cleanTicksBeforeDecay) return;
    const reduced = entry.currentTargetMs - this.decayStepMs;
    if (reduced < this.minBoostMs) {
      this.applyTarget(entry, null);
    } else {
      this.applyTarget(entry, reduced);
    }
  }

  private applyTarget(
    entry: TrackedReceiverState,
    targetMs: number | null,
  ): void {
    if (entry.currentTargetMs === targetMs) return;
    entry.currentTargetMs = targetMs;
    const rx = entry.receiver as unknown as Record<string, any>;
    try {
      if ('jitterBufferTarget' in rx) {
        rx.jitterBufferTarget = targetMs;
        return;
      }
      if ('playoutDelayHint' in rx) {
        rx.playoutDelayHint = targetMs === null ? null : targetMs / 1000;
      }
    } catch {
      // Ignore browser-specific validation errors on unsupported receivers.
    }
  }
}
