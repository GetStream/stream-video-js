import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HlsStatsReporter } from '../HlsStatsReporter';
import { HlsStatsTracer } from '../HlsStatsTracer';
import type { HlsPlaybackState } from '../../../hls/types';

type Call = { body: any };

/**
 * The reporter's options, with the given `stats_options`, for a player whose
 * stats are `tracer` and whose own metrics are empty.
 */
const reporterOptions = (tracer: HlsStatsTracer, options: object) => ({
  options: options as any,
  statsToken: 'token',
  callSessionId: 'session',
  callType: 'livestream',
  callId: 'call',
  unifiedSessionId: 'unified',
  clientDetails: {} as any,
  player: { stats: tracer, getMetrics: () => ({}) as never },
});

/**
 * Drives `tracer` and `reporter` as the player and the manager do: the player
 * feeds its tracer, and the manager tells the reporter when playback failed.
 * The manager starts the reporter as the player starts loading.
 */
const asPlayer = (tracer: HlsStatsTracer, reporter: HlsStatsReporter) => ({
  play: (state: HlsPlaybackState) => tracer.onState(state),
  fail: (code: string) => {
    tracer.fail(code);
    tracer.stop();
    // as the manager does: the player doesn't recover
    return reporter.stop();
  },
});

/**
 * A reporter, and a player to drive it with. `respond` decides each request's
 * outcome: resolve, or throw a network error or an HTTP status.
 */
const setup = (
  respond: (body: any, n: number) => 'ok' | 'network' | number = () => 'ok',
  // an hour: no `stats` report within a test unless it asks for one
  reportingIntervalMs = 3_600_000,
) => {
  const calls: Call[] = [];
  const streamClient = {
    doAxiosRequest: vi.fn(async (_method: string, _url: string, body: any) => {
      const copy = JSON.parse(JSON.stringify(body));
      calls.push({ body: copy });
      const outcome = respond(copy, calls.length);
      if (outcome === 'network') throw new Error('Network Error');
      if (typeof outcome === 'number')
        throw Object.assign(new Error('HTTP'), { status: outcome });
      return {};
    }),
  };
  const tracer = new HlsStatsTracer();
  const reporter = new HlsStatsReporter(
    streamClient as any,
    reporterOptions(tracer, { reporting_hls_interval_ms: reportingIntervalMs }),
  );
  const types = () => calls.map((c) => c.body.type);
  // as the manager does, when the player starts loading
  reporter.start();
  return { calls, types, reporter, tracer, ...asPlayer(tracer, reporter) };
};

