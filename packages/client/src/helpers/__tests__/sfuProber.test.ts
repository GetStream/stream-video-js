import { describe, expect, it } from 'vitest';
import type { FastJoinCandidate, SFUCandidateProbeFeedback } from '../fastJoin';
import {
  buildSfuPingUrl,
  computeProbeScore,
  evaluateMigrationDecision,
  probeFastJoinCandidates,
  selectBestProbedCandidate,
  summarizeCandidateProbe,
} from '../sfuProber';

const makeCandidate = (
  edgeName: string,
  url: string,
  selectionReason?: string,
): FastJoinCandidate => ({
  server: { edge_name: edgeName, url, ws_endpoint: `${url}/ws` },
  token: `tok-${edgeName}`,
  ice_servers: [],
  setup_grant: `grant-${edgeName}`,
  selection_reason: selectionReason,
});

describe('buildSfuPingUrl', () => {
  it('converts ws/wss signaling URLs to http/https /ping URLs', () => {
    expect(buildSfuPingUrl('wss://edge1.stream.io/ws')).toBe(
      'https://edge1.stream.io/ping',
    );
    expect(buildSfuPingUrl('https://edge2.stream.io:8443/twirp')).toBe(
      'https://edge2.stream.io:8443/ping',
    );
    expect(buildSfuPingUrl('ws://127.0.0.1:8080/ws?foo=bar')).toBe(
      'http://127.0.0.1:8080/ping',
    );
  });
});

