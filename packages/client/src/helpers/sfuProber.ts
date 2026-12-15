import type { FastJoinCandidate, SFUCandidateProbeFeedback } from './fastJoin';
import { sleep } from '../coordinator/connection/utils';

export type MigrationDecisionReason =
  | 'rtt_improvement'
  | 'stability_improvement'
  | 'call_affinity'
  | 'below_threshold'
  | 'current_is_best'
  | 'insufficient_samples'
  | 'not_connected'
  | 'connection_failed';

export type MigrationDecision = {
  shouldMigrate: boolean;
  bestSfuId?: string;
  targetSfuId?: string;
  reason: MigrationDecisionReason;
};

export type SfuProbeThresholds = {
  /** Minimum absolute median RTT improvement in ms required to migrate. */
  minRttImprovementMs: number;
  /** Minimum relative median RTT improvement ratio (0..1) required to migrate. */
  minRelativeRttImprovement: number;
  /** Winner composite score must be <= current score * maxScoreRatio. */
  maxScoreRatio: number;
  /** Minimum successful probe samples required on winner before migrating. */
  minWinnerSamples: number;
  /** Maximum acceptable loss rate on winner before migrating. */
  maxWinnerLossRate: number;
  /** Maximum acceptable jitter (ms) on winner before migrating (unless much better than current). */
  maxWinnerJitterMs: number;
  /** Current SFU loss rate considered severely unstable. */
  severeCurrentLossRate: number;
  /** Current SFU jitter (ms) considered severely unstable. */
  severeCurrentJitterMs: number;
};

export const DEFAULT_SFU_PROBE_THRESHOLDS: SfuProbeThresholds = {
  minRttImprovementMs: 30,
  minRelativeRttImprovement: 0.3,
  maxScoreRatio: 0.75,
  minWinnerSamples: 3,
  maxWinnerLossRate: 0.1,
  maxWinnerJitterMs: 60,
  severeCurrentLossRate: 0.25,
  severeCurrentJitterMs: 80,
};

export type ProbeFetch = (
  input: string,
  init?: RequestInit,
) => Promise<{ status: number }>;

export type SfuProberOptions = {
  /** Number of steady-state measurement rounds per candidate (excludes 1 warmup round). */
  samples?: number;
  /** Delay between measurement rounds in ms. */
  roundIntervalMs?: number;
  /** Per-probe timeout in ms. */
  timeoutMs?: number;
  /** Optional custom fetch implementation (for tests). */
  fetchImpl?: ProbeFetch;
  /** Optional custom high-resolution clock in ms (for tests). */
  now?: () => number;
  /** Optional custom sleep function (for tests). */
  sleepFn?: (ms: number) => Promise<void>;
  /** Custom migration thresholds. */
  thresholds?: Partial<SfuProbeThresholds>;
};

const DEFAULT_SAMPLES = 5;
const DEFAULT_ROUND_INTERVAL_MS = 200;
const DEFAULT_TIMEOUT_MS = 1500;

/**
 * Derives the lightweight `/ping` HTTP probe URL from an SFU signaling URL.
 * Converts `wss:` -> `https:` and `ws:` -> `http:`, stripping any `/ws` path.
 */
