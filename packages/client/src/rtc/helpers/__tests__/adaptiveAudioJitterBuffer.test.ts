import { describe, expect, it, vi } from 'vitest';
import { AdaptiveAudioJitterBufferController } from '../adaptiveAudioJitterBuffer';

function makeStatsMap(entries: Record<string, any>[]) {
  const m = new Map<string, any>();
  entries.forEach((e, i) => m.set(`id-${i}`, e));
  return m;
}

function makeFakeReceiver(initialStats: Record<string, any>) {
  let stats = initialStats;
  const rx: any = {
    jitterBufferTarget: null as number | null,
    getStats: vi.fn(async () => makeStatsMap([stats])),
    setStats(next: Record<string, any>) {
      stats = next;
    },
  };
  return rx;
}

function makeFakeTrack(kind: 'audio' | 'video' = 'audio') {
  const listeners = new Map<string, Set<() => void>>();
  const track: any = {
    kind,
    readyState: 'live',
    addEventListener: vi.fn((ev: string, fn: () => void) => {
      if (!listeners.has(ev)) listeners.set(ev, new Set());
      listeners.get(ev)!.add(fn);
    }),
    removeEventListener: vi.fn((ev: string, fn: () => void) => {
      listeners.get(ev)?.delete(fn);
    }),
    end() {
      this.readyState = 'ended';
      listeners.get('ended')?.forEach((fn) => fn());
    },
  };
  return track;
}

function makeFakePC(rttSec = 0.06) {
  return {
    getStats: vi.fn(async () =>
      makeStatsMap([
        {
          type: 'candidate-pair',
          state: 'succeeded',
          nominated: true,
          currentRoundTripTime: rttSec,
        },
      ]),
    ),
  } as unknown as RTCPeerConnection;
}

