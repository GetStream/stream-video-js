import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StreamSfuClient } from '../StreamSfuClient';
import { Dispatcher } from '../rtc';
import { StreamClient } from '../coordinator/connection/client';
import { getTimers } from '../timers';
import { getSdkInfo, setSdkInfo } from '../helpers/client-details';
import {
  ErrorCode,
  NoiseCancellationEngine,
  SdkType,
  WebsocketReconnectStrategy,
} from '../gen/video/sfu/models/models';
import { SfuJoinError } from '../errors';
import { FastReconnectRejectedError } from '../errors/FastReconnectRejectedError';
import { fromPartial } from '@total-typescript/shoehorn';
import type { JoinRequest } from '../gen/video/sfu/event/events';

/**
 * Minimal `WebSocket` stub used to drive `StreamSfuClient.close()` while the
 * underlying connection is still in `CONNECTING` state. The constructor
 * leaves `readyState = CONNECTING`; `close()` records the call and flips
 * to `CLOSED` so subsequent assertions can see what happened.
 */
class CapturingWebSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: CapturingWebSocket[] = [];

  readyState = CapturingWebSocket.CONNECTING;
  url: string;
  binaryType = 'blob';
  closeArgs: { code?: number; reason?: string } | undefined;
  private listeners = new Map<string, Set<(e: unknown) => void>>();

  constructor(url: string | URL) {
    this.url = typeof url === 'string' ? url : url.toString();
    CapturingWebSocket.instances.push(this);
  }

  addEventListener(event: string, listener: (e: unknown) => void) {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event)!.add(listener);
  }
  removeEventListener(event: string, listener: (e: unknown) => void) {
    this.listeners.get(event)?.delete(listener);
  }
  close(code?: number, reason?: string) {
    this.closeArgs = { code, reason };
    this.readyState = CapturingWebSocket.CLOSED;
  }
  /** Outbound frames are not inspected by any test. */
  send() {}
  /** Test helper: synchronously fire a registered event (e.g. `close`). */
  emit(event: string, payload: unknown) {
    this.listeners.get(event)?.forEach((listener) => listener(payload));
  }
}

const buildSfuClient = (onSignalClose?: (reason: string) => void) => {
  const dispatcher = new Dispatcher();
  const streamClient = new StreamClient('test-key');
  return new StreamSfuClient({
    dispatcher,
    sessionId: 'session-id-test',
    streamClient,
    cid: 'default:test',
    credentials: {
      server: {
        url: 'https://test.invalid',
        ws_endpoint: 'wss://test.invalid/ws',
        edge_name: 'sfu-test',
      },
      token: 'token',
      ice_servers: [],
    },
    tag: 'test',
    enableTracing: false,
    onSignalClose,
  });
};