export const buildSfuPingUrl = (sfuUrl: string): string => {
  const normalized = sfuUrl
    .trim()
    .replace(/^wss:\/\//i, 'https://')
    .replace(/^ws:\/\//i, 'http://');
  const parsed = new URL(normalized);
  parsed.pathname = '/ping';
  parsed.search = '';
  parsed.hash = '';
  return parsed.toString();
};

const computePercentile = (sorted: number[], p: number): number => {
  if (sorted.length === 0) return 0;
  if (sorted.length === 1) return sorted[0];
  const idx = (sorted.length - 1) * p;
  const lo = Math.floor(idx);
  const hi = Math.ceil(idx);
  if (lo === hi) return sorted[lo];
  return sorted[lo] + (sorted[hi] - sorted[lo]) * (idx - lo);
};

const round2 = (n: number): number => Math.round(n * 100) / 100;

/**
 * Computes composite SFU quality score (lower is better), combining median RTT,
 * consecutive jitter, tail latency spread (p95 - median) and probe loss.
 */
export const computeProbeScore = (metrics: {
  rttMedianMs: number;
  rttP95Ms: number;
  jitterMs: number;
  lossRate: number;
}): number => {
  const tailSpread = Math.max(0, metrics.rttP95Ms - metrics.rttMedianMs);
  return round2(
    metrics.rttMedianMs +
      1.5 * metrics.jitterMs +
      0.5 * tailSpread +
      metrics.lossRate * 1000,
  );
};

/**
 * Summarizes raw RTT samples into probe feedback metrics for one candidate.
 */
export const summarizeCandidateProbe = (params: {
  candidate: FastJoinCandidate;
  rank: number;
  connectedSfuId?: string;
  samplesSent: number;
  rtts: number[];
  lastError?: string;
}): SFUCandidateProbeFeedback => {
  const { candidate, rank, connectedSfuId, samplesSent, rtts, lastError } =
    params;
  const sfuId = candidate.server.edge_name;
  const samplesSucceeded = rtts.length;
  const lossRate =
    samplesSent > 0
      ? round2((samplesSent - samplesSucceeded) / samplesSent)
      : 1;

  const base: SFUCandidateProbeFeedback = {
    sfu_id: sfuId,
    candidate_rank: rank,
    selection_reason: candidate.selection_reason,
    connected: !!connectedSfuId && connectedSfuId === sfuId,
    loss_rate: lossRate,
    samples_sent: samplesSent,
    samples_succeeded: samplesSucceeded,
    ...(lastError ? { error: lastError.slice(0, 255) } : {}),
  };

  if (samplesSucceeded === 0) {
    return base;
  }

  const sorted = [...rtts].sort((a, b) => a - b);
  const rttMin = round2(sorted[0]);
  const rttMedian = round2(computePercentile(sorted, 0.5));
  const rttP95 = round2(computePercentile(sorted, 0.95));
  const rttMean = round2(
    rtts.reduce((sum, v) => sum + v, 0) / samplesSucceeded,
  );

  let jitter = 0;
  if (rtts.length >= 2) {
    let diffSum = 0;
    for (let i = 1; i < rtts.length; i++) {
      diffSum += Math.abs(rtts[i] - rtts[i - 1]);
    }
    jitter = round2(diffSum / (rtts.length - 1));
  }

  const score = computeProbeScore({
    rttMedianMs: rttMedian,
    rttP95Ms: rttP95,
    jitterMs: jitter,
    lossRate,
  });

  return {
    ...base,
    rtt_min_ms: rttMin,
    rtt_median_ms: rttMedian,
    rtt_p95_ms: rttP95,
    rtt_mean_ms: rttMean,
    jitter_ms: jitter,
    score,
  };
};

const runSinglePing = async (
  url: string,
  timeoutMs: number,
  fetchImpl: ProbeFetch,
  now: () => number,
  outerSignal?: AbortSignal,
): Promise<{ rttMs?: number; error?: string }> => {
  if (outerSignal?.aborted) {
    return { error: 'aborted' };
  }
  const probeController = new AbortController();
  const onOuterAbort = () => probeController.abort();
  outerSignal?.addEventListener('abort', onOuterAbort, { once: true });
  const timer = setTimeout(() => probeController.abort(), timeoutMs);

  const start = now();
  try {
    const bustUrl = `${url}?t=${Math.floor(start)}-${Math.floor(Math.random() * 1e6)}`;
    const res = await fetchImpl(bustUrl, {
      method: 'GET',
      mode: 'cors',
      cache: 'no-store',
      credentials: 'omit',
      signal: probeController.signal,
    });
    const elapsed = Math.max(0, now() - start);
    // Any non-5xx HTTP response (204 from /ping, or 404 on older SFUs without /ping)
    // proves full CORS round-trip reachability to the SFU signaling server.
    if (res.status >= 500) {
      return { error: `http_${res.status}` };
    }
    return { rttMs: elapsed };
  } catch (err) {
    if (outerSignal?.aborted) {
      return { error: 'aborted' };
    }
    const msg =
      err instanceof Error ? err.message || err.name : String(err ?? 'error');
    return { error: msg };
  } finally {
    clearTimeout(timer);
    outerSignal?.removeEventListener('abort', onOuterAbort);
  }
};

/**
 * Probes all fast_join candidates in the background using 1 warm-up round
 * (establishing TCP/TLS so unvisited SFUs are not penalized against the
 * already-connected SFU) followed by `samples` interleaved steady-state rounds.
 *
 * Interleaving rounds ensures all candidates observe the same network window
 * without self-congesting the user's uplink during an active call.
 */
export const probeFastJoinCandidates = async (
  candidates: FastJoinCandidate[],
  connectedSfuId: string | undefined,
  options: SfuProberOptions = {},
  signal?: AbortSignal,
): Promise<SFUCandidateProbeFeedback[]> => {
  if (!candidates.length) return [];

  const fetchImpl: ProbeFetch | undefined =
    options.fetchImpl ??
    (typeof globalThis.fetch === 'function'
      ? (input, init) => globalThis.fetch(input, init)
      : undefined);

  if (!fetchImpl) {
    return candidates.map((candidate, rank) =>
      summarizeCandidateProbe({
        candidate,
        rank,
        connectedSfuId,
        samplesSent: 0,
        rtts: [],
        lastError: 'fetch_unavailable',
      }),
    );
  }

  const samples = options.samples ?? DEFAULT_SAMPLES;
  const roundIntervalMs = options.roundIntervalMs ?? DEFAULT_ROUND_INTERVAL_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_TIMEOUT_MS;
  const now =
    options.now ??
    (() =>
      typeof performance !== 'undefined' &&
      typeof performance.now === 'function'
        ? performance.now()
        : Date.now());
  const sleepFn = options.sleepFn ?? sleep;

  const states = candidates.map((candidate, rank) => {
    let pingUrl: string | undefined;
    let initError: string | undefined;
    try {
      pingUrl = buildSfuPingUrl(candidate.server.url);
    } catch (err) {
      initError = err instanceof Error ? err.message : 'invalid_url';
    }
    return {
      candidate,
      rank,
      pingUrl,
      samplesSent: 0,
      rtts: [] as number[],
      lastError: initError,
    };
  });

  // Warm-up round (in parallel across distinct hosts) to open TCP+TLS connections.
  if (!signal?.aborted) {
    await Promise.all(
      states.map(async (st) => {
        if (!st.pingUrl || signal?.aborted) return;
        await runSinglePing(st.pingUrl, timeoutMs, fetchImpl, now, signal);
      }),
    );
  }

  // Interleaved steady-state measurement rounds (sequential within each round
  // to avoid uplink self-contention while keeping all candidates in the same time window).
  for (let round = 0; round < samples; round++) {
    if (signal?.aborted) break;
    if (round > 0 && roundIntervalMs > 0) {
      await sleepFn(roundIntervalMs);
      if (signal?.aborted) break;
    }
    for (const st of states) {
      if (signal?.aborted) break;
      if (!st.pingUrl) continue;
      st.samplesSent++;
      const res = await runSinglePing(
        st.pingUrl,
        timeoutMs,
        fetchImpl,
        now,
        signal,
      );
      if (res.rttMs !== undefined) {
        st.rtts.push(res.rttMs);
      } else if (res.error) {
        st.lastError = res.error;
      }
    }
  }

  return states.map((st) =>
    summarizeCandidateProbe({
      candidate: st.candidate,
      rank: st.rank,
      connectedSfuId,
      samplesSent: st.samplesSent,
      rtts: st.rtts,
      lastError: st.lastError,
    }),
  );
};

/**
 * Selects the best SFU candidate from probe results based on lowest composite
 * quality score (requiring at least 2 successful samples and < 50% loss).
 */
export const selectBestProbedCandidate = (
  probes: SFUCandidateProbeFeedback[],
): SFUCandidateProbeFeedback | undefined => {
  let best: SFUCandidateProbeFeedback | undefined;
  for (const probe of probes) {
    if (
      probe.score === undefined ||
      probe.samples_succeeded < 2 ||
      probe.loss_rate >= 0.5
    ) {
      continue;
    }
    if (!best || probe.score < (best.score ?? Infinity)) {
      best = probe;
    }
  }
  return best;
};

/**
 * Decides whether the SDK should migrate from `connectedSfuId` to a better
 * probed candidate. Migration is gated on a substantial latency or network
 * stability improvement to avoid disruptive flapping on marginal differences.
 */
export const evaluateMigrationDecision = (
  probes: SFUCandidateProbeFeedback[],
  connectedSfuId: string | undefined,
  customThresholds?: Partial<SfuProbeThresholds>,
): MigrationDecision => {
  const thresholds: SfuProbeThresholds = {
    ...DEFAULT_SFU_PROBE_THRESHOLDS,
    ...customThresholds,
  };

  const best = selectBestProbedCandidate(probes);
  if (!connectedSfuId) {
    return {
      shouldMigrate: false,
      bestSfuId: best?.sfu_id,
      reason: 'connection_failed',
    };
  }

  if (!best) {
    return {
      shouldMigrate: false,
      reason: 'insufficient_samples',
    };
  }

  if (best.sfu_id === connectedSfuId) {
    return {
      shouldMigrate: false,
      bestSfuId: best.sfu_id,
      reason: 'current_is_best',
    };
  }

  // Winner must itself be reliable enough to justify migrating an active call.
  if (
    best.samples_succeeded < thresholds.minWinnerSamples ||
    best.loss_rate > thresholds.maxWinnerLossRate ||
    best.rtt_median_ms === undefined ||
    best.score === undefined
  ) {
    return {
      shouldMigrate: false,
      bestSfuId: best.sfu_id,
      reason: 'insufficient_samples',
    };
  }

  const current = probes.find((p) => p.sfu_id === connectedSfuId);
  if (!current) {
    return {
      shouldMigrate: false,
      bestSfuId: best.sfu_id,
      reason: 'insufficient_samples',
    };
  }

  const bestJitter = best.jitter_ms ?? 0;
  const currentJitter = current.jitter_ms ?? 0;

  // Severe stability failure on current SFU (high loss or extreme jitter) while
  // the winning candidate is clean and at least comparable in RTT.
  const currentSeverelyUnstable =
    current.samples_succeeded === 0 ||
    current.loss_rate >= thresholds.severeCurrentLossRate ||
    currentJitter >= thresholds.severeCurrentJitterMs;

  if (
    currentSeverelyUnstable &&
    best.loss_rate === 0 &&
    bestJitter <= 25 &&
    (current.rtt_median_ms === undefined ||
      best.rtt_median_ms <= current.rtt_median_ms + 10)
  ) {
    return {
      shouldMigrate: true,
      bestSfuId: best.sfu_id,
      targetSfuId: best.sfu_id,
      reason: 'stability_improvement',
    };
  }

  // Keep participants pinned to the same call SFU (or explicitly pinned SFU)
  // while that connection is healthy; only severe instability overrides pinning.
  if (
    current.selection_reason === 'call_affinity' ||
    current.selection_reason === 'pinned'
  ) {
    return {
      shouldMigrate: false,
      bestSfuId: best.sfu_id,
      reason: 'call_affinity',
    };
  }

  if (current.rtt_median_ms === undefined || current.score === undefined) {
    return {
      shouldMigrate: false,
      bestSfuId: best.sfu_id,
      reason: 'insufficient_samples',
    };
  }

  // Require winner jitter to be healthy (or dramatically lower than current).
  if (
    bestJitter > thresholds.maxWinnerJitterMs &&
    bestJitter > currentJitter * 0.5
  ) {
    return {
      shouldMigrate: false,
      bestSfuId: best.sfu_id,
      reason: 'below_threshold',
    };
  }

  const rttImprovementMs = current.rtt_median_ms - best.rtt_median_ms;
  const relativeRttImprovement =
    current.rtt_median_ms > 0 ? rttImprovementMs / current.rtt_median_ms : 0;

  if (
    rttImprovementMs >= thresholds.minRttImprovementMs &&
    relativeRttImprovement >= thresholds.minRelativeRttImprovement &&
    best.score <= current.score * thresholds.maxScoreRatio
  ) {
    return {
      shouldMigrate: true,
      bestSfuId: best.sfu_id,
      targetSfuId: best.sfu_id,
      reason: 'rtt_improvement',
    };
  }

  return {
    shouldMigrate: false,
    bestSfuId: best.sfu_id,
    reason: 'below_threshold',
  };
};

/**
 * Best-effort browser network type hint for coordinator ML training features.
 */
export const detectNetworkType = (): string | undefined => {
  const nav =
    typeof navigator !== 'undefined'
      ? (navigator as Navigator & {
          connection?: { type?: string; effectiveType?: string };
        })
      : undefined;
  return nav?.connection?.type || nav?.connection?.effectiveType || undefined;
};
