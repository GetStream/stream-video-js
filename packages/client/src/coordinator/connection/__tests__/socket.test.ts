import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { InternalAxiosRequestConfig } from 'axios';
import { CoordinatorSocketError } from '@stream-io/coordinator-socket';
import { StreamClient } from '../client';
import { isFinalConnectionError, toConnectionError } from '../socket';
import type { StreamVideoEvent } from '../types';
import { KnownCodes } from '../utils';

const WS_OPEN = 1;
const WS_CLOSED = 3;

/** A WebSocket the test plays the coordinator for. */
class FakeWebSocket {
  static instances: FakeWebSocket[] = [];

  readonly url: string;
  readyState = 0;
  onopen: ((event: unknown) => void) | null = null;
  onclose: ((event: unknown) => void) | null = null;
  onerror: ((event: unknown) => void) | null = null;
  onmessage: ((event: unknown) => void) | null = null;
  sent: unknown[] = [];
  /** Whether health checks are answered, as a reachable coordinator does. */
  answersHealthChecks = true;

  constructor(url: string) {
    this.url = url;
    FakeWebSocket.instances.push(this);
  }

  static latest = () =>
    FakeWebSocket.instances[FakeWebSocket.instances.length - 1];

  send = (data: string) => {
    const frame = JSON.parse(data);
    this.sent.push(frame);
    if (Array.isArray(frame) && this.answersHealthChecks) {
      queueMicrotask(() => this.receive({ type: 'health.check' }));
    }
  };

  close = (code?: number, reason?: string) => {
    if (this.readyState === WS_CLOSED) return;
    this.readyState = WS_CLOSED;
    this.onclose?.({ code: code ?? 1005, reason });
  };

  /** Opens the socket, which sends the auth frame. */
  open = () => {
    if (this.readyState === WS_OPEN) return;
    this.readyState = WS_OPEN;
    this.onopen?.({});
  };

  /** Opens the socket and accepts the auth frame. */
  accept = (connectionId: string) => {
    this.open();
    this.receive({
      type: 'connection.ok',
      connection_id: connectionId,
      me: { id: 'jane' },
    });
  };

  /** Opens the socket and refuses the auth frame. */
  refuse = (code: number, statusCode = 401) => {
    this.open();
    this.receive({
      type: 'connection.error',
      error: { code, StatusCode: statusCode, message: `refused ${code}` },
    });
    this.close(1000);
  };

  receive = (event: object) => {
    this.onmessage?.({ data: JSON.stringify(event) });
  };

  /** The connection drops with no close frame. */
  drop = () => {
    this.readyState = WS_CLOSED;
    this.onclose?.({ code: 1006 });
  };

  authFrame = () => this.sent[0] as Record<string, unknown>;
}

const base64Url = (value: object) =>
  Buffer.from(JSON.stringify(value)).toString('base64url');

const tokenFor = (userId: string, variant = 0) =>
  [
    base64Url({ alg: 'HS256', typ: 'JWT' }),
    base64Url({ user_id: userId, variant }),
    'signature',
  ].join('.');

/** Lets the socket's promises and timers that are due run. */
const flush = () => vi.advanceTimersByTimeAsync(0);

/** Waits for the socket to dial, which it does once it holds a token. */
const nextSocket = async () => {
  const count = FakeWebSocket.instances.length;
  await vi.waitFor(async () => {
    await flush();
    expect(FakeWebSocket.instances.length).toBeGreaterThan(count);
  });
  return FakeWebSocket.latest();
};

/** Advances time until the socket dials again after a drop. */
const redial = async () => {
  const count = FakeWebSocket.instances.length;
  for (let i = 0; i < 100 && FakeWebSocket.instances.length === count; i++) {
    await vi.advanceTimersByTimeAsync(100);
  }
  expect(FakeWebSocket.instances.length).toBeGreaterThan(count);
  return FakeWebSocket.latest();
};

