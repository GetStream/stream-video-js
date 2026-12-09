import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AxiosResponse } from 'axios';
import type { StreamClient } from '../../coordinator/connection/client';
import { ErrorFromResponse } from '../../coordinator/connection/types';
import { ErrorCode } from '../../gen/video/sfu/models/models';
import { FastJoinResponse } from '../../gen/video/sfu/signal_rpc/signal';
import {
  classifyFastJoinError,
  classifyFastJoinResponse,
  FastJoinUnavailableError,
  isFastJoinUnavailable,
  reportSfuProbeFeedback,
  requestFastJoin,
  requestPinnedJoin,
} from '../fastJoin';

const apiError = (status: number, code: number | null, message = '') =>
  new ErrorFromResponse({
    message: `Stream error code ${code}: ${message}`,
    code,
    status,
    unrecoverable: null,
    response: { status } as AxiosResponse,
  });

const candidate = {
  server: { edge_name: 'sfu-1', url: 'https://sfu-1', ws_endpoint: 'wss://x' },
  token: 't',
  ice_servers: [],
  setup_grant: 'g',
};

describe('isFastJoinUnavailable', () => {
  it('detects coordinators and apps without the fast join', () => {
    expect(isFastJoinUnavailable(apiError(404, 143))).toBe(true);
    expect(
      isFastJoinUnavailable(
        apiError(
          404,
          143,
          'FastJoinCall failed with error: "fast_join is turned off for this app; join with join"',
        ),
      ),
    ).toBe(true);
    expect(isFastJoinUnavailable(apiError(404, 114))).toBe(true);
    expect(isFastJoinUnavailable(apiError(404, null))).toBe(true);
    expect(isFastJoinUnavailable(apiError(404, 16, 'route not found'))).toBe(
      true,
    );
    expect(isFastJoinUnavailable({ response: { status: 404 } })).toBe(true);
  });

  it('keeps handler errors and other statuses', () => {
    const notFound = apiError(
      404,
      16,
      'FastJoinCall failed with error: "call not found"',
    );
    expect(isFastJoinUnavailable(notFound)).toBe(false);
    expect(isFastJoinUnavailable(apiError(500, 101))).toBe(false);
    expect(isFastJoinUnavailable(apiError(403, 17))).toBe(false);
    expect(isFastJoinUnavailable(new Error('network'))).toBe(false);
  });
});

describe('classifyFastJoinResponse', () => {
  const withError = (code: ErrorCode, message = '') =>
    FastJoinResponse.create({
      error: { code, message, shouldRetry: false },
    });

  it('classifies the SFU errors', () => {
    expect(classifyFastJoinResponse(FastJoinResponse.create())).toBe('joined');
    expect(
      classifyFastJoinResponse(
        withError(ErrorCode.CALL_PARTICIPANT_LIMIT_REACHED),
      ),
    ).toBe('refused');
    expect(
      classifyFastJoinResponse(withError(ErrorCode.PERMISSION_DENIED)),
    ).toBe('refused');
    expect(
      classifyFastJoinResponse(
        withError(
          ErrorCode.INTERNAL_SERVER_ERROR,
          'cascading is required, join through the coordinator',
        ),
      ),
    ).toBe('legacy');
    expect(
      classifyFastJoinResponse(withError(ErrorCode.INTERNAL_SERVER_ERROR)),
    ).toBe('next');
    expect(classifyFastJoinResponse(withError(ErrorCode.SFU_FULL))).toBe(
      'next',
    );
    expect(
      classifyFastJoinResponse(withError(ErrorCode.SFU_SHUTTING_DOWN)),
    ).toBe('next');
  });

  it('classifies the Twirp errors', () => {
    expect(classifyFastJoinError({ code: 'bad_route' })).toBe('unavailable');
    expect(classifyFastJoinError({ code: 'unimplemented' })).toBe(
      'unavailable',
    );
    expect(classifyFastJoinError({ code: 'unauthenticated' })).toBe('next');
    expect(classifyFastJoinError(new Error('aborted'))).toBe('next');
  });
});

