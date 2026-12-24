import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInboundAudioStallDetector } from '../inboundAudioStallDetector';
import { CallingState, CallState } from '../../store';
import { TrackType } from '../../gen/video/sfu/models/models';
import type { Subscriber } from '../../rtc';
import type { Tracer } from '../../stats';
import type { StreamVideoParticipant } from '../../types';

describe('inboundAudioStallDetector', () => {
  const STALL_MS = 5000;
  const POLL_MS = 2000;

  let state: CallState;
  let packets: number;
  let getStats: ReturnType<typeof vi.fn>;
  let trace: ReturnType<typeof vi.fn>;
  let stop: (() => void) | undefined;

  const remote = (publishedTracks: TrackType[]) =>
    ({
      sessionId: 'remote-1',
      userId: 'bob',
      publishedTracks,
      isLocalParticipant: false,
    }) as StreamVideoParticipant;

  const start = () => {
    stop = createInboundAudioStallDetector({
      state,
      subscriber: { getStats } as unknown as Subscriber,
      tracer: { trace } as unknown as Tracer,
      stallThresholdMs: STALL_MS,
      pollingIntervalMs: POLL_MS,
    });
  };

  const poll = async (times = 1) => {
    for (let i = 0; i < times; i++) {
      await vi.advanceTimersByTimeAsync(POLL_MS);
    }
  };

  beforeEach(() => {
    vi.useFakeTimers();
    state = new CallState();
    state.setCallingState(CallingState.JOINED);
    state.setParticipants([remote([TrackType.AUDIO])]);
    packets = 0;
    getStats = vi.fn(async () => ({
      forEach: (cb: (s: unknown) => void) =>
        cb({ type: 'inbound-rtp', kind: 'audio', packetsReceived: packets }),
    }));
    trace = vi.fn();
  });

  afterEach(() => {
    stop?.();
    stop = undefined;
    vi.useRealTimers();
  });

  it('does not trace while packets keep arriving', async () => {
    start();
    for (let i = 0; i < 5; i++) {
      packets += 100;
      await poll();
    }
    expect(trace).not.toHaveBeenCalled();
  });

  it('traces a stall once past the threshold, and its end when packets resume', async () => {
    start();
    packets = 100;
    await poll(); // baseline sample at 2 s
    await poll(3); // flat at 4 s, 6 s, 8 s: 6 s without progress
    expect(trace).toHaveBeenCalledTimes(1);
    expect(trace).toHaveBeenCalledWith('inboundAudio.stalled', {
      noPacketsForMs: 6000,
      remoteAudioSenders: 1,
    });

    await poll(); // still flat at 10 s: no repeated trace
    expect(trace).toHaveBeenCalledTimes(1);

    packets = 200;
    await poll(); // 12 s
    expect(trace).toHaveBeenCalledTimes(2);
    expect(trace).toHaveBeenLastCalledWith('inboundAudio.stallEnded', {
      stalledForMs: 10000,
      reason: 'packets_resumed',
    });
  });

  it('ends a stall when nobody publishes audio anymore', async () => {
    start();
    packets = 100;
    await poll(4);
    expect(trace).toHaveBeenCalledTimes(1);

    state.setParticipants([remote([])]);
    await poll(); // 10 s
    expect(trace).toHaveBeenLastCalledWith('inboundAudio.stallEnded', {
      stalledForMs: 8000,
      reason: 'no_remote_audio_expected',
    });
  });

  it('never traces when no remote participant publishes audio', async () => {
    state.setParticipants([remote([])]);
    start();
    packets = 100;
    await poll(6);
    expect(trace).not.toHaveBeenCalled();
    expect(getStats).not.toHaveBeenCalled();
  });

  it('checks participants that publish only screen-share audio', async () => {
    state.setParticipants([remote([TrackType.SCREEN_SHARE_AUDIO])]);
    start();
    packets = 100;
    await poll(4);
    expect(getStats).toHaveBeenCalled();
    expect(trace).toHaveBeenCalledWith('inboundAudio.stalled', {
      noPacketsForMs: 6000,
      remoteAudioSenders: 1,
    });
  });

  it('is inert unless the call is joined', async () => {
    state.setCallingState(CallingState.RECONNECTING);
    start();
    packets = 100;
    await poll(6);
    expect(trace).not.toHaveBeenCalled();
    expect(getStats).not.toHaveBeenCalled();
  });

  it('stops polling once stopped', async () => {
    start();
    packets = 100;
    await poll();
    stop?.();
    const calls = getStats.mock.calls.length;
    await poll(3);
    expect(getStats).toHaveBeenCalledTimes(calls);
  });

  describe('playout stalls', () => {
    let samples: number;
    let onPlayoutStalled: ReturnType<typeof vi.fn>;
    let receiver: Record<string, unknown>;

    const startWithPlayout = () => {
      stop = createInboundAudioStallDetector({
        state,
        subscriber: { getStats } as unknown as Subscriber,
        tracer: { trace } as unknown as Tracer,
        stallThresholdMs: STALL_MS,
        playoutStallThresholdMs: 4000,
        pollingIntervalMs: POLL_MS,
        onPlayoutStalled,
      });
    };

    /** advances one poll with packets arriving and samples moving or not */
    const tick = async (playing: boolean) => {
      packets += 100;
      if (playing) samples += 96000;
      await poll();
    };

    beforeEach(() => {
      samples = 0;
      onPlayoutStalled = vi.fn();
      receiver = {
        id: 'IT-t1',
        type: 'inbound-rtp',
        kind: 'audio',
        trackIdentifier: 't1',
      };
      getStats = vi.fn(async () => ({
        forEach: (cb: (s: unknown) => void) =>
          cb({
            ...receiver,
            packetsReceived: packets,
            totalSamplesReceived: samples,
          }),
      }));
    });

    it('reports a track that receives packets but is not played out', async () => {
      startWithPlayout();
      await tick(true); // baseline
      await tick(false); // stall starts
      await tick(false); // 2 s
      expect(onPlayoutStalled).not.toHaveBeenCalled();
      await tick(false); // 4 s
      expect(onPlayoutStalled).toHaveBeenCalledTimes(1);
      expect(onPlayoutStalled).toHaveBeenCalledWith(['t1'], true);
    });

    it('judges a stall only on stats read after playback resumed', async () => {
      let playing = true;
      stop = createInboundAudioStallDetector({
        state,
        subscriber: { getStats } as unknown as Subscriber,
        tracer: { trace } as unknown as Tracer,
        playoutStallThresholdMs: 4000,
        pollingIntervalMs: POLL_MS,
        onPlayoutStalled,
        canPlayOut: () => playing,
      });
      await tick(true); // baseline

      // the elements are detached: samples stop, but nothing is judged
      playing = false;
      for (let i = 0; i < 4; i++) await tick(false);
      expect(onPlayoutStalled).not.toHaveBeenCalled();

      // back: the first reading is only a new baseline
      playing = true;
      await tick(false);
      expect(onPlayoutStalled).not.toHaveBeenCalled();

      // still not played out for the threshold after that: reported
      await tick(false); // stall starts
      await tick(false); // 2 s
      expect(onPlayoutStalled).not.toHaveBeenCalled();
      await tick(false); // 4 s
      expect(onPlayoutStalled).toHaveBeenCalledTimes(1);
    });

    it('does not report a track that is played out', async () => {
      startWithPlayout();
      for (let i = 0; i < 6; i++) await tick(true);
      expect(onPlayoutStalled).not.toHaveBeenCalled();
    });

    it('does not report a track whose packets stopped', async () => {
      startWithPlayout();
      packets = 100;
      await poll(6);
      expect(onPlayoutStalled).not.toHaveBeenCalled();
    });

    it('reports a track again while it stays stalled, until it plays', async () => {
      startWithPlayout();
      await tick(true);
      for (let i = 0; i < 3; i++) await tick(false);
      expect(onPlayoutStalled).toHaveBeenCalledTimes(1);
      for (let i = 0; i < 2; i++) await tick(false);
      expect(onPlayoutStalled).toHaveBeenCalledTimes(2);

      await tick(true);
      await tick(false);
      await tick(false);
      expect(onPlayoutStalled).toHaveBeenCalledTimes(2);
    });

    it('does not read the stats while shouldCheck says no', async () => {
      stop = createInboundAudioStallDetector({
        state,
        subscriber: { getStats } as unknown as Subscriber,
        tracer: { trace } as unknown as Tracer,
        pollingIntervalMs: POLL_MS,
        onPlayoutStalled,
        shouldCheck: () => false,
      });
      for (let i = 0; i < 6; i++) await tick(false);
      expect(getStats).not.toHaveBeenCalled();
      expect(onPlayoutStalled).not.toHaveBeenCalled();
    });

    it('keeps reporting after the callback throws', async () => {
      onPlayoutStalled.mockImplementation(() => {
        throw new Error('boom');
      });
      startWithPlayout();
      await tick(true);
      for (let i = 0; i < 5; i++) await tick(false);
      expect(onPlayoutStalled).toHaveBeenCalledTimes(2);
    });

    it('ignores stats that arrive after it was stopped', async () => {
      startWithPlayout();
      await tick(true); // baseline
      await tick(false); // stall starts
      await tick(false); // 2 s, the next poll would report it

      // the next read is still pending when the detector is stopped, e.g.
      // because the subscriber is being replaced
      let resolveStats: (report: unknown) => void = () => {};
      getStats.mockImplementationOnce(
        () => new Promise((resolve) => (resolveStats = resolve)),
      );
      packets += 100;
      await vi.advanceTimersByTimeAsync(POLL_MS);
      stop?.();
      resolveStats({
        forEach: (cb: (s: unknown) => void) =>
          cb({
            ...receiver,
            packetsReceived: packets,
            totalSamplesReceived: samples,
          }),
      });
      await vi.advanceTimersByTimeAsync(POLL_MS);

      expect(onPlayoutStalled).not.toHaveBeenCalled();
      expect(trace).not.toHaveBeenCalledWith(
        'inboundAudio.playoutStalled',
        expect.anything(),
      );
    });

    it('is not misled by a retired stream of the same track', async () => {
      // the retired SSRC received far more packets than the active one, but
      // its counters are frozen
      getStats = vi.fn(async () => ({
        forEach: (cb: (s: unknown) => void) => {
          cb({
            ...receiver,
            packetsReceived: packets,
            totalSamplesReceived: samples,
          });
          cb({
            ...receiver,
            id: 'IT-t1-retired',
            packetsReceived: 1_000_000,
            totalSamplesReceived: 960_000_000,
          });
        },
      }));
      startWithPlayout();
      await tick(true);
      for (let i = 0; i < 3; i++) await tick(false);
      expect(onPlayoutStalled).toHaveBeenCalledWith(['t1'], true);
    });

    it('treats a track as played out while its active stream plays', async () => {
      // a retired stream with frozen counters next to an active one that
      // keeps playing: the track isn't stalled
      getStats = vi.fn(async () => ({
        forEach: (cb: (s: unknown) => void) => {
          cb({
            ...receiver,
            packetsReceived: packets,
            totalSamplesReceived: samples,
          });
          cb({
            ...receiver,
            id: 'IT-t1-retired',
            packetsReceived: 1_000_000,
            totalSamplesReceived: 960_000_000,
          });
        },
      }));
      startWithPlayout();
      for (let i = 0; i < 6; i++) await tick(true);
      expect(onPlayoutStalled).not.toHaveBeenCalled();
    });

    it('tells whether any other track is still played out', async () => {
      let otherSamples = 0;
      getStats = vi.fn(async () => ({
        forEach: (cb: (s: unknown) => void) => {
          cb({
            ...receiver,
            packetsReceived: packets,
            totalSamplesReceived: samples,
          });
          cb({
            id: 'IT-t2',
            type: 'inbound-rtp',
            kind: 'audio',
            trackIdentifier: 't2',
            packetsReceived: packets,
            totalSamplesReceived: otherSamples,
          });
        },
      }));
      startWithPlayout();
      await tick(true); // baseline
      // t1 stalls while t2 plays: the output still works
      for (let i = 0; i < 3; i++) {
        otherSamples += 96000;
        await tick(false);
      }
      expect(onPlayoutStalled).toHaveBeenLastCalledWith(['t1'], false);

      // t2 stops playing too: the output is dead, which the next report of
      // t1 already says, before t2 has been stalled long enough to be listed
      await tick(false);
      await tick(false);
      expect(onPlayoutStalled).toHaveBeenLastCalledWith(['t1'], true);
    });

    it('ignores receivers that do not report decoded samples', async () => {
      getStats = vi.fn(async () => ({
        forEach: (cb: (s: unknown) => void) =>
          cb({ ...receiver, packetsReceived: packets }),
      }));
      startWithPlayout();
      for (let i = 0; i < 6; i++) await tick(false);
      expect(onPlayoutStalled).not.toHaveBeenCalled();
    });
  });
});
