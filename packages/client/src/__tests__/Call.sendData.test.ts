import { VideoApi } from '../gen/coordinator/video/VideoApi';
import {
  ApiClient,
  buildRequestMetadata,
} from '../coordinator/connection/api-client';
import '../rtc/__tests__/mocks/webrtc.mocks';

import { afterEach, describe, expect, it, vi } from 'vitest';
import { fromPartial } from '@total-typescript/shoehorn';
import type { AxiosResponse } from 'axios';
import { Call } from '../Call';
import { StreamClient } from '../coordinator/connection/client';
import { ErrorFromResponse } from '../coordinator/connection/types';
import { ClientEventReporter } from '../reporting';
import { generateUUIDv4 } from '../coordinator/connection/utils';
import { CallingState, ClientState } from '../store';
import type { StreamSfuClient } from '../StreamSfuClient';

describe('Call.sendData', () => {
  const callId = generateUUIDv4();

  const fakeCall = (sfuSessionId?: string) => {
    const streamClient = new StreamClient('abc');
    const call = new Call({
      type: 'test',
      id: callId,
      streamClient,
      videoApi: new VideoApi(new ApiClient(streamClient)),
      clientEventReporter: new ClientEventReporter({ streamClient }),
      clientState: new ClientState(),
    });
    const joinAs = (sessionId: string, state = CallingState.JOINED) => {
      call['sfuClient'] = fromPartial<StreamSfuClient>({ sessionId });
      call.state.setCallingState(state);
    };
    if (sfuSessionId) joinAs(sfuSessionId);

    const request = vi
      .spyOn(streamClient, 'doAxiosRequest')
      .mockResolvedValue(fromPartial({ data: {} }));

    return { call, request, joinAs };
  };

  const sent = (request: ReturnType<typeof fakeCall>['request']) =>
    request.mock.calls.map(([method, url, body]) => ({
      method,
      url: String(url),
      body,
    }));

  const rateLimited = (headers: Record<string, string>) => {
    const response = fromPartial<AxiosResponse>({ status: 429, headers });
    return new ErrorFromResponse({
      message: 'Too many requests',
      code: 9,
      status: 429,
      response,
      unrecoverable: false,
      metadata: buildRequestMetadata(response),
    });
  };

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('posts the topic, the payload and the SFU session of the sender', async () => {
    const { call, request } = fakeCall('session-1');

    await call.sendData('whiteboard', { op: 'stroke' });

    expect(sent(request)).toEqual([
      {
        method: 'post',
        url: `https://video.stream-io-api.com/api/v2/video/call/test/${callId}/data`,
        body: {
          topic: 'whiteboard',
          seq: 1,
          user_session_id: 'session-1',
          data: { op: 'stroke' },
        },
      },
    ]);
  });

  it('counts the sequence number per topic and returns it', async () => {
    const { call, request } = fakeCall('session-1');

    expect(await call.sendData('whiteboard', {})).toEqual({ seq: 1 });
    expect(await call.sendData('whiteboard', {})).toEqual({ seq: 2 });
    expect(await call.sendData('cursor', {})).toEqual({ seq: 1 });
    expect(await call.sendData('whiteboard', {})).toEqual({ seq: 3 });

    expect(sent(request).map(({ body }) => [body.topic, body.seq])).toEqual([
      ['whiteboard', 1],
      ['whiteboard', 2],
      ['cursor', 1],
      ['whiteboard', 3],
    ]);
  });

  it('restarts the sequence when the client joins with a new session', async () => {
    const { call, joinAs } = fakeCall('session-1');
    await call.sendData('whiteboard', {});
    await call.sendData('whiteboard', {});

    // receivers track seq per user_session_id, so a new session starts over
    joinAs('session-2');

    expect(await call.sendData('whiteboard', {})).toEqual({ seq: 1 });
  });

  it('refuses to send before the call is joined', async () => {
    const { call, request } = fakeCall();

    await expect(call.sendData('whiteboard', {})).rejects.toThrow(
      'Data can be sent only while joined to the call',
    );
    expect(request).not.toHaveBeenCalled();
  });

  it('refuses to send while the join is still in progress', async () => {
    const { call, request, joinAs } = fakeCall();
    // the SFU session is allocated before the join completes
    joinAs('session-1', CallingState.JOINING);

    await expect(call.sendData('whiteboard', {})).rejects.toThrow(
      'Data can be sent only while joined to the call',
    );
    expect(request).not.toHaveBeenCalled();

    // the refused attempt did not use up a sequence number
    joinAs('session-1');
    expect(await call.sendData('whiteboard', {})).toEqual({ seq: 1 });
  });

  it('passes a rate limit through with the retry delay and the limit that was hit', async () => {
    const { call, request } = fakeCall('session-1');
    const refused = rateLimited({
      'retry-after': '1',
      'x-ratelimit-hit-context': 'Call',
    });
    request.mockRejectedValueOnce(refused);

    const err = await call.sendData('whiteboard', {}).catch((e) => e);

    expect(err).toBe(refused);
    expect(err.status).toBe(429);
    expect(err.metadata.rate_limit).toMatchObject({
      retry_after_ms: 1000,
      rate_limit_hit_context: 'call',
    });
  });

  it('uses up the sequence number of a refused message', async () => {
    const { call, request } = fakeCall('session-1');
    request.mockRejectedValueOnce(rateLimited({ 'retry-after': '1' }));

    await expect(call.sendData('whiteboard', {})).rejects.toBeInstanceOf(
      ErrorFromResponse,
    );
    // the receiver sees the gap at 1 and knows a message did not arrive
    expect(await call.sendData('whiteboard', {})).toEqual({ seq: 2 });
  });

  it('passes other errors through unchanged', async () => {
    const { call, request } = fakeCall('session-1');
    const notJoined = new ErrorFromResponse({
      message: 'user is not joined',
      code: 17,
      status: 403,
      response: fromPartial({ status: 403 }),
      unrecoverable: false,
    });
    request.mockRejectedValueOnce(notJoined);

    await expect(call.sendData('whiteboard', {})).rejects.toBe(notJoined);
  });

  describe('sending a failed message again', () => {
    const seqsOnTheWire = (request: ReturnType<typeof fakeCall>['request']) =>
      sent(request).map(({ body }) => body.seq);

    it('adds the sequence number to the error of a refused message', async () => {
      const { call, request } = fakeCall('session-1');
      const refused = rateLimited({ 'retry-after': '1' });
      await call.sendData('whiteboard', {});
      request.mockRejectedValueOnce(refused);

      const err = await call.sendData('whiteboard', {}).catch((e) => e);

      expect(err).toBe(refused);
      expect(err).toBeInstanceOf(ErrorFromResponse);
      expect(err.seq).toBe(2);
    });

    it('adds the sequence number to the error of a failed request', async () => {
      const { call, request } = fakeCall('session-1');
      const networkError = new Error('Network Error');
      request.mockRejectedValueOnce(networkError);

      const err = await call.sendData('whiteboard', {}).catch((e) => e);

      expect(err).toBe(networkError);
      expect(err.seq).toBe(1);
    });

    it('rethrows an error that has a read-only seq of its own', async () => {
      const { call, request } = fakeCall('session-1');
      const failure = new Error('failure');
      Object.defineProperty(failure, 'seq', { get: () => 7 });
      request.mockRejectedValueOnce(failure);

      await expect(call.sendData('whiteboard', {})).rejects.toBe(failure);
      // the number can still be sent again
      expect(await call.sendData('whiteboard', {}, { seq: 1 })).toEqual({
        seq: 1,
      });
    });

    it('sends the message under the given number without moving the counter', async () => {
      const { call, request } = fakeCall('session-1');
      request.mockRejectedValueOnce(rateLimited({ 'retry-after': '1' }));
      const { seq } = await call
        .sendData('whiteboard', { op: 'stroke' })
        .catch((e) => e);
      await call.sendData('whiteboard', {});

      expect(
        await call.sendData('whiteboard', { op: 'stroke' }, { seq }),
      ).toEqual({ seq: 1 });
      expect(await call.sendData('whiteboard', {})).toEqual({ seq: 3 });

      expect(sent(request).at(2)?.body).toEqual({
        topic: 'whiteboard',
        seq: 1,
        user_session_id: 'session-1',
        data: { op: 'stroke' },
      });
      expect(seqsOnTheWire(request)).toEqual([1, 2, 1, 3]);
    });

    it('leaves no gap when every refused message is sent again', async () => {
      const { call, request } = fakeCall('session-1');
      // every third request is refused, retries included
      const accepted: number[] = [];
      let attempt = 0;
      request.mockImplementation(async (_method, _url, body: any) => {
        attempt += 1;
        if (attempt % 3 === 0) throw rateLimited({ 'retry-after': '1' });
        accepted.push(body.seq);
        return fromPartial({ data: {} });
      });

      const pending: number[] = [];
      for (let i = 0; i < 10; i++) {
        await call.sendData('whiteboard', { i }).catch((e) => {
          pending.push(e.seq);
        });
      }
      while (pending.length > 0) {
        const seq = pending.shift()!;
        await call.sendData('whiteboard', {}, { seq }).catch((e) => {
          pending.push(e.seq);
        });
      }

      // some messages were refused more than once
      expect(request.mock.calls.length).toBeGreaterThan(13);
      expect([...accepted].sort((a, b) => a - b)).toEqual([
        1, 2, 3, 4, 5, 6, 7, 8, 9, 10,
      ]);
      // the counter did not move for the retries
      request.mockResolvedValue(fromPartial({ data: {} }));
      expect(await call.sendData('whiteboard', {})).toEqual({ seq: 11 });
    });

    it('lets a message that fails again be sent again', async () => {
      const { call, request } = fakeCall('session-1');
      request
        .mockRejectedValueOnce(new Error('Network Error'))
        .mockRejectedValueOnce(new Error('Network Error'));

      const first = await call.sendData('whiteboard', {}).catch((e) => e);
      const second = await call
        .sendData('whiteboard', {}, { seq: first.seq })
        .catch((e) => e);
      expect(second.seq).toBe(1);

      expect(
        await call.sendData('whiteboard', {}, { seq: second.seq }),
      ).toEqual({ seq: 1 });
    });

    it.each([
      ['zero', 0],
      ['a negative number', -1],
      ['a fraction', 1.5],
      ['NaN', NaN],
      ['a number not issued yet', 3],
      ['a number that was delivered', 1],
      ['a failed number that was already sent again', 2],
    ])('refuses %s before sending', async (_, seq) => {
      const { call, request } = fakeCall('session-1');
      await call.sendData('whiteboard', {}); // 1, delivered
      request.mockRejectedValueOnce(new Error('Network Error'));
      const failed = await call.sendData('whiteboard', {}).catch((e) => e);
      await call.sendData('whiteboard', {}, { seq: failed.seq }); // 2, sent again
      request.mockClear();

      await expect(call.sendData('whiteboard', {}, { seq })).rejects.toThrow(
        'is not a failed send of the current session',
      );
      expect(request).not.toHaveBeenCalled();
      // the refusal did not use up a number
      expect(await call.sendData('whiteboard', {})).toEqual({ seq: 3 });
    });

    it('refuses a failed number from before a rejoin', async () => {
      const { call, request, joinAs } = fakeCall('session-1');
      request.mockRejectedValueOnce(new Error('Network Error'));
      const failed = await call.sendData('whiteboard', {}).catch((e) => e);

      joinAs('session-2');
      await call.sendData('whiteboard', {});
      request.mockClear();

      // 1 is already taken in the new session, so it must not be reused
      await expect(
        call.sendData('whiteboard', {}, { seq: failed.seq }),
      ).rejects.toThrow('is not a failed send of the current session');
      expect(request).not.toHaveBeenCalled();
    });

    it('does not offer a number again when its session ended during the request', async () => {
      const { call, request, joinAs } = fakeCall('session-1');
      request.mockImplementationOnce(async () => {
        joinAs('session-2');
        throw new Error('Network Error');
      });
      const failed = await call.sendData('whiteboard', {}).catch((e) => e);
      expect(failed.seq).toBe(1);

      await call.sendData('whiteboard', {}); // 1 in the new session
      request.mockClear();
      await expect(call.sendData('whiteboard', {}, { seq: 1 })).rejects.toThrow(
        'is not a failed send of the current session',
      );
      expect(request).not.toHaveBeenCalled();
    });

    it('refuses a second send of the same number while the first is in flight', async () => {
      const { call, request } = fakeCall('session-1');
      request.mockRejectedValueOnce(new Error('Network Error'));
      const failed = await call.sendData('whiteboard', {}).catch((e) => e);

      const first = call.sendData('whiteboard', {}, { seq: failed.seq });
      await expect(
        call.sendData('whiteboard', {}, { seq: failed.seq }),
      ).rejects.toThrow('is not a failed send of the current session');
      expect(await first).toEqual({ seq: 1 });
    });
  });
});