describe('requestFastJoin', () => {
  let doAxiosRequest: ReturnType<typeof vi.fn>;
  let client: StreamClient;

  beforeEach(() => {
    vi.useFakeTimers();
    doAxiosRequest = vi.fn();
    client = {
      baseURL: 'https://video.stream-io-api.com',
      tokenManager: { tokenReady: vi.fn().mockResolvedValue('token') },
      doAxiosRequest,
      connectionIdPromise: Promise.resolve('conn'),
    } as unknown as StreamClient;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const run = async () => {
    const promise = requestFastJoin(client, 'default', 'a/b', {}, () => false);
    const settled = promise.then(
      (value) => ({ value }),
      (error) => ({ error }),
    );
    await vi.runAllTimersAsync();
    return settled as Promise<{ value?: unknown; error?: unknown }>;
  };

  it('posts to the fast_join endpoint without waiting for the websocket', async () => {
    doAxiosRequest.mockResolvedValue({ data: { candidates: [candidate] } });
    const { value } = await run();
    expect(value).toEqual({ candidates: [candidate] });
    expect(doAxiosRequest).toHaveBeenCalledWith(
      'post',
      'https://video.stream-io-api.com/api/v2/video/call/default/a%2Fb/fast_join',
      {},
      { publicEndpoint: true },
    );
  });

  it('falls back when the coordinator has no fast join', async () => {
    doAxiosRequest.mockRejectedValue(apiError(404, 114));
    const { error } = await run();
    expect(error).toBeInstanceOf(FastJoinUnavailableError);
    expect(doAxiosRequest).toHaveBeenCalledTimes(1);
  });

  it('falls back when there are no candidates', async () => {
    doAxiosRequest.mockResolvedValue({ data: { candidates: [] } });
    const { error } = await run();
    expect(error).toBeInstanceOf(FastJoinUnavailableError);
  });

  it('retries an unknown user once', async () => {
    doAxiosRequest
      .mockRejectedValueOnce(apiError(404, 16, 'the user u1 does not exist'))
      .mockRejectedValueOnce(apiError(404, 16, 'the user u1 does not exist'))
      .mockResolvedValue({ data: { candidates: [candidate] } });
    const { error } = await run();
    expect(error).toBeInstanceOf(ErrorFromResponse);
    expect(doAxiosRequest).toHaveBeenCalledTimes(2);
  });

  it('gives up on code 101 after 5 attempts', async () => {
    doAxiosRequest.mockRejectedValue(apiError(500, 101));
    const { error } = await run();
    expect((error as ErrorFromResponse<unknown>).code).toBe(101);
    expect(doAxiosRequest).toHaveBeenCalledTimes(5);
  });

  it('retries server and network errors, not other 4xx', async () => {
    doAxiosRequest
      .mockRejectedValueOnce(apiError(503, 0))
      .mockRejectedValueOnce(new Error('Network Error'))
      .mockRejectedValueOnce(apiError(429, 9))
      .mockResolvedValue({ data: { candidates: [candidate] } });
    expect((await run()).value).toBeDefined();
    expect(doAxiosRequest).toHaveBeenCalledTimes(4);

    doAxiosRequest.mockReset().mockRejectedValue(apiError(403, 17));
    expect((await run()).error).toBeInstanceOf(ErrorFromResponse);
    expect(doAxiosRequest).toHaveBeenCalledTimes(1);
  });

  it('hands persistent server errors to the join retry loop', async () => {
    doAxiosRequest.mockRejectedValue(apiError(502, 0));
    expect((await run()).error).toBeInstanceOf(ErrorFromResponse);
    expect(doAxiosRequest).toHaveBeenCalledTimes(5);
  });

  it('stops when the join is superseded', async () => {
    doAxiosRequest.mockRejectedValue(apiError(503, 0));
    let superseded = false;
    const promise = requestFastJoin(
      client,
      'default',
      'c',
      {},
      () => superseded,
    );
    await vi.advanceTimersByTimeAsync(0);
    superseded = true;
    await vi.runAllTimersAsync();
    await expect(promise).resolves.toBeUndefined();
  });
});

describe('reportSfuProbeFeedback & requestPinnedJoin', () => {
  it('posts SFU probe feedback to coordinator sfu_probe_feedback endpoint', async () => {
    const doAxiosRequest = vi.fn().mockResolvedValue({ data: {} });
    const client = {
      baseURL: 'https://video.stream-io-api.com',
      tokenManager: { tokenReady: vi.fn().mockResolvedValue(undefined) },
      doAxiosRequest,
    } as unknown as StreamClient;

    await reportSfuProbeFeedback(client, 'default', 'call-1', {
      connected_sfu_id: 'sfu-0',
      best_sfu_id: 'sfu-1',
      migrated: true,
      migration_reason: 'rtt_improvement',
      sdk: 'stream-video-js',
      probes: [
        {
          sfu_id: 'sfu-0',
          candidate_rank: 0,
          connected: true,
          rtt_median_ms: 120,
          loss_rate: 0,
          samples_sent: 5,
          samples_succeeded: 5,
        },
        {
          sfu_id: 'sfu-1',
          candidate_rank: 1,
          connected: false,
          rtt_median_ms: 25,
          loss_rate: 0,
          samples_sent: 5,
          samples_succeeded: 5,
        },
      ],
    });

    expect(doAxiosRequest).toHaveBeenCalledWith(
      'post',
      'https://video.stream-io-api.com/api/v2/video/call/default/call-1/sfu_probe_feedback',
      expect.objectContaining({
        connected_sfu_id: 'sfu-0',
        best_sfu_id: 'sfu-1',
        migrated: true,
      }),
      { publicEndpoint: true },
    );
  });

  it('pins migration join request with sfu_id query param', async () => {
    const doAxiosRequest = vi
      .fn()
      .mockResolvedValue({ data: { credentials: candidate } });
    const client = {
      baseURL: 'https://video.stream-io-api.com',
      connectionId: 'conn-42',
      tokenManager: { tokenReady: vi.fn().mockResolvedValue(undefined) },
      doAxiosRequest,
    } as unknown as StreamClient;

    await requestPinnedJoin(
      client,
      'default',
      'call-1',
      { migrating_from: 'sfu-0' },
      'sfu-1',
    );

    expect(doAxiosRequest).toHaveBeenCalledWith(
      'post',
      'https://video.stream-io-api.com/api/v2/video/call/default/call-1/join?sfu_id=sfu-1&connection_id=conn-42',
      { migrating_from: 'sfu-0' },
    );
  });
});