describe('HlsStatsReporter', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps `started` ahead of `ended` while retrying', async () => {
    const { types, play, reporter } = setup((body, n) =>
      body.type === 'started' && n === 1 ? 'network' : 'ok',
    );
    play('playing');
    await vi.advanceTimersByTimeAsync(0); // `started` failed, retry in 1 s

    const ended = reporter.stop(); // the viewer leaves meanwhile
    await vi.advanceTimersByTimeAsync(1_000);
    await ended;

    expect(types()).toEqual(['started', 'started', 'ended']);
  });

  it('does not start once stopped', async () => {
    const types: string[] = [];
    const streamClient = {
      doAxiosRequest: vi.fn(
        async (_method: string, _url: string, body: any) => {
          types.push(body.type);
        },
      ),
    };
    const tracer = new HlsStatsTracer();
    const reporter = new HlsStatsReporter(
      streamClient as any,
      reporterOptions(tracer, { reporting_hls_interval_ms: 10_000 }),
    );
    const { play } = asPlayer(tracer, reporter);

    // e.g. the app unregistered the player as it started
    await reporter.stop();
    reporter.start();
    play('playing');
    await vi.advanceTimersByTimeAsync(30_000);

    expect(types).toEqual([]);
  });

  it('retries `ended` three times, with the same timestamp', async () => {
    const { calls, types, play, reporter } = setup((body) =>
      body.type === 'ended' ? 'network' : 'ok',
    );
    play('playing');
    await vi.advanceTimersByTimeAsync(0);

    const ended = reporter.stop();
    await vi.advanceTimersByTimeAsync(10_000);
    await ended;

    expect(types()).toEqual(['started', 'ended', 'ended', 'ended', 'ended']);
    expect(calls[4].body.timestamp).toBe(calls[1].body.timestamp);
  });

  it('skips a `stats` report while one is sending', async () => {
    const types: string[] = [];
    const streamClient = {
      // a slow network: each report takes 25 s
      doAxiosRequest: vi.fn(
        async (_method: string, _url: string, body: any) => {
          types.push(body.type);
          await new Promise((resolve) => setTimeout(resolve, 25_000));
        },
      ),
    };
    const tracer = new HlsStatsTracer();
    const reporter = new HlsStatsReporter(
      streamClient as any,
      reporterOptions(tracer, { reporting_hls_interval_ms: 10_000 }),
    );
    reporter.start();
    asPlayer(tracer, reporter).play('playing');
    // `started` sends until 25 s: the 10 and 20 s ticks are skipped
    await vi.advanceTimersByTimeAsync(60_000);

    expect(types).toEqual(['started', 'stats', 'stats']);
    const ended = reporter.stop();
    await vi.advanceTimersByTimeAsync(50_000);
    await ended;
    expect(types).toEqual(['started', 'stats', 'stats', 'ended']);
  });

  it('sends the events of a failed `stats` with the next one', async () => {
    const { calls, types, play, reporter } = setup(
      (body, n) => (body.type === 'stats' && n === 2 ? 'network' : 'ok'),
      10_000,
    );
    play('playing');
    play('buffering'); // stall_start
    await vi.advanceTimersByTimeAsync(10_000); // stats fails
    await vi.advanceTimersByTimeAsync(10_000); // next stats

    expect(types()).toEqual(['started', 'stats', 'stats']);
    expect(calls[2].body.events.map((e: any) => e.type)).toEqual([
      'first_frame',
      'stall_start',
    ]);
    await reporter.stop();
  });

  it('drops the events of a rejected report', async () => {
    const { calls, play, reporter } = setup(
      (body, n) => (body.type === 'stats' && n === 2 ? 400 : 'ok'),
      10_000,
    );
    play('playing');
    play('buffering'); // stall_start
    await vi.advanceTimersByTimeAsync(10_000); // rejected
    await vi.advanceTimersByTimeAsync(10_000);

    expect(calls[1].body.events.map((e: any) => e.type)).toEqual([
      'first_frame',
      'stall_start',
    ]);
    expect(calls[2].body.events).toEqual([]);
    await reporter.stop();
  });

  it('stops reporting when the stats token is refused', async () => {
    const { types, play, reporter } = setup(
      (body) => (body.type === 'started' ? 403 : 'ok'),
      10_000,
    );
    play('playing');
    await vi.advanceTimersByTimeAsync(30_000);
    await reporter.stop();

    expect(types()).toEqual(['started']);
  });

  it('ends at once when playback fails, with its code', async () => {
    const { calls, types, play, reporter, fail } = setup(() => 'ok', 10_000);
    play('playing');
    await vi.advanceTimersByTimeAsync(5_000);

    await fail('fragLoadError 404');
    // nothing more is reported once playback failed
    play('buffering');
    await vi.advanceTimersByTimeAsync(20_000);
    await reporter.stop();

    expect(types()).toEqual(['started', 'ended']);
    expect(calls[1].body).toMatchObject({
      type: 'ended',
      end_reason: 'error',
      error_code: 'fragLoadError 404',
      stats: { watch_duration_ms: 5_000, stall_count: 0 },
    });
    // the failure is reported once: as the end reason, not also as an event
    expect(calls[1].body.events.map((e: any) => e.type)).toEqual([
      'first_frame',
    ]);
  });

  it('reports the retried cause as an event and the failure as the end reason', async () => {
    const { calls, reporter, tracer, fail } = setup();
    tracer.traceError('manifestLoadError 503');
    await fail('load_timeout');
    await reporter.stop();

    expect(calls[1].body).toMatchObject({
      end_reason: 'error',
      error_code: 'load_timeout',
    });
    expect(calls[1].body.events).toEqual([
      expect.objectContaining({
        type: 'error',
        data: { code: 'manifestLoadError 503' },
      }),
    ]);
  });

  it('sends the newest events and the overflow marker when the buffer overflows', async () => {
    const { calls, play, reporter } = setup();
    play('playing');
    await vi.advanceTimersByTimeAsync(0);
    for (let i = 0; i < 60; i++) {
      play('buffering');
      play('playing');
    }
    await reporter.stop();

    const events = calls[1].body.events;
    expect(events).toHaveLength(100);
    expect(events[0]).toMatchObject({
      type: 'traceBufferOverflow',
      data: { dropped: expect.any(Number) },
    });
  });

  it('sends `started` and `ended` when stopped before the first frame', async () => {
    const { calls, types, reporter } = setup();
    await reporter.stop();

    expect(types()).toEqual(['started', 'ended']);
    expect(calls[1].body).toMatchObject({ end_reason: 'left' });
    expect(calls[1].body.events).toEqual([]);
  });

  it('ends with the retried error when stopped before the first frame', async () => {
    const { calls, types, reporter, tracer } = setup();
    tracer.traceError('levelLoadError 500');
    await reporter.stop(); // the viewer leaves while the load is retried

    expect(types()).toEqual(['started', 'ended']);
    expect(calls[1].body).toMatchObject({
      end_reason: 'error',
      error_code: 'levelLoadError 500',
    });
  });

  it('ends as left once the stream played after a retried error', async () => {
    const { calls, reporter, tracer, play } = setup();
    tracer.traceError('levelLoadError 500');
    play('playing');
    await reporter.stop();

    expect(calls[1].body).toMatchObject({ end_reason: 'left' });
    expect(calls[1].body).not.toHaveProperty('error_code');
  });

  it('sends `started` and `ended` when playback fails before the first frame', async () => {
    const { calls, types, reporter, fail } = setup(() => 'ok', 10_000);
    await fail('levelParsingError');
    await vi.advanceTimersByTimeAsync(20_000);
    await reporter.stop();

    expect(types()).toEqual(['started', 'ended']);
    expect(calls[1].body).toMatchObject({
      end_reason: 'error',
      error_code: 'levelParsingError',
    });
  });
});

describe('HlsStatsReporter interval', () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  /** The `stats` reports sent in a minute of playback, with these options. */
  const statsInAMinute = async (options: object) => {
    const types: string[] = [];
    const streamClient = {
      doAxiosRequest: vi.fn(
        async (_method: string, _url: string, body: any) => {
          types.push(body.type);
        },
      ),
    };
    const tracer = new HlsStatsTracer();
    const reporter = new HlsStatsReporter(
      streamClient as any,
      reporterOptions(tracer, options),
    );
    reporter.start();
    asPlayer(tracer, reporter).play('playing');
    await vi.advanceTimersByTimeAsync(60_000);
    await reporter.stop();
    return types.filter((type) => type === 'stats').length;
  };

  it('uses the HLS interval, then the WebRTC one, then 10 s', async () => {
    expect(
      await statsInAMinute({
        reporting_hls_interval_ms: 5_000,
        reporting_interval_ms: 20_000,
      }),
    ).toBe(12);
    expect(await statsInAMinute({ reporting_interval_ms: 20_000 })).toBe(3);
    expect(await statsInAMinute({})).toBe(6);
  });
});