describe('probeFastJoinCandidates', () => {
  it('discards the warmup ping, measures steady-state RTT/jitter/loss across all 5 candidates, and accepts 204 and legacy 404', async () => {
    const candidates = [
      makeCandidate('sfu-0', 'https://sfu-0.test', 'geoip_nearest'),
      makeCandidate('sfu-1', 'https://sfu-1.test', 'diverse_provider'),
      makeCandidate('sfu-2', 'https://sfu-2.test', 'diverse_provider'),
      makeCandidate('sfu-3', 'https://sfu-3.test', 'diverse_datacenter'),
      makeCandidate('sfu-4', 'https://sfu-4.test', 'exploration'),
    ];

    // Simulated latencies per host: first entry is the TCP+TLS warmup (huge!),
    // followed by 5 steady-state RTT samples.
    const scripts: Record<
      string,
      Array<{ ms: number; status?: number; fail?: boolean }>
    > = {
      'sfu-0.test': [
        { ms: 400, status: 204 }, // warmup (discarded)
        { ms: 110, status: 204 },
        { ms: 120, status: 204 },
        { ms: 115, status: 204 },
        { ms: 125, status: 204 },
        { ms: 120, status: 204 },
      ],
      'sfu-1.test': [
        { ms: 350, status: 204 }, // warmup (discarded)
        { ms: 20, status: 204 },
        { ms: 22, status: 204 },
        { ms: 21, status: 204 },
        { ms: 23, status: 204 },
        { ms: 22, status: 204 },
      ],
      'sfu-2.test': [
        { ms: 300, status: 404 }, // legacy SFU without /ping (still valid CORS RTT!)
        { ms: 60, status: 404 },
        { ms: 62, status: 404 },
        { ms: 61, status: 404 },
        { ms: 63, status: 404 },
        { ms: 62, status: 404 },
      ],
      'sfu-3.test': [
        { ms: 200, status: 204 },
        { ms: 50, status: 204 },
        { ms: 0, status: 503 }, // 5xx counts as probe loss
        { ms: 55, status: 204 },
        { ms: 0, fail: true }, // network error counts as probe loss
        { ms: 52, status: 204 },
      ],
      'sfu-4.test': [
        { ms: 0, fail: true },
        { ms: 0, fail: true },
        { ms: 0, fail: true },
        { ms: 0, fail: true },
        { ms: 0, fail: true },
        { ms: 0, fail: true },
      ],
    };
    const callIdx: Record<string, number> = {};
    let clock = 1000;

    const fetchImpl = async (input: string) => {
      const host = new URL(input).hostname;
      const idx = callIdx[host] ?? 0;
      callIdx[host] = idx + 1;
      const step = scripts[host][idx] ?? { ms: 50, status: 204 };
      clock += step.ms;
      if (step.fail) {
        throw new Error('network error');
      }
      return { status: step.status ?? 204 };
    };

    const probes = await probeFastJoinCandidates(candidates, 'sfu-0', {
      samples: 5,
      roundIntervalMs: 0,
      fetchImpl,
      now: () => clock,
      sleepFn: async () => undefined,
    });

    expect(probes).toHaveLength(5);

    // Every host received 1 warmup + 5 measurement probes = 6 fetches.
    for (const host of Object.keys(scripts)) {
      expect(callIdx[host]).toBe(6);
    }

    // sfu-0: connected, warmup (400ms) discarded, median 120ms.
    expect(probes[0]).toMatchObject({
      sfu_id: 'sfu-0',
      candidate_rank: 0,
      selection_reason: 'geoip_nearest',
      connected: true,
      rtt_min_ms: 110,
      rtt_median_ms: 120,
      loss_rate: 0,
      samples_sent: 5,
      samples_succeeded: 5,
    });

    // sfu-1: much faster (median 22ms), warmup (350ms) discarded.
    expect(probes[1]).toMatchObject({
      sfu_id: 'sfu-1',
      candidate_rank: 1,
      connected: false,
      rtt_min_ms: 20,
      rtt_median_ms: 22,
      loss_rate: 0,
      samples_sent: 5,
      samples_succeeded: 5,
    });

    // sfu-2: legacy 404 SFU still yields valid RTT samples.
    expect(probes[2].samples_succeeded).toBe(5);
    expect(probes[2].rtt_median_ms).toBe(62);

    // sfu-3: 2 failures out of 5 -> 40% loss rate.
    expect(probes[3].samples_succeeded).toBe(3);
    expect(probes[3].loss_rate).toBe(0.4);

    // sfu-4: 100% loss, no score.
    expect(probes[4].samples_succeeded).toBe(0);
    expect(probes[4].loss_rate).toBe(1);
    expect(probes[4].score).toBeUndefined();

    const best = selectBestProbedCandidate(probes);
    expect(best?.sfu_id).toBe('sfu-1');

    const decision = evaluateMigrationDecision(probes, 'sfu-0');
    expect(decision).toEqual({
      shouldMigrate: true,
      bestSfuId: 'sfu-1',
      targetSfuId: 'sfu-1',
      reason: 'rtt_improvement',
    });
  });

  it('stops cleanly when aborted mid-probe (e.g. call.leave())', async () => {
    const candidates = [
      makeCandidate('sfu-0', 'https://sfu-0.test'),
      makeCandidate('sfu-1', 'https://sfu-1.test'),
    ];
    const controller = new AbortController();
    let calls = 0;

    const probes = await probeFastJoinCandidates(
      candidates,
      'sfu-0',
      {
        samples: 5,
        roundIntervalMs: 0,
        fetchImpl: async () => {
          calls++;
          if (calls >= 3) controller.abort();
          return { status: 204 };
        },
        now: () => calls * 10,
        sleepFn: async () => undefined,
      },
      controller.signal,
    );

    expect(calls).toBeLessThan(12);
    expect(probes).toHaveLength(2);
  });
});