describe('StreamSfuClient unhealthy watchdog timer source', () => {
  beforeEach(() => {
    CapturingWebSocket.instances = [];
    vi.stubGlobal('WebSocket', CapturingWebSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('arms the unhealthy watchdog on the worker timer, not the main-thread setInterval', () => {
    const sfuClient = buildSfuClient();
    const workerSetInterval = vi
      .spyOn(getTimers(), 'setInterval')
      .mockReturnValue(1 as unknown as number);
    const mainSetInterval = vi.spyOn(globalThis, 'setInterval');

    (
      sfuClient as unknown as { scheduleConnectionCheck: () => void }
    ).scheduleConnectionCheck();

    expect(workerSetInterval).toHaveBeenCalledTimes(1);
    expect(mainSetInterval).not.toHaveBeenCalled();

    sfuClient.close(1000, 'test cleanup');
  });
});

describe('StreamSfuClient unhealthy watchdog resilience', () => {
  beforeEach(() => {
    CapturingWebSocket.instances = [];
    vi.stubGlobal('WebSocket', CapturingWebSocket);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('re-arms the unhealthy watchdog after a check passes (not single-shot)', () => {
    vi.useFakeTimers();
    const sfuClient = buildSfuClient();
    const closeSpy = vi.spyOn(sfuClient, 'close').mockImplementation(() => {});
    const c = sfuClient as unknown as {
      lastMessageTimestamp?: number;
      unhealthyTimeoutInMs: number;
      scheduleConnectionCheck: () => void;
    };
    const window = c.unhealthyTimeoutInMs;

    c.lastMessageTimestamp = Date.now();
    c.scheduleConnectionCheck();

    // At exactly the threshold the connection is still healthy (strict `>`),
    // so no poll within the first window closes it. A single-shot watchdog
    // armed for the threshold would now be dead.
    vi.advanceTimersByTime(window);
    expect(closeSpy).not.toHaveBeenCalled();

    // No further messages arrive; the self-rescheduling watchdog keeps polling
    // and detects the connection as unhealthy on a later tick.
    vi.advanceTimersByTime(window);
    expect(closeSpy).toHaveBeenCalledWith(
      StreamSfuClient.ERROR_CONNECTION_UNHEALTHY,
      expect.stringContaining('unhealthy'),
    );
  });

  it('detects an unhealthy connection shortly after the threshold, not a full window later', () => {
    vi.useFakeTimers();
    const sfuClient = buildSfuClient();
    const closeSpy = vi.spyOn(sfuClient, 'close').mockImplementation(() => {});
    const c = sfuClient as unknown as {
      lastMessageTimestamp?: number;
      unhealthyTimeoutInMs: number;
      scheduleConnectionCheck: () => void;
    };
    const window = c.unhealthyTimeoutInMs;

    c.lastMessageTimestamp = Date.now();
    c.scheduleConnectionCheck();

    // healthy up to (and exactly at) the threshold
    vi.advanceTimersByTime(window);
    expect(closeSpy).not.toHaveBeenCalled();

    // the watchdog polls finer than the window, so silence is caught well
    // before a second full window elapses (the old period == window design
    // could take up to 2x the window to notice).
    vi.advanceTimersByTime(window / 2);
    expect(closeSpy).toHaveBeenCalledWith(
      StreamSfuClient.ERROR_CONNECTION_UNHEALTHY,
      expect.stringContaining('unhealthy'),
    );
  });
});

describe('StreamSfuClient.close()', () => {
  beforeEach(() => {
    CapturingWebSocket.instances = [];
    vi.stubGlobal('WebSocket', CapturingWebSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('closes the WebSocket even when it is still in CONNECTING state', () => {
    const sfuClient = buildSfuClient();
    const ws = CapturingWebSocket.instances.at(-1)!;
    expect(ws.readyState).toBe(CapturingWebSocket.CONNECTING);

    sfuClient.close(1000, 'tearing down');

    expect(ws.closeArgs).toBeDefined();
    expect(ws.closeArgs?.code).toBe(1000);
    expect(ws.readyState).toBe(CapturingWebSocket.CLOSED);
  });

  it('rejects a pending joinResponseTask on close so awaiters do not hang', async () => {
    const sfuClient = buildSfuClient();
    const joinTask = sfuClient.joinTask;

    sfuClient.close(1000, 'aborting');

    await expect(joinTask).rejects.toThrow(/SFU client disposed/);
  });

  it('does not blow up when the WebSocket is already CLOSED', () => {
    const sfuClient = buildSfuClient();
    const ws = CapturingWebSocket.instances.at(-1)!;
    ws.readyState = CapturingWebSocket.CLOSED;

    expect(() => sfuClient.close(1000, 'noop')).not.toThrow();
    // close() should not be called twice
    expect(ws.closeArgs).toBeUndefined();
  });

  it('leaveAndClose returns within ~grace period when the SFU is silent (no hang)', async () => {
    const sfuClient = buildSfuClient();
    vi.spyOn(
      sfuClient as unknown as {
        notifyLeave: (reason: string) => Promise<void>;
      },
      'notifyLeave',
    ).mockResolvedValue(undefined);

    // joinResponseTask stays pending forever — verify leaveAndClose still returns.
    const start = Date.now();
    await Promise.race([
      sfuClient.leaveAndClose('silent-sfu'),
      new Promise((_, reject) =>
        setTimeout(
          () => reject(new Error('leaveAndClose hung past 2x grace')),
          StreamSfuClient.LEAVE_NOTIFY_GRACE_MS * 2,
        ),
      ),
    ]);
    const elapsed = Date.now() - start;
    expect(elapsed).toBeLessThan(StreamSfuClient.LEAVE_NOTIFY_GRACE_MS * 2);
  });

  it('close() does NOT produce an unhandled rejection when nobody awaits joinTask', async () => {
    // Capture unhandledrejection events that fire during this test. Without
    // the safe-catch attached to `joinResponseTask.promise`, dispose-time
    // reject would surface here.
    const unhandled: PromiseRejectionEvent[] = [];
    const onUnhandled = (e: PromiseRejectionEvent) => {
      unhandled.push(e);
      // mark as handled so it doesn't crash the test runner
      e.preventDefault?.();
    };
    if (typeof window !== 'undefined') {
      window.addEventListener('unhandledrejection', onUnhandled);
    }
    // Node-side fallback so the test passes regardless of test environment.
    const onProcessUnhandled = (reason: unknown) => {
      unhandled.push({ reason } as unknown as PromiseRejectionEvent);
    };
    process.on('unhandledRejection', onProcessUnhandled);

    try {
      const sfuClient = buildSfuClient();
      // Intentionally do NOT touch joinTask anywhere — no .catch, no await.
      sfuClient.close(1000, 'aborting before any join');

      // give microtasks + a tick for any unhandledrejection event to fire
      await new Promise((r) => setTimeout(r, 50));
      expect(unhandled).toHaveLength(0);
    } finally {
      if (typeof window !== 'undefined') {
        window.removeEventListener('unhandledrejection', onUnhandled);
      }
      process.off('unhandledRejection', onProcessUnhandled);
    }
  });
});

describe('StreamSfuClient signal-close revival', () => {
  beforeEach(() => {
    CapturingWebSocket.instances = [];
    vi.stubGlobal('WebSocket', CapturingWebSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  it('drives revival immediately on an unhealthy close, without waiting for the onclose event', () => {
    const onSignalClose = vi.fn();
    const sfuClient = buildSfuClient(onSignalClose);

    // A wedged socket may fire `onclose` only after the OS TCP timeout. The
    // health watchdog closes with ERROR_CONNECTION_UNHEALTHY; revival must
    // start now, not when (or if) the transport `close` event arrives.
    sfuClient.close(
      StreamSfuClient.ERROR_CONNECTION_UNHEALTHY,
      'SFU connection unhealthy',
    );

    expect(onSignalClose).toHaveBeenCalledTimes(1);
  });

  it('notifies revival only once when the late onclose event follows an unhealthy close', () => {
    const onSignalClose = vi.fn();
    const sfuClient = buildSfuClient(onSignalClose);
    const ws = CapturingWebSocket.instances.at(-1)!;

    // watchdog closes the dead socket (revival triggered proactively)...
    sfuClient.close(
      StreamSfuClient.ERROR_CONNECTION_UNHEALTHY,
      'SFU connection unhealthy',
    );
    // ...then the OS finally surfaces the wedged socket's `close` event.
    ws.emit('close', { code: 1006, reason: '' });

    expect(onSignalClose).toHaveBeenCalledTimes(1);
  });

  it('notifies revival when only the onclose event fires (server-initiated close)', () => {
    const onSignalClose = vi.fn();
    buildSfuClient(onSignalClose);
    const ws = CapturingWebSocket.instances.at(-1)!;

    ws.emit('close', { code: 1006, reason: '' });

    expect(onSignalClose).toHaveBeenCalledTimes(1);
  });
});

describe('StreamSfuClient.leaveAndClose()', () => {
  beforeEach(() => {
    CapturingWebSocket.instances = [];
    vi.stubGlobal('WebSocket', CapturingWebSocket);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.clearAllMocks();
  });

  type JoinResponseTaskHandle = {
    joinResponseTask: {
      resolve: (v: unknown) => void;
      reject: (err: unknown) => void;
    };
  };

  it('notifies the SFU when joinResponseTask is already resolved', async () => {
    const sfuClient = buildSfuClient();
    (sfuClient as unknown as JoinResponseTaskHandle).joinResponseTask.resolve(
      {},
    );
    const notifyLeaveSpy = vi
      .spyOn(
        sfuClient as unknown as {
          notifyLeave: (reason: string) => Promise<void>;
        },
        'notifyLeave',
      )
      .mockResolvedValue(undefined);

    await sfuClient.leaveAndClose('user-leaving');

    expect(notifyLeaveSpy).toHaveBeenCalledWith('user-leaving');
  });

  it('waits for an in-flight join and notifies the SFU when it resolves within the grace period', async () => {
    const sfuClient = buildSfuClient();
    const notifyLeaveSpy = vi
      .spyOn(
        sfuClient as unknown as {
          notifyLeave: (reason: string) => Promise<void>;
        },
        'notifyLeave',
      )
      .mockResolvedValue(undefined);

    vi.useFakeTimers();
    const leavePromise = sfuClient.leaveAndClose('user-leaving');

    // simulate the SFU sending JoinResponse 50 ms in (well within the grace window)
    await vi.advanceTimersByTimeAsync(50);
    (sfuClient as unknown as JoinResponseTaskHandle).joinResponseTask.resolve(
      {},
    );
    // flush remaining timers (the losing race branch and any microtasks)
    await vi.runAllTimersAsync();
    await leavePromise;

    expect(notifyLeaveSpy).toHaveBeenCalledWith('user-leaving');
  });

  it('skips notifyLeave when the join does not complete within the grace period', async () => {
    const sfuClient = buildSfuClient();
    const notifyLeaveSpy = vi
      .spyOn(
        sfuClient as unknown as {
          notifyLeave: (reason: string) => Promise<void>;
        },
        'notifyLeave',
      )
      .mockResolvedValue(undefined);

    vi.useFakeTimers();
    const leavePromise = sfuClient.leaveAndClose('silent-sfu');
    // run past the grace window — the task is never resolved
    await vi.advanceTimersByTimeAsync(
      StreamSfuClient.LEAVE_NOTIFY_GRACE_MS + 50,
    );
    await leavePromise;

    expect(notifyLeaveSpy).not.toHaveBeenCalled();
  });

  it('skips notifyLeave when joinResponseTask rejects within the grace period', async () => {
    const sfuClient = buildSfuClient();
    const notifyLeaveSpy = vi
      .spyOn(
        sfuClient as unknown as {
          notifyLeave: (reason: string) => Promise<void>;
        },
        'notifyLeave',
      )
      .mockResolvedValue(undefined);

    vi.useFakeTimers();
    const leavePromise = sfuClient.leaveAndClose('rejected');
    await vi.advanceTimersByTimeAsync(20);
    (sfuClient as unknown as JoinResponseTaskHandle).joinResponseTask.reject(
      new Error('SFU went away'),
    );
    await vi.runAllTimersAsync();
    await leavePromise;

    expect(notifyLeaveSpy).not.toHaveBeenCalled();
  });
});

describe('StreamSfuClient RPC headers', () => {
  beforeEach(() => {
    CapturingWebSocket.instances = [];
    vi.stubGlobal('WebSocket', CapturingWebSocket);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('identifies the SDK and its version in every RPC request', async () => {
    const sdkInfo = getSdkInfo();
    setSdkInfo({
      type: SdkType.REACT,
      major: '1',
      minor: '2',
      patch: '3',
    });
    const fetchMock = vi
      .fn()
      .mockResolvedValue(
        new Response('{}', { headers: { 'content-type': 'application/json' } }),
      );
    vi.stubGlobal('fetch', fetchMock);

    try {
      const sfuClient = buildSfuClient();
      (
        sfuClient as unknown as {
          joinResponseTask: { resolve: (v: unknown) => void };
        }
      ).joinResponseTask.resolve({});

      await sfuClient.startNoiseCancellation({
        engine: NoiseCancellationEngine.STREAM,
        model: 'tiny',
      });

      const [, init] = fetchMock.mock.calls[0];
      expect(new Headers(init.headers).get('x-stream-client')).toBe(
        'stream-video-react-v1.2.3',
      );
    } finally {
      setSdkInfo(sdkInfo!);
    }
  });
});

describe('StreamSfuClient fast reconnect rejected by the SFU', () => {
  const participantNotFound = () => ({
    eventPayload: {
      oneofKind: 'error' as const,
      error: {
        error: {
          code: ErrorCode.PARTICIPANT_NOT_FOUND,
          message: 'participant not found',
          shouldRetry: false,
        },
        reconnectStrategy: WebsocketReconnectStrategy.REJOIN,
      },
    },
  });

  /**
   * Starts a join, opens the socket so the join request goes out and the
   * join listeners are registered, and reports the join's settlement.
   */
  const startJoin = async (fastReconnect: boolean) => {
    const dispatcher = new Dispatcher();
    const sfuClient = new StreamSfuClient({
      dispatcher,
      sessionId: 'session-id-test',
      streamClient: new StreamClient('test-key'),
      cid: 'default:test',
      credentials: {
        server: {
          url: 'https://test.invalid',
          ws_endpoint: 'wss://test.invalid/ws',
          edge_name: 'sfu-test',
        },
        token: 'token',
        ice_servers: [],
      },
      tag: 'test',
      enableTracing: false,
    });
    let settled: 'pending' | 'resolved' | 'rejected' = 'pending';
    const join = sfuClient.join(fromPartial<JoinRequest>({ fastReconnect }));
    join.then(
      () => (settled = 'resolved'),
      () => (settled = 'rejected'),
    );
    const ws = CapturingWebSocket.instances.at(-1)!;
    ws.readyState = CapturingWebSocket.OPEN;
    ws.emit('open', {});
    await vi.advanceTimersByTimeAsync(0);
    return { dispatcher, sfuClient, join, settled: () => settled };
  };

  beforeEach(() => {
    vi.useFakeTimers();
    CapturingWebSocket.instances = [];
    vi.stubGlobal('WebSocket', CapturingWebSocket);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('rejects a fast-reconnect join on PARTICIPANT_NOT_FOUND', async () => {
    const { dispatcher, sfuClient, join } = await startJoin(true);

    dispatcher.dispatch(participantNotFound(), 'test');

    await expect(join).rejects.toBeInstanceOf(FastReconnectRejectedError);
    sfuClient.close(1000, 'cleanup');
  });

  it('leaves a regular join pending on PARTICIPANT_NOT_FOUND', async () => {
    const { dispatcher, sfuClient, join, settled } = await startJoin(false);

    dispatcher.dispatch(participantNotFound(), 'test');
    await vi.advanceTimersByTimeAsync(0);

    expect(settled()).toBe('pending');
    sfuClient.close(1000, 'cleanup');
    await expect(join).rejects.toThrow(/SFU client disposed/);
  });
});

describe('StreamSfuClient.probe()', () => {
  const healthCheckResponse = () => ({
    eventPayload: {
      oneofKind: 'healthCheckResponse' as const,
      healthCheckResponse: {},
    },
  });

  /**
   * Builds a joined client over an open socket. `onPing` runs for every
   * health check the client sends.
   */
  const setup = async (onPing: (respond: () => void) => void) => {
    const sfuClient = buildSfuClient();
    const dispatcher = sfuClient['dispatcher'];
    sfuClient['joinResponseTask'].resolve(fromPartial({}));
    const ws = CapturingWebSocket.instances.at(-1)!;
    ws.readyState = CapturingWebSocket.OPEN;
    ws.emit('open', {});
    await vi.advanceTimersByTimeAsync(0);
    const respond = () => dispatcher.dispatch(healthCheckResponse(), 'test');
    const send = vi.spyOn(ws, 'send').mockImplementation(() => {
      onPing(respond);
    });
    return { sfuClient, send };
  };

  beforeEach(() => {
    vi.useFakeTimers();
    CapturingWebSocket.instances = [];
    vi.stubGlobal('WebSocket', CapturingWebSocket);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('passes once every health check is answered, one after another', async () => {
    const { sfuClient, send } = await setup((respond) => respond());

    await expect(sfuClient.probe(2, 1500)).resolves.toBe(true);
    expect(send).toHaveBeenCalledTimes(2);
    sfuClient.close(1000, 'cleanup');
  });

  it('fails when the SFU does not answer within the budget', async () => {
    const { sfuClient } = await setup(() => {});

    const probe = sfuClient.probe(2, 1500);
    await vi.advanceTimersByTimeAsync(1500);

    await expect(probe).resolves.toBe(false);
    sfuClient.close(1000, 'cleanup');
  });

  it('does not count a response that was already queued as a round trip', async () => {
    let pings = 0;
    const { sfuClient } = await setup((respond) => {
      pings++;
      // the first ping meets a stale response plus its own, later pings
      // go unanswered
      if (pings === 1) {
        respond();
        respond();
      }
    });

    const probe = sfuClient.probe(2, 1500);
    await vi.advanceTimersByTimeAsync(1500);

    await expect(probe).resolves.toBe(false);
    sfuClient.close(1000, 'cleanup');
  });

  it('fails right away when the client is closed mid-probe', async () => {
    const { sfuClient } = await setup(() => {});

    const probe = sfuClient.probe(2, 1500);
    await vi.advanceTimersByTimeAsync(0);
    sfuClient.close(1000, 'cleanup');

    await expect(probe).resolves.toBe(false);
  });
});

describe('StreamSfuClient.join immediate error rejection', () => {
  beforeEach(() => {
    CapturingWebSocket.instances = [];
    vi.stubGlobal('WebSocket', CapturingWebSocket);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([
    {
      label: 'PARTICIPANT_NOT_FOUND with REJOIN strategy on fast reconnect',
      fastReconnect: true,
      expectedError: FastReconnectRejectedError,
      event: {
        error: {
          code: ErrorCode.PARTICIPANT_NOT_FOUND,
          message: 'participant not found',
        },
        reconnectStrategy: WebsocketReconnectStrategy.REJOIN,
      },
    },
    {
      label: 'REJOIN strategy without specific error code on fast reconnect',
      fastReconnect: true,
      expectedError: FastReconnectRejectedError,
      event: {
        error: {
          code: ErrorCode.UNSPECIFIED,
          message: 'must rejoin',
        },
        reconnectStrategy: WebsocketReconnectStrategy.REJOIN,
      },
    },
    {
      label: 'DISCONNECT strategy',
      fastReconnect: false,
      expectedError: SfuJoinError,
      event: {
        error: {
          code: ErrorCode.UNSPECIFIED,
          message: 'call ended',
        },
        reconnectStrategy: WebsocketReconnectStrategy.DISCONNECT,
      },
    },
  ])(
    'rejects join() immediately on $label instead of timing out',
    async ({ fastReconnect, expectedError, event }) => {
      vi.useFakeTimers();
      const dispatcher = new Dispatcher();
      const streamClient = new StreamClient('test-key');
      const sfuClient = new StreamSfuClient({
        dispatcher,
        sessionId: 'session-id-test',
        streamClient,
        cid: 'default:test',
        credentials: {
          server: {
            url: 'https://test.invalid',
            ws_endpoint: 'wss://test.invalid/ws',
            edge_name: 'sfu-test',
          },
          token: 'token',
          ice_servers: [],
        },
        tag: 'test-join',
        enableTracing: false,
      });
      const sendSpy = vi.spyOn(sfuClient, 'send').mockResolvedValue(undefined);

      const joinPromise = sfuClient.join({
        publisherSdp: '',
        subscriberSdp: '',
        fastReconnect,
        reconnectDetails: undefined,
      } as never);

      // Simulate the underlying WebSocket opening so join() finishes awaiting
      // signalReady and registers its dispatcher listeners.
      const ws = CapturingWebSocket.instances.at(-1)!;
      ws.readyState = CapturingWebSocket.OPEN;
      ws.emit('open', {});
      await vi.waitFor(() => expect(sendSpy).toHaveBeenCalledTimes(1));

      dispatcher.dispatch(
        {
          eventPayload: {
            oneofKind: 'error',
            error: event,
          },
        },
        'test-join',
      );

      await expect(joinPromise).rejects.toBeInstanceOf(expectedError);
      // Verify it rejected immediately without needing to advance past joinResponseTimeout
      expect(vi.getTimerCount()).toBe(0);
    },
  );
});

describe('StreamSfuClient WebSocket timeout cleanup and offer buffering', () => {
  beforeEach(() => {
    CapturingWebSocket.instances = [];
    vi.stubGlobal('WebSocket', CapturingWebSocket);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('closes the WebSocket and detaches listeners when signalReady hits joinResponseTimeout', async () => {
    vi.useFakeTimers();
    const onSignalClose = vi.fn();
    const sfuClient = buildSfuClient(onSignalClose);
    const ws = CapturingWebSocket.instances.at(-1)!;
    expect(ws.readyState).toBe(CapturingWebSocket.CONNECTING);

    const readyPromise = (
      sfuClient as unknown as { signalReady: () => Promise<WebSocket> }
    ).signalReady();
    const rejection =
      expect(readyPromise).rejects.toThrow(/failed to open after/);

    await vi.advanceTimersByTimeAsync(5000);
    await rejection;

    expect(ws.closeArgs?.code).toBe(StreamSfuClient.JOIN_FAILED);
    expect(ws.readyState).toBe(CapturingWebSocket.CLOSED);

    // Late close/open events on the timed-out socket must not fire onSignalClose
    ws.emit('close', { code: 1006, reason: 'late close' });
    expect(onSignalClose).not.toHaveBeenCalled();
  });

  it('buffers an early subscriberOffer until consumePendingSubscriberOffer is called', () => {
    const dispatcher = new Dispatcher();
    const streamClient = new StreamClient('test-key');
    const sfuClient = new StreamSfuClient({
      dispatcher,
      sessionId: 'session-id-offer',
      streamClient,
      cid: 'default:test',
      credentials: {
        server: {
          url: 'https://test.invalid',
          ws_endpoint: 'wss://test.invalid/ws',
          edge_name: 'sfu-test',
        },
        token: 'token',
        ice_servers: [],
      },
      tag: 'offer-tag',
      enableTracing: false,
      deferWebSocket: true,
    });

    const offer = {
      sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n',
      negotiationId: 42,
      iceRestart: false,
    };
    dispatcher.dispatch(
      {
        eventPayload: {
          oneofKind: 'subscriberOffer',
          subscriberOffer: offer,
        },
      },
      'offer-tag',
    );

    expect(sfuClient.consumePendingSubscriberOffer()).toEqual(offer);
    // Consuming a second time returns undefined and future offers are no longer buffered
    expect(sfuClient.consumePendingSubscriberOffer()).toBeUndefined();
    dispatcher.dispatch(
      {
        eventPayload: {
          oneofKind: 'subscriberOffer',
          subscriberOffer: { ...offer, negotiationId: 43 },
        },
      },
      'offer-tag',
    );
    expect(sfuClient.consumePendingSubscriberOffer()).toBeUndefined();

    sfuClient.close(1000, 'cleanup');
  });
});