describe('AdaptiveAudioJitterBufferController', () => {
  it('leaves jitterBufferTarget untouched on clean networks', async () => {
    const pc = makeFakePC(0.02);
    const rx = makeFakeReceiver({
      type: 'inbound-rtp',
      kind: 'audio',
      packetsReceived: 50,
      packetsLost: 0,
      totalSamplesReceived: 48000,
      concealedSamples: 0,
    });
    const track = makeFakeTrack('audio');
    const ctrl = new AdaptiveAudioJitterBufferController(pc, {
      pollIntervalMs: 60_000,
    });
    ctrl.trackReceiver(rx, track);

    await ctrl.pollOnce();
    rx.setStats({
      type: 'inbound-rtp',
      kind: 'audio',
      packetsReceived: 100,
      packetsLost: 0,
      totalSamplesReceived: 96000,
      concealedSamples: 0,
    });
    await ctrl.pollOnce();
    expect(rx.jitterBufferTarget).toBeNull();
    ctrl.dispose();
  });

  it('ramps up on bursty loss, enforces maxCapMs, and decays back to null on recovery', async () => {
    const pc = makeFakePC(0.06); // 60 ms RTT
    const rx = makeFakeReceiver({
      type: 'inbound-rtp',
      kind: 'audio',
      packetsReceived: 50,
      packetsLost: 0,
      totalSamplesReceived: 48000,
      concealedSamples: 0,
    });
    const track = makeFakeTrack('audio');
    const ctrl = new AdaptiveAudioJitterBufferController(pc, {
      pollIntervalMs: 60_000,
      minBoostMs: 90,
      maxCapMs: 155,
      decayStepMs: 50,
      cleanTicksBeforeDecay: 2,
    });
    ctrl.trackReceiver(rx, track);

    // Baseline snapshot
    await ctrl.pollOnce();
    expect(rx.jitterBufferTarget).toBeNull();

    // 8% bursty loss -> severe -> 60*1.2 + 95 = 167 -> capped at 155 ms
    rx.setStats({
      type: 'inbound-rtp',
      kind: 'audio',
      packetsReceived: 96,
      packetsLost: 4,
      totalSamplesReceived: 96000,
      concealedSamples: 3840,
    });
    await ctrl.pollOnce();
    expect(rx.jitterBufferTarget).toBe(155);

    // Pure congestion (0% packet loss, high concealment) must NOT inflate jitterBufferTarget.
    const congRx = makeFakeReceiver({
      type: 'inbound-rtp',
      kind: 'audio',
      packetsReceived: 50,
      packetsLost: 0,
      totalSamplesReceived: 48000,
      concealedSamples: 0,
    });
    const congCtrl = new AdaptiveAudioJitterBufferController(makeFakePC(0.08), {
      pollIntervalMs: 60_000,
    });
    congCtrl.trackReceiver(congRx, makeFakeTrack('audio'));
    await congCtrl.pollOnce();
    congRx.setStats({
      type: 'inbound-rtp',
      kind: 'audio',
      packetsReceived: 100,
      packetsLost: 0,
      totalSamplesReceived: 96000,
      concealedSamples: 4800,
    });
    await congCtrl.pollOnce();
    expect(congRx.jitterBufferTarget).toBeNull();
    congCtrl.dispose();

    // High RTT congestion (> 250 ms) must NOT inflate jitterBufferTarget even with loss.
    const highRttPc = makeFakePC(0.3);
    const rx2 = makeFakeReceiver({
      type: 'inbound-rtp',
      kind: 'audio',
      packetsReceived: 50,
      packetsLost: 0,
      totalSamplesReceived: 48000,
      concealedSamples: 0,
    });
    const ctrl2 = new AdaptiveAudioJitterBufferController(highRttPc, {
      pollIntervalMs: 60_000,
      maxCapMs: 155,
    });
    ctrl2.trackReceiver(rx2, makeFakeTrack('audio'));
    await ctrl2.pollOnce();
    rx2.setStats({
      type: 'inbound-rtp',
      kind: 'audio',
      packetsReceived: 92,
      packetsLost: 8,
      totalSamplesReceived: 96000,
      concealedSamples: 4800,
    });
    await ctrl2.pollOnce();
    expect(rx2.jitterBufferTarget).toBeNull();
    ctrl2.dispose();

    // Clean recovery ticks decay target smoothly back to null.
    rx.setStats({
      type: 'inbound-rtp',
      kind: 'audio',
      packetsReceived: 146,
      packetsLost: 4,
      totalSamplesReceived: 144000,
      concealedSamples: 3840,
    });
    await ctrl.pollOnce(); // 1st clean tick: holds
    expect(rx.jitterBufferTarget).toBe(155);

    rx.setStats({
      type: 'inbound-rtp',
      kind: 'audio',
      packetsReceived: 196,
      packetsLost: 4,
      totalSamplesReceived: 192000,
      concealedSamples: 3840,
    });
    await ctrl.pollOnce(); // 2nd clean tick: steps down by 50 -> 105
    expect(rx.jitterBufferTarget).toBe(105);

    rx.setStats({
      type: 'inbound-rtp',
      kind: 'audio',
      packetsReceived: 246,
      packetsLost: 4,
      totalSamplesReceived: 240000,
      concealedSamples: 3840,
    });
    await ctrl.pollOnce(); // 3rd clean tick: 105 - 50 = 55 < minBoostMs(90) -> null
    expect(rx.jitterBufferTarget).toBeNull();

    ctrl.dispose();
  });

  it('resets target to null when track ends or controller disposes', async () => {
    const pc = makeFakePC(0.06);
    const rx = makeFakeReceiver({
      type: 'inbound-rtp',
      kind: 'audio',
      packetsReceived: 50,
      packetsLost: 0,
      totalSamplesReceived: 48000,
      concealedSamples: 0,
    });
    const track = makeFakeTrack('audio');
    const ctrl = new AdaptiveAudioJitterBufferController(pc, {
      pollIntervalMs: 60_000,
    });
    ctrl.trackReceiver(rx, track);
    await ctrl.pollOnce();
    rx.setStats({
      type: 'inbound-rtp',
      kind: 'audio',
      packetsReceived: 92,
      packetsLost: 8,
      totalSamplesReceived: 96000,
      concealedSamples: 4000,
    });
    await ctrl.pollOnce();
    expect(rx.jitterBufferTarget).toBeGreaterThanOrEqual(90);

    track.end();
    expect(rx.jitterBufferTarget).toBeNull();
    ctrl.dispose();
  });
});