describe('evaluateMigrationDecision', () => {
  const probe = (
    sfuId: string,
    rttMedianMs: number,
    jitterMs = 2,
    lossRate = 0,
    samplesSucceeded = 5,
  ): SFUCandidateProbeFeedback => ({
    sfu_id: sfuId,
    candidate_rank: 0,
    connected: false,
    rtt_min_ms: Math.max(1, rttMedianMs - 2),
    rtt_median_ms: rttMedianMs,
    rtt_p95_ms: rttMedianMs + jitterMs,
    rtt_mean_ms: rttMedianMs,
    jitter_ms: jitterMs,
    loss_rate: lossRate,
    samples_sent: 5,
    samples_succeeded: samplesSucceeded,
    score: computeProbeScore({
      rttMedianMs,
      rttP95Ms: rttMedianMs + jitterMs,
      jitterMs,
      lossRate,
    }),
  });

  it('does NOT migrate when current SFU is already the best', () => {
    const probes = [probe('sfu-0', 20), probe('sfu-1', 45)];
    expect(evaluateMigrationDecision(probes, 'sfu-0')).toEqual({
      shouldMigrate: false,
      bestSfuId: 'sfu-0',
      reason: 'current_is_best',
    });
  });

  it('does NOT migrate on a marginal RTT gain below threshold', () => {
    // 60ms -> 48ms is only 12ms / 20% faster: must stay on sfu-0!
    const probes = [probe('sfu-0', 60, 3), probe('sfu-1', 48, 2)];
    expect(evaluateMigrationDecision(probes, 'sfu-0')).toEqual({
      shouldMigrate: false,
      bestSfuId: 'sfu-1',
      reason: 'below_threshold',
    });
  });

  it('migrates when another SFU has substantially lower latency (>=30ms and >=30%)', () => {
    // 110ms -> 35ms: 75ms & 68% faster.
    const probes = [probe('sfu-0', 110, 5), probe('sfu-1', 35, 3)];
    expect(evaluateMigrationDecision(probes, 'sfu-0')).toEqual({
      shouldMigrate: true,
      bestSfuId: 'sfu-1',
      targetSfuId: 'sfu-1',
      reason: 'rtt_improvement',
    });
  });

  it('migrates when current SFU suffers severe loss/jitter and another SFU is clean', () => {
    const probes = [
      probe('sfu-0', 40, 10, 0.4, 3), // 40% loss!
      probe('sfu-1', 42, 4, 0, 5), // rock-solid 0% loss
    ];
    expect(evaluateMigrationDecision(probes, 'sfu-0')).toEqual({
      shouldMigrate: true,
      bestSfuId: 'sfu-1',
      targetSfuId: 'sfu-1',
      reason: 'stability_improvement',
    });
  });

  it('does NOT migrate to a candidate with high loss or too few samples', () => {
    const probes = [
      probe('sfu-0', 120, 5, 0, 5),
      probe('sfu-1', 20, 2, 0.4, 3), // loss > maxWinnerLossRate (0.1)
    ];
    expect(evaluateMigrationDecision(probes, 'sfu-0').shouldMigrate).toBe(
      false,
    );
  });

  it('still identifies bestSfuId for feedback when client failed to connect', () => {
    const probes = [probe('sfu-0', 90), probe('sfu-1', 25)];
    expect(evaluateMigrationDecision(probes, undefined)).toEqual({
      shouldMigrate: false,
      bestSfuId: 'sfu-1',
      reason: 'connection_failed',
    });
  });

  it('does NOT migrate away from a healthy call_affinity or pinned SFU for lower RTT alone', () => {
    for (const selectionReason of ['call_affinity', 'pinned']) {
      const probes = [
        { ...probe('sfu-0', 95, 4, 0, 5), selection_reason: selectionReason },
        { ...probe('sfu-1', 12, 2, 0, 5), selection_reason: 'geoip_nearest' },
      ];
      expect(evaluateMigrationDecision(probes, 'sfu-0')).toEqual({
        shouldMigrate: false,
        bestSfuId: 'sfu-1',
        reason: 'call_affinity',
      });
    }
  });

  it('still migrates away from a call_affinity SFU when severely unstable', () => {
    const probes = [
      { ...probe('sfu-0', 95, 10, 0.4, 3), selection_reason: 'call_affinity' },
      { ...probe('sfu-1', 15, 2, 0, 5), selection_reason: 'geoip_nearest' },
    ];
    expect(evaluateMigrationDecision(probes, 'sfu-0')).toEqual({
      shouldMigrate: true,
      bestSfuId: 'sfu-1',
      targetSfuId: 'sfu-1',
      reason: 'stability_improvement',
    });
  });

  it('summarizeCandidateProbe computes jitter and loss accurately', () => {
    const summary = summarizeCandidateProbe({
      candidate: makeCandidate('sfu-x', 'https://sfu-x.test', 'exploration'),
      rank: 4,
      connectedSfuId: 'sfu-0',
      samplesSent: 5,
      rtts: [20, 30, 20, 40],
    });
    // Consecutive deltas: |30-20|=10, |20-30|=10, |40-20|=20 -> mean = 13.33
    expect(summary.jitter_ms).toBe(13.33);
    expect(summary.loss_rate).toBe(0.2);
    expect(summary.rtt_min_ms).toBe(20);
    expect(summary.rtt_median_ms).toBe(25);
    expect(summary.connected).toBe(false);
    expect(summary.selection_reason).toBe('exploration');
  });
});