describe('StreamClient over the coordinator socket', () => {
  let client: StreamClient;
  let events: StreamVideoEvent[];
  let requests: InternalAxiosRequestConfig[];
  let provider: ReturnType<typeof vi.fn<() => Promise<string>>>;

  const connectionEvents = () =>
    events
      .filter(
        (e) =>
          e.type === 'connection.changed' || e.type === 'connection.recovered',
      )
      .map((e) =>
        e.type === 'connection.changed' ? `changed:${e.online}` : e.type,
      );

  const request = () => client.doAxiosRequest('get', '/api/v2/video/calls');

  const connect = async (connectionId = 'conn-1') => {
    const connected = client.connectUser({ id: 'jane' }, provider);
    (await nextSocket()).accept(connectionId);
    return connected;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    FakeWebSocket.instances = [];
    events = [];
    requests = [];
    let variant = 0;
    provider = vi.fn(async () => tokenFor('jane', variant++));
    vi.stubGlobal('WebSocket', FakeWebSocket);
    client = new StreamClient('key', {
      baseURL: 'https://video.example.com',
    });
    vi.spyOn(client.logger, 'warn').mockImplementation(() => {});
    vi.spyOn(client.logger, 'info').mockImplementation(() => {});
    client.on('all', (event) => {
      events.push(event);
    });
    client.axiosInstance.defaults.adapter = async (config) => {
      requests.push(config);
      return { status: 200, statusText: 'OK', data: {}, headers: {}, config };
    };
  });

  afterEach(async () => {
    await client.disconnectUser(0);
    vi.useRealTimers();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it('connects with the auth frame and resolves with connection.ok', async () => {
    const connected = await connect();

    expect(connected).toMatchObject({ connection_id: 'conn-1' });
    const ws = FakeWebSocket.latest();
    const url = new URL(ws.url);
    expect(url.origin + url.pathname).toBe(
      'wss://video.example.com/api/v2/connect',
    );
    expect(url.searchParams.get('api_key')).toBe('key');
    expect(url.searchParams.get('stream-auth-type')).toBe('jwt');
    expect(url.searchParams.get('X-Stream-Client')).toBe(client.getUserAgent());
    expect(ws.authFrame()).toEqual({
      token: tokenFor('jane', 0),
      products: ['video'],
      user_details: { id: 'jane' },
    });
    expect(client._getConnectionID()).toBe('conn-1');
    expect(connectionEvents()).toEqual(['changed:true']);
  });

  it('dispatches coordinator events to listeners', async () => {
    await connect();
    const listener = vi.fn();
    client.on('call.created', listener);

    FakeWebSocket.latest().receive({ type: 'call.created', call_cid: 'a:b' });

    expect(listener).toHaveBeenCalledWith(
      expect.objectContaining({ type: 'call.created', call_cid: 'a:b' }),
    );
  });

  it('reports a connection that came back as changed and recovered', async () => {
    await connect();

    FakeWebSocket.latest().drop();
    (await redial()).accept('conn-2');

    expect(client._getConnectionID()).toBe('conn-2');
    expect(connectionEvents()).toEqual([
      'changed:true',
      'changed:true',
      'connection.recovered',
    ]);
  });

  it('reports a connection that stays down as offline after 5 s', async () => {
    await connect();

    FakeWebSocket.latest().drop();
    await vi.advanceTimersByTimeAsync(4_900);
    expect(connectionEvents()).toEqual(['changed:true']);

    await vi.advanceTimersByTimeAsync(200);
    expect(connectionEvents()).toEqual(['changed:true', 'changed:false']);
  });

  it('holds while the device is offline and dials once it is back', async () => {
    await connect();
    const ws = FakeWebSocket.latest();
    ws.answersHealthChecks = false;

    client.network.setStatus(false);

    // the probe finds the connection dead
    await vi.advanceTimersByTimeAsync(2_100);
    expect(client.socket?.state.getLatestValue().kind).toBe('offline');
    expect(connectionEvents()).toEqual(['changed:true', 'changed:false']);

    await vi.advanceTimersByTimeAsync(30_000);
    expect(FakeWebSocket.instances).toHaveLength(1);

    client.network.setStatus(true);
    (await redial()).accept('conn-2');
    expect(connectionEvents()).toEqual([
      'changed:true',
      'changed:false',
      'changed:true',
      'connection.recovered',
    ]);
  });

  it('keeps a connection that still answers when the device says offline', async () => {
    await connect();

    client.network.setStatus(false);
    await vi.advanceTimersByTimeAsync(2_100);

    expect(client.socket?.state.getLatestValue().kind).toBe('connected');
    expect(connectionEvents()).toEqual(['changed:true']);
  });

  it('keeps requests tied to the connection while it redials', async () => {
    expect(client._hasConnectionID()).toBe(false);
    await connect();
    expect(client._hasConnectionID()).toBe(true);

    FakeWebSocket.latest().drop();
    expect(client._getConnectionID()).toBeUndefined();
    expect(client._hasConnectionID()).toBe(true);

    await client.closeConnection(0);
    expect(client._hasConnectionID()).toBe(false);
  });

  it('answers probeConnection over the socket', async () => {
    await expect(client.probeConnection()).resolves.toBe(false);
    await connect();

    const probed = client.probeConnection();
    await flush();
    await expect(probed).resolves.toBe(true);
  });

  describe('requests', () => {
    it('carry the id of the live connection', async () => {
      await connect();

      await request();

      expect(requests[0].params.connection_id).toBe('conn-1');
    });

    it('wait for the connection to come back', async () => {
      await connect();
      FakeWebSocket.latest().drop();

      const sent = request();
      await flush();
      expect(requests).toHaveLength(0);

      (await redial()).accept('conn-2');
      await sent;
      expect(requests[0].params.connection_id).toBe('conn-2');
    });

    it('give up when the connection does not come back in time', async () => {
      await connect();
      FakeWebSocket.latest().drop();

      const sent = request();
      const failed = expect(sent).rejects.toMatchObject({
        kind: 'handshake-timeout',
      });
      await vi.advanceTimersByTimeAsync(15_000);
      await failed;
      expect(requests).toHaveLength(0);
    });

    it('go without a connection id before connectUser and after closeConnection', async () => {
      await request();
      expect(requests[0].params.connection_id).toBeUndefined();

      await connect();
      await client.closeConnection(0);
      await request();
      expect(requests[1].params.connection_id).toBeUndefined();
    });

    it('refresh a token the API refused and the socket dials with the new one', async () => {
      await connect();
      let refused = false;
      client.axiosInstance.defaults.adapter = async (config) => {
        requests.push(config);
        if (!refused) {
          refused = true;
          return Promise.reject({
            response: {
              status: 401,
              data: { code: KnownCodes.TOKEN_EXPIRED, message: 'expired' },
              headers: {},
            },
          });
        }
        return { status: 200, statusText: 'OK', data: {}, headers: {}, config };
      };

      await request();
      expect(provider).toHaveBeenCalledTimes(2);
      expect(requests.map((r) => r.headers.Authorization)).toEqual([
        tokenFor('jane', 0),
        tokenFor('jane', 1),
      ]);

      FakeWebSocket.latest().drop();
      const ws = await redial();
      ws.open();
      expect(ws.authFrame().token).toBe(tokenFor('jane', 1));
      expect(provider).toHaveBeenCalledTimes(2);
    });
  });

  it('stops retrying a refused request when the user disconnects meanwhile', async () => {
    await connect();
    client.axiosInstance.defaults.adapter = async (config) => {
      requests.push(config);
      return Promise.reject({
        response: {
          status: 401,
          data: { code: KnownCodes.TOKEN_EXPIRED, message: 'expired' },
          headers: {},
        },
      });
    };
    vi.spyOn(client.logger, 'error').mockImplementation(() => {});

    const sent = request();
    const failed = expect(sent).rejects.toThrow(
      'The user was disconnected before the request was retried',
    );
    // the second refusal waits before it retries
    await vi.waitUntil(() => requests.length === 2);
    await client.disconnectUser(0);
    await vi.runAllTimersAsync();
    await failed;
    expect(requests).toHaveLength(2);
  });

  it('does not retry a refused request for a user who connected during the refresh', async () => {
    let releaseRefresh: (token: string) => void = () => {};
    provider.mockImplementationOnce(async () => tokenFor('jane', 0));
    provider.mockImplementationOnce(
      () => new Promise<string>((resolve) => (releaseRefresh = resolve)),
    );
    await connect();
    client.axiosInstance.defaults.adapter = async (config) => {
      requests.push(config);
      return Promise.reject({
        response: {
          status: 401,
          data: { code: KnownCodes.TOKEN_EXPIRED, message: 'expired' },
          headers: {},
        },
      });
    };
    vi.spyOn(client.logger, 'error').mockImplementation(() => {});

    const sent = request();
    const failed = expect(sent).rejects.toThrow(
      'The user was disconnected before the request was retried',
    );
    await vi.waitUntil(() => provider.mock.calls.length === 2);

    await client.disconnectUser(0);
    const john = client.connectUser({ id: 'john' }, async () =>
      tokenFor('john'),
    );
    (await nextSocket()).accept('conn-john');
    await john;
    releaseRefresh(tokenFor('jane', 1));

    await failed;
    expect(requests).toHaveLength(1);
  });

  it('connects again with new credentials after the socket gave up on the token', async () => {
    await connect();
    FakeWebSocket.latest().drop();
    for (let i = 0; i < 3; i++) {
      (await redial()).refuse(KnownCodes.TOKEN_EXPIRED);
    }
    await flush();
    expect(client.socket?.state.getLatestValue().kind).toBe('closed');

    const again = client.connectUser({ id: 'jane' }, provider);
    (await nextSocket()).accept('conn-again');

    await expect(again).resolves.toMatchObject({ connection_id: 'conn-again' });
    expect(client._getConnectionID()).toBe('conn-again');
  });

  it('leaves a user who connects during disconnectUser alone', async () => {
    await connect();
    const leaving = client.disconnectUser(1000);
    const john = client.connectUser({ id: 'john' }, async () =>
      tokenFor('john'),
    );
    (await nextSocket()).accept('conn-john');
    await john;
    await vi.advanceTimersByTimeAsync(1000);
    await leaving;

    expect(client.tokenManager?.token).toBe(tokenFor('john'));
    events = [];
    FakeWebSocket.latest().drop();
    (await redial()).accept('conn-john-2');
    expect(connectionEvents()).toEqual([
      'changed:true',
      'connection.recovered',
    ]);
  });

  it('marks connectUser failed for good when the socket gives up', async () => {
    const connected = client.connectUser({ id: 'jane' }, tokenFor('jane'));
    const rejected = connected.catch((err: Error) => err);
    (await nextSocket()).refuse(KnownCodes.TOKEN_EXPIRED);

    expect(isFinalConnectionError(await rejected)).toBe(true);
  });

  it('does not mark a connectUser timeout as final', async () => {
    client.defaultWSTimeout = 1000;
    const connected = client.connectUser({ id: 'jane' }, provider);
    const rejected = connected.catch((err: Error) => err);
    await nextSocket();
    await vi.advanceTimersByTimeAsync(1000);

    expect(isFinalConnectionError(await rejected)).toBe(false);
  });

  it('does not send a request for a user who signed in right after it started', async () => {
    await connect();

    const sent = client.doAxiosRequest('post', '/api/v2/video/calls', {
      by: 'jane',
    });
    const failed = expect(sent).rejects.toThrow(
      'The user was disconnected before the request was sent',
    );
    const leaving = client.disconnectUser(0);
    const john = client.connectUser({ id: 'john' }, async () =>
      tokenFor('john'),
    );
    await leaving;
    (await nextSocket()).accept('conn-john');
    await john;

    await failed;
    expect(requests).toHaveLength(0);
  });

  it('does not send a request for the next anonymous user', async () => {
    await client.connectAnonymousUser({ id: '!anon' }, tokenFor('!anon'));

    const sent = request();
    const failed = expect(sent).rejects.toThrow(
      'The user was disconnected before the request was sent',
    );
    await client.disconnectUser(0);
    await client.connectAnonymousUser({ id: '!anon' }, tokenFor('!anon', 1));

    await failed;
    expect(requests).toHaveLength(0);
  });

  it('leaves the next user alone when an abandoned sign-in fails', async () => {
    const jane = client.connectUser({ id: 'jane' }, provider);
    const janeFailed = jane.catch((err: Error) => err);
    await nextSocket();
    await client.disconnectUser(0);

    const john = client.connectUser({ id: 'john' }, async () =>
      tokenFor('john'),
    );
    (await nextSocket()).accept('conn-john');
    await john;
    await janeFailed;
    await flush();

    expect(client.userID).toBe('john');
    expect(client._getConnectionID()).toBe('conn-john');
  });

  it('rejects requests once the coordinator refused the connection for good', async () => {
    await connect();
    FakeWebSocket.latest().drop();
    for (let i = 0; i < 3; i++) {
      (await redial()).refuse(KnownCodes.TOKEN_EXPIRED);
    }
    await flush();

    await expect(request()).rejects.toThrow(/"code":40/);
    expect(requests).toHaveLength(0);
  });

  it('answers a repeated connectUser with the connection reopened by hand', async () => {
    await connect();
    await client.closeConnection();
    const reopened = client.openConnection();
    (await nextSocket()).accept('conn-2');
    await reopened;
    const sockets = FakeWebSocket.instances.length;

    await expect(
      client.connectUser({ id: 'jane' }, provider),
    ).resolves.toMatchObject({ connection_id: 'conn-2' });
    expect(FakeWebSocket.instances).toHaveLength(sockets);
    expect(client._getConnectionID()).toBe('conn-2');
  });

  it('answers a repeated connectUser with the connection it recovered', async () => {
    await connect();
    FakeWebSocket.latest().drop();
    (await redial()).accept('conn-2');

    await expect(
      client.connectUser({ id: 'jane' }, provider),
    ).resolves.toMatchObject({ connection_id: 'conn-2' });
  });

  it('refreshes a token the socket refused, for the requests too', async () => {
    await connect();
    FakeWebSocket.latest().drop();
    (await redial()).refuse(KnownCodes.TOKEN_EXPIRED);

    const ws = await redial();
    ws.open();
    expect(ws.authFrame().token).toBe(tokenFor('jane', 1));
    ws.accept('conn-3');

    await request();
    expect(requests[0].headers.Authorization).toBe(tokenFor('jane', 1));
    expect(provider).toHaveBeenCalledTimes(2);
  });

  it('gives up on a static token the socket refuses', async () => {
    const connected = client.connectUser({ id: 'jane' }, tokenFor('jane'));
    const rejected = expect(connected).rejects.toThrow(/"code":40/);

    (await nextSocket()).refuse(KnownCodes.TOKEN_EXPIRED);

    await rejected;
    await vi.advanceTimersByTimeAsync(30_000);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('connects again when connectUser is retried after a failure that kept the user', async () => {
    client = new StreamClient('key', {
      baseURL: 'https://video.example.com',
      persistUserOnConnectionFailure: true,
    });
    vi.spyOn(client.logger, 'warn').mockImplementation(() => {});
    vi.spyOn(client.logger, 'info').mockImplementation(() => {});

    const failed = client.connectUser({ id: 'jane' }, provider);
    const rejected = expect(failed).rejects.toThrow(/"code":43/);
    (await nextSocket()).refuse(43);
    await rejected;
    expect(client.userID).toBe('jane');

    const retried = client.connectUser({ id: 'jane' }, provider);
    (await nextSocket()).accept('conn-2');
    await expect(retried).resolves.toMatchObject({ connection_id: 'conn-2' });
    expect(client._getConnectionID()).toBe('conn-2');
  });

  it('rejects connectUser with the JSON summary of a refusal', async () => {
    const connected = client.connectUser({ id: 'jane' }, provider);
    const rejected = connected.catch((err: Error) => err);
    (await nextSocket()).refuse(43);

    const err = (await rejected) as Error;
    expect(JSON.parse(err.message)).toEqual({
      code: 43,
      StatusCode: 401,
      message: expect.stringContaining('refused 43'),
      isWSFailure: false,
    });
    expect(err.cause).toBeInstanceOf(CoordinatorSocketError);
    // persistUserOnConnectionFailure is off: the user is gone
    expect(client.userID).toBeUndefined();
    expect(client.socket).toBeUndefined();
  });

  it('rejects connectUser at once when the token provider fails', async () => {
    const failing = vi.fn(async (): Promise<string> => {
      throw new Error('no token for you');
    });

    await expect(client.connectUser({ id: 'jane' }, failing)).rejects.toThrow(
      /Call to tokenProvider failed with message: Error: no token for you/,
    );
  });

  it('rejects a token of another user', async () => {
    await expect(
      client.connectUser({ id: 'jane' }, tokenFor('john')),
    ).rejects.toThrow(/not matching with user.id/);
    expect(client.userID).toBeUndefined();
  });

  it('rejects a token provider that answers with the token of another user', async () => {
    const connected = client.connectUser({ id: 'jane' }, async () =>
      tokenFor('john'),
    );
    await expect(connected).rejects.toThrow(/not matching with user.id/);
    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(client.userID).toBeUndefined();
  });

  it('opens no socket for anonymous users', async () => {
    await client.connectAnonymousUser({ id: '!anon' }, undefined);
    await request();

    expect(FakeWebSocket.instances).toHaveLength(0);
    expect(requests[0].params.connection_id).toBeUndefined();
    expect(requests[0].headers['stream-auth-type']).toBe('anonymous');
  });

  it('closes and opens the connection again', async () => {
    await connect();
    await client.closeConnection(0);
    expect(client._hasConnectionID()).toBe(false);
    expect(connectionEvents()).toEqual(['changed:true']);

    const reopened = client.openConnection();
    (await nextSocket()).accept('conn-2');
    await reopened;
    expect(client._getConnectionID()).toBe('conn-2');
  });

  it('closes the socket quietly and forgets the token on disconnectUser', async () => {
    await connect();
    const ws = FakeWebSocket.latest();

    await client.disconnectUser(0);
    await vi.advanceTimersByTimeAsync(10_000);

    expect(ws.readyState).toBe(WS_CLOSED);
    expect(client.socket).toBeUndefined();
    expect(client.tokenManager).toBeUndefined();
    expect(connectionEvents()).toEqual(['changed:true']);
    expect(FakeWebSocket.instances).toHaveLength(1);
  });

  it('dials at once when a React Native app comes back to the foreground', async () => {
    const onForeground = new Set<() => void>();
    vi.stubGlobal('navigator', { product: 'ReactNative' });
    vi.stubGlobal('streamRNVideoSDK', {
      nativeEvents: {
        appForeground: {
          subscribe: (cb: () => void) => {
            onForeground.add(cb);
            return () => onForeground.delete(cb);
          },
        },
      },
    });
    await client.disconnectUser(0);
    client = new StreamClient('key', {
      baseURL: 'https://video.example.com',
    });
    vi.spyOn(client.logger, 'warn').mockImplementation(() => {});
    vi.spyOn(client.logger, 'info').mockImplementation(() => {});

    await connect();
    // several drops in a row: the next dial is seconds away
    FakeWebSocket.latest().drop();
    for (let i = 0; i < 4; i++) (await redial()).drop();
    const count = FakeWebSocket.instances.length;
    expect(onForeground.size).toBe(1);

    onForeground.forEach((cb) => cb());
    await vi.advanceTimersByTimeAsync(20);
    expect(FakeWebSocket.instances.length).toBe(count + 1);
  });
});

describe('toConnectionError', () => {
  it('summarizes a connection that closed', () => {
    const cause = new CoordinatorSocketError('closed', 'closed with 1006', {
      closeCode: 1006,
    });
    const timeout = new CoordinatorSocketError('handshake-timeout', 'late', {
      cause,
    });

    const err = toConnectionError(timeout);

    expect(JSON.parse(err.message)).toEqual({
      code: 1006,
      StatusCode: '',
      message: 'closed with 1006',
      isWSFailure: true,
    });
    expect(err.cause).toBe(timeout);
  });

  it('summarizes a timeout with nothing behind it', () => {
    const err = toConnectionError(
      new CoordinatorSocketError('handshake-timeout', 'not within 15000 ms'),
    );

    expect(JSON.parse(err.message)).toEqual({
      code: '',
      StatusCode: '',
      message: 'not within 15000 ms',
      isWSFailure: true,
    });
  });

  it('passes other errors through', () => {
    const other = new Error('other');
    expect(toConnectionError(other)).toBe(other);
  });
});
