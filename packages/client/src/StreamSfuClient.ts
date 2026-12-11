import {
  FastJoinServerClient,
  SignalServerClient,
} from './gen/video/sfu/signal_rpc/signal.client';
import {
  createFastJoinClient,
  createSignalClient,
  retryable,
  withHeaders,
  withRequestLogger,
  withRequestTracer,
  withTimeout,
} from './rpc';
import {
  createWebSocketSignalChannel,
  Dispatcher,
  IceTrickleBuffer,
  SfuEventKinds,
} from './rtc';
import {
  JoinRequest,
  JoinResponse,
  SfuRequest,
  SubscriberOffer,
} from './gen/video/sfu/event/events';
import {
  FastJoinRequest,
  FastJoinResponse,
  ICERestartRequest,
  SendAnswerRequest,
  SendStatsRequest,
  SetPublisherRequest,
  StartNoiseCancellationRequest,
  StopNoiseCancellationRequest,
  TrackMuteState,
  TrackSubscriptionDetails,
} from './gen/video/sfu/signal_rpc/signal';
import {
  ErrorCode,
  ICETrickle,
  WebsocketReconnectStrategy,
} from './gen/video/sfu/models/models';
import { StreamClient } from './coordinator/connection/client';
import { generateUUIDv4, sleep } from './coordinator/connection/utils';
import { Credentials } from './gen/coordinator';
import { ScopedLogger, videoLoggerSystem } from './logger';
import {
  makeSafePromise,
  PromiseWithResolvers,
  promiseWithResolvers,
  SafePromise,
} from './helpers/promise';
import { withoutConcurrency } from './helpers/concurrency';
import { getTimers } from './timers';
import { getSdkInfo } from './helpers/client-details';
import { getStreamClientId, Tracer, TraceSlice } from './stats';
import { SfuJoinError, SfuTimeoutError } from './errors';
import { FastReconnectRejectedError } from './errors/FastReconnectRejectedError';

export type StreamSfuClientConstructor = {
  /**
   * The event dispatcher instance to use.
   */
  dispatcher: Dispatcher;

  /**
   * The credentials to use for the connection.
   */
  credentials: Credentials;

  /**
   * The `cid` (call ID) to use for the connection.
   */
  cid: string;

  /**
   * `sessionId` to use for the connection.
   */
  sessionId?: string;

  /**
   * A log tag to use for logging. Useful for debugging multiple instances.
   */
  tag: string;

  /**
   * The timeout in milliseconds for waiting for the `joinResponse`.
   * Defaults to 5000ms.
   */
  joinResponseTimeout?: number;

  /**
   * The request timeout in milliseconds for RPC requests.
   * Defaults to 5000ms.
   */
  rpcRequestTimeout?: number;

  /**
   * Callback for when the WebSocket connection is closed.
   */
  onSignalClose?: (reason: string) => void;

  /**
   * The StreamClient instance to use for the connection.
   */
  streamClient: StreamClient;

  /**
   * Flag to enable tracing.
   */
  enableTracing: boolean;

  /**
   * When true, defer opening the signaling WebSocket until `attachFastJoin()`
   * or `join()` is called so the fast-join HTTP RPCs don't contend with a
   * concurrent WebSocket TCP/TLS handshake on lossy links.
   */
  deferWebSocket?: boolean;
};

type SfuWebSocketParams = {
  attempt: string; // the reconnect attempt, start with 0
  user_id: string;
  api_key: string;
  user_session_id: string;
  cid: string;
};

/**
 * Creates a fresh `joinResponseTask` with a no-op rejection handler attached
 * to the underlying promise. The handler marks the rejection path as handled
 * so a teardown-time reject (e.g., from `close()` during disposal) does not
 * surface as an `UnhandledPromiseRejection`. Explicit awaiters of
 * `StreamSfuClient.joinTask` still observe the rejection through their own
 * `then`/`catch` chain. `.catch()` returns a new promise; the original is
 * unchanged.
 */
const makeJoinResponseTask = (): PromiseWithResolvers<JoinResponse> => {
  const task = promiseWithResolvers<JoinResponse>();
  task.promise.catch(() => {}); // see the comment above
  return task;
};

/**
 * The client used for exchanging information with the SFU.
 */
export class StreamSfuClient {
  /**
   * A buffer for ICE Candidates that are received before
   * the Publisher and Subscriber Peer Connections are ready to handle them.
   */
  readonly iceTrickleBuffer = new IceTrickleBuffer();

  /**
   * The `sessionId` of the currently connected participant.
   */
  readonly sessionId: string;

  /**
   * The `edgeName` representing the edge the client is connected to.
   */
  readonly edgeName: string;

  /**
   * Holds the current WebSocket connection to the SFU.
   */
  private signalWs?: WebSocket;

  /**
   * Promise that resolves when the WebSocket connection is ready (open).
   */
  private signalReady?: SafePromise<WebSocket>;
  private readonly wsParams: SfuWebSocketParams;
  private readonly deferWebSocket: boolean;
  private fastJoinAttached = false;

  /**
   * Flag to indicate if the client is in the process of leaving the call.
   * This is set to `true` when the user initiates the leave process.
   */
  isLeaving = false;

  /**
   * Flag to indicate if the client is in the process of clean closing the connection.
   * When set to `true`, the client will not attempt to reconnect
   * and will close the WebSocket connection gracefully.
   * Otherwise, it will close the connection with an error code and
   * trigger a reconnection attempt.
   */
  isClosingClean = false;

  /**
   * One-shot latch guarding `onSignalClose`. The signal connection can be
   * detected as dead by more than one source (the health watchdog and the
   * WebSocket `close` event, which on a wedged socket can arrive seconds
   * apart). This ensures revival is triggered at most once per client.
   */
  private signalClosed = false;

  private readonly rpc: SignalServerClient;
  private readonly fastJoinRpc: FastJoinServerClient;

  /**
   * Set once a `FastJoin` request succeeded. The websocket then only carries
   * events, and the client doesn't trickle ICE candidates.
   */
  isFastJoined = false;

  private keepAliveInterval?: number;
  private connectionCheckInterval?: number;
  private migrateAwayTimeout?: NodeJS.Timeout;
  private attachTimeout?: NodeJS.Timeout;
  private attachUnsubscribe?: () => void;
  private fastJoinAttachTask = promiseWithResolvers<boolean>();
  private fastJoinAttachSettled = false;
  private readonly pingIntervalInMs = 5 * 1000;
  private readonly unhealthyTimeoutInMs = this.pingIntervalInMs * 2 + 2 * 1000;
  private readonly connectionCheckIntervalInMs = Math.round(
    this.unhealthyTimeoutInMs / 3,
  );
  private lastMessageTimestamp?: number;
  private readonly tracer?: Tracer;
  private readonly unsubscribeIceTrickle: () => void;
  private readonly unsubscribeSubscriberOffer: () => void;
  private pendingSubscriberOffer?: SubscriberOffer;
  private subscriberAttached = false;
  private readonly onSignalClose: ((reason: string) => void) | undefined;
  private readonly logger: ScopedLogger;
  readonly tag: string;
  private readonly credentials: Credentials;
  private readonly dispatcher: Dispatcher;
  private readonly joinResponseTimeout: number;
  private readonly subscriptionsConcurrencyTag = Symbol(
    'subscriptionsConcurrencyTag',
  );
  /**
   * Promise that resolves when the JoinResponse is received.
   * Rejects after a certain threshold if the response is not received,
   * or when the SFU client is disposed before a join completes.
   */
  private joinResponseTask = makeJoinResponseTask();

  /**
   * Promise that resolves when the migration is complete.
   * Rejects after a certain threshold if the migration is not complete.
   */
  private migrationTask?: PromiseWithResolvers<void>;

  /**
   * A controller to abort the current requests.
   */
  private readonly abortController = new AbortController();

  /**
   * The normal closure code. Used for controlled shutdowns.
   */
  static NORMAL_CLOSURE = 1000;
  /**
   * The error code used when the SFU connection is unhealthy.
   * Usually, this means that no message has been received from the SFU for
   * a certain amount of time (`unhealthyTimeoutInMs`).
   */
  static ERROR_CONNECTION_UNHEALTHY = 4001;
  /**
   * The error code used when the SFU connection is disposed because a new
   * connection is established or is about to be established.
   * Here, we don't use 1000 (normal closure) because we don't want the
   * SFU to clean up the resources associated with the current participant.
   */
  static DISPOSE_OLD_SOCKET = 4100;
  /**
   * The close code used when the client fails to join the call (on the SFU).
   */
  static JOIN_FAILED = 4101;
  /**
   * Best-effort grace period in `leaveAndClose` for an in-flight join to
   * complete before we give up and close without sending `leaveCallRequest`.
   * Bounded so a stuck join can never hang the leave path.
   */
  static LEAVE_NOTIFY_GRACE_MS = 1000;
  /**
   * The SFU removes a fast-joined participant whose websocket doesn't attach
   * within 10 seconds.
   */
  static FAST_JOIN_ATTACH_TIMEOUT_MS = 10 * 1000;

  /**
   * Constructs a new SFU client.
   */
  constructor({
    dispatcher,
    credentials,
    sessionId,
    cid,
    tag,
    joinResponseTimeout = 5000,
    rpcRequestTimeout = 5000,
    onSignalClose,
    streamClient,
    enableTracing,
    deferWebSocket = false,
  }: StreamSfuClientConstructor) {
    this.dispatcher = dispatcher;
    this.sessionId = sessionId || generateUUIDv4();
    this.onSignalClose = onSignalClose;
    this.credentials = credentials;
    this.deferWebSocket = deferWebSocket;
    const { server, token } = credentials;
    this.edgeName = server.edge_name;
    this.joinResponseTimeout = joinResponseTimeout;
    this.tag = tag;
    this.logger = videoLoggerSystem.getLogger('SfuClient', { tags: [tag] });
    this.tracer = enableTracing
      ? new Tracer(`${tag}-${this.edgeName}`)
      : undefined;
    const interceptors = [
      withHeaders({
        Authorization: `Bearer ${token}`,
        'X-Stream-Client': getStreamClientId(getSdkInfo()),
      }),
      this.tracer && withRequestTracer(this.tracer.trace),
      this.logger.getLogLevel() === 'trace' && withRequestLogger(this.logger),
      withTimeout(rpcRequestTimeout, this.tracer?.trace),
    ].filter((v) => !!v);
    this.rpc = createSignalClient({
      baseUrl: server.url,
      interceptors,
      useCorsSimple: () => this.isFastJoined,
    });
    this.fastJoinRpc = createFastJoinClient({
      baseUrl: server.url,
      interceptors,
    });

    // Special handling for the ICETrickle kind of events.
    // The SFU might trigger these events before the initial RTC
    // connection is established or "JoinResponse" received.
    // In that case, those events (ICE candidates) need to be buffered
    // and later added to the appropriate PeerConnection
    // once the remoteDescription is known and set.
    this.unsubscribeIceTrickle = dispatcher.on('iceTrickle', tag, (t) => {
      this.iceTrickleBuffer.push(t);
    });

    // Buffer any subscriberOffer that arrives on the websocket immediately after
    // JoinResponse before Subscriber has been constructed (REJOIN) or switched
    // to this client's tag (FAST reconnect). Without this, the offer carrying
    // implicitly subscribed audio tracks can be dropped on the floor.
    this.unsubscribeSubscriberOffer = dispatcher.on(
      'subscriberOffer',
      tag,
      (offer) => {
        if (!this.subscriberAttached) {
          this.pendingSubscriberOffer = offer;
        }
      },
    );

    this.wsParams = {
      attempt: tag,
      user_id: streamClient.user?.id || '',
      api_key: streamClient.key,
      user_session_id: this.sessionId,
      cid,
    };

    if (!deferWebSocket) {
      this.createWebSocket(this.wsParams);
    }
  }

  private ensureWebSocket = () => {
    if (!this.signalWs) {
      this.createWebSocket(this.wsParams);
    }
  };

  private createWebSocket = (params: SfuWebSocketParams) => {
    const eventsToTrace: Partial<Record<SfuEventKinds, boolean>> = {
      callEnded: true,
      changePublishQuality: true,
      changePublishOptions: true,
      connectionQualityChanged: true,
      error: true,
      goAway: true,
      inboundStateNotification: true,
    };
    let timedOut = false;
    const ws = createWebSocketSignalChannel({
      tag: this.tag,
      endpoint: `${this.credentials.server.ws_endpoint}?${new URLSearchParams(params).toString()}`,
      tracer: this.tracer,
      onMessage: (message) => {
        if (timedOut || ws !== this.signalWs) return;
        this.lastMessageTimestamp = Date.now();
        this.scheduleConnectionCheck();
        const eventKind = message.eventPayload.oneofKind;
        if (eventsToTrace[eventKind]) {
          this.tracer?.trace(eventKind, message);
        }
        this.dispatcher.dispatch(message, this.tag);
      },
    });
    this.signalWs = ws;

    let timeoutId: NodeJS.Timeout;
    let onOpen: () => void;
    let onClose: (e: CloseEvent) => void;
    this.signalReady = makeSafePromise(
      Promise.race<WebSocket>([
        new Promise((resolve, reject) => {
          let didOpen = false;
          onOpen = () => {
            if (timedOut) return;
            didOpen = true;
            clearTimeout(timeoutId);
            ws.removeEventListener('open', onOpen);
            resolve(ws);
          };

          onClose = (e: CloseEvent) => {
            if (timedOut) return;
            this.notifySignalClose(`${e.code} ${e.reason ?? ''}`);
            // Normally, this shouldn't have any effect, because WS should never emit 'close'
            // before emitting 'open'. However, stranger things have happened, and we don't
            // want to leave signalReady in a pending state.
            const message = didOpen
              ? `SFU WS closed: ${e.code} ${e.reason}`
              : `SFU WS connection can't be established: ${e.code} ${e.reason}`;
            this.tracer?.trace('signal.close', message);
            clearTimeout(timeoutId);
            reject(new Error(message));
          };

          ws.addEventListener('open', onOpen);
          ws.addEventListener('close', onClose);
        }),

        new Promise((resolve, reject) => {
          timeoutId = setTimeout(() => {
            timedOut = true;
            ws.removeEventListener('open', onOpen);
            ws.removeEventListener('close', onClose);
            // Close the stalled/CONNECTING socket so it cannot finish opening
            // later, leak connections, or emit stale events.
            if (
              ws.readyState === WebSocket.OPEN ||
              ws.readyState === WebSocket.CONNECTING
            ) {
              try {
                ws.close(
                  StreamSfuClient.JOIN_FAILED,
                  'js-client: SFU WS connection timed out',
                );
              } catch {
                // ignore close errors on a stalled socket
              }
            }
            const message = `SFU WS connection failed to open after ${this.joinResponseTimeout}ms`;
            this.tracer?.trace('signal.timeout', message);
            reject(new SfuTimeoutError(message));
          }, this.joinResponseTimeout);
        }),
      ]),
    );
  };

  /**
   * Marks the subscriber as attached to this SFU client and returns any
   * `subscriberOffer` that arrived before the subscriber registered its
   * dispatcher listener.
   */
  consumePendingSubscriberOffer = (): SubscriberOffer | undefined => {
    this.subscriberAttached = true;
    const offer = this.pendingSubscriberOffer;
    this.pendingSubscriberOffer = undefined;
    return offer;
  };

  get isHealthy() {
    return (
      this.signalWs?.readyState === WebSocket.OPEN &&
      this.joinResponseTask.isResolved()
    );
  }

  get joinTask() {
    return this.joinResponseTask.promise;
  }

  private notifySignalClose = (reason: string) => {
    if (this.signalClosed) return;
    this.signalClosed = true;
    const timers = getTimers();
    timers.clearInterval(this.keepAliveInterval);
    timers.clearInterval(this.connectionCheckInterval);
    clearTimeout(this.attachTimeout);
    this.attachUnsubscribe?.();
    this.attachUnsubscribe = undefined;
    this.settleFastJoinAttach(false);
    this.onSignalClose?.(reason.trim());
  };

  close = (code: number = StreamSfuClient.NORMAL_CLOSURE, reason?: string) => {
    this.isClosingClean = code !== StreamSfuClient.ERROR_CONNECTION_UNHEALTHY;
    // Close the WebSocket whether it has fully opened (`OPEN`) or is still
    // mid-handshake (`CONNECTING`). The WebSocket spec aborts the handshake
    // when `close()` is called on a CONNECTING socket. Without this, an
    // SFU socket that opens just after teardown would dispatch events into
    // a Call instance that has already moved on.
    const ws = this.signalWs;
    if (
      ws &&
      (ws.readyState === WebSocket.OPEN ||
        ws.readyState === WebSocket.CONNECTING)
    ) {
      this.logger.debug(`Closing SFU WS connection: ${code} - ${reason}`);
      ws.close(code, `js-client: ${reason}`);
    }
    if (!this.isClosingClean) {
      this.notifySignalClose(`${code} ${reason ?? ''}`);
    }
    this.dispose(reason);
  };

  private dispose = (reason?: string) => {
    this.logger.debug('Disposing SFU client');
    this.unsubscribeIceTrickle();
    this.unsubscribeSubscriberOffer();
    this.pendingSubscriberOffer = undefined;
    const timers = getTimers();
    timers.clearInterval(this.keepAliveInterval);
    timers.clearInterval(this.connectionCheckInterval);
    clearTimeout(this.migrateAwayTimeout);
    clearTimeout(this.attachTimeout);
    this.attachUnsubscribe?.();
    this.attachUnsubscribe = undefined;
    this.settleFastJoinAttach(false);
    this.abortController.abort();
    this.migrationTask?.resolve();
    // Settle a pending `joinResponseTask` so `leaveAndClose`, `join()`, and
    // any other awaiters (`await this.joinTask`) don't hang indefinitely
    // when the SFU client is torn down before the SFU sent a JoinResponse.
    if (
      !this.joinResponseTask.isResolved() &&
      !this.joinResponseTask.isRejected()
    ) {
      this.joinResponseTask.reject(
        new Error(
          `SFU client disposed before join completed${reason ? `: ${reason}` : ''}`,
        ),
      );
    }
    this.iceTrickleBuffer.dispose();
  };

  getTrace = (): TraceSlice | undefined => {
    return this.tracer?.take();
  };

  leaveAndClose = async (reason: string) => {
    try {
      this.isLeaving = true;
      // Best-effort: give an in-flight join a short grace period to complete
      // so we can send a graceful `leaveCallRequest`. Bounded so we never hang
      // here if the SFU is unresponsive. If the task settles either way during
      // the wait, the re-check below decides whether to notify.
      if (
        !this.joinResponseTask.isResolved() &&
        !this.joinResponseTask.isRejected()
      ) {
        await Promise.race([
          // swallow rejection — we re-check `isResolved()` below to decide
          this.joinResponseTask.promise.catch(() => {}),
          sleep(StreamSfuClient.LEAVE_NOTIFY_GRACE_MS),
        ]);
      }
      if (this.isFastJoined && !this.fastJoinAttached) {
        // Leaving before the background FastJoin WS was even opened: skip
        // notifyLeave so we do not open a brand-new WebSocket just to leave.
        this.logger.debug(
          '[leaveAndClose] fast-join WS not attached yet, skipping notifyLeave',
        );
      } else if (this.joinResponseTask.isResolved()) {
        await this.notifyLeave(reason);
      } else {
        this.logger.debug(
          '[leaveAndClose] join not completed within grace period, skipping notifyLeave',
        );
      }
    } catch (err) {
      this.logger.debug('Error notifying SFU about leaving call', err);
    }

    this.close(StreamSfuClient.NORMAL_CLOSURE, reason.substring(0, 115));
  };

  updateSubscriptions = async (tracks: TrackSubscriptionDetails[]) => {
    return withoutConcurrency(this.subscriptionsConcurrencyTag, async () => {
      await this.joinTask;
      return retryable(
        (invocationMeta) =>
          this.rpc.updateSubscriptions(
            { sessionId: this.sessionId, tracks },
            { invocationMeta },
          ),
        this.abortController.signal,
      );
    });
  };

  setPublisher = async (data: Omit<SetPublisherRequest, 'sessionId'>) => {
    await this.joinTask;
    return retryable(
      (invocationMeta) =>
        this.rpc.setPublisher(
          { ...data, sessionId: this.sessionId },
          { invocationMeta },
        ),
      this.abortController.signal,
      3, // max attempts
    );
  };

  sendAnswer = async (data: Omit<SendAnswerRequest, 'sessionId'>) => {
    await this.joinTask;
    return retryable(
      (invocationMeta) =>
        this.rpc.sendAnswer(
          { ...data, sessionId: this.sessionId },
          { invocationMeta },
        ),
      this.abortController.signal,
    );
  };

  iceTrickle = async (data: Omit<ICETrickle, 'sessionId'>) => {
    await this.joinTask;
    return retryable(
      (invocationMeta) =>
        this.rpc.iceTrickle(
          { ...data, sessionId: this.sessionId },
          { invocationMeta },
        ),
      this.abortController.signal,
    );
  };

  iceRestart = async (data: Omit<ICERestartRequest, 'sessionId'>) => {
    await this.joinTask;
    return retryable(
      (invocationMeta) =>
        this.rpc.iceRestart(
          { ...data, sessionId: this.sessionId },
          { invocationMeta },
        ),
      this.abortController.signal,
    );
  };

  updateMuteStates = async (muteStates: TrackMuteState[]) => {
    await this.joinTask;
    return retryable(
      (invocationMeta) =>
        this.rpc.updateMuteStates(
          { muteStates, sessionId: this.sessionId },
          { invocationMeta },
        ),
      this.abortController.signal,
    );
  };

  sendStats = async (stats: Omit<SendStatsRequest, 'sessionId'>) => {
    await this.joinTask;
    // NOTE: we don't retry sending stats
    return this.rpc.sendStats({ ...stats, sessionId: this.sessionId });
  };

  /**
   * Notifies the SFU that noise cancellation started.
   *
   * @internal use `call.microphone.enableNoiseCancellation()` instead.
   */
  startNoiseCancellation = async (
    noiseCancellation: Omit<StartNoiseCancellationRequest, 'sessionId'>,
  ) => {
    await this.joinTask;
    return retryable(
      (invocationMeta) =>
        this.rpc.startNoiseCancellation(
          { ...noiseCancellation, sessionId: this.sessionId },
          { invocationMeta },
        ),
      this.abortController.signal,
    );
  };

  /**
   * Notifies the SFU that noise cancellation stopped.
   *
   * @internal use `call.microphone.disableNoiseCancellation()` instead.
   */
  stopNoiseCancellation = async (
    noiseCancellation: Omit<StopNoiseCancellationRequest, 'sessionId'>,
  ) => {
    await this.joinTask;
    return retryable(
      (invocationMeta) =>
        this.rpc.stopNoiseCancellation(
          { ...noiseCancellation, sessionId: this.sessionId },
          { invocationMeta },
        ),
      this.abortController.signal,
    );
  };

  enterMigration = async (opts: { timeout?: number } = {}) => {
    this.isLeaving = true;
    const { timeout = 7 * 1000 } = opts;

    this.migrationTask?.reject(new Error('Cancelled previous migration'));
    const task = (this.migrationTask = promiseWithResolvers());
    const unsubscribe = this.dispatcher.on(
      'participantMigrationComplete',
      this.tag,
      () => {
        unsubscribe();
        clearTimeout(this.migrateAwayTimeout);
        task.resolve();
      },
    );
    this.migrateAwayTimeout = setTimeout(() => {
      unsubscribe();
      task.reject(
        new Error(`Migration (${this.tag}) failed to complete in ${timeout}ms`),
      );
    }, timeout);

    return task.promise;
  };

  /**
   * Joins the SFU with one `FastJoin` request instead of the websocket
   * `JoinRequest`. On success, the RPCs that wait for the join go on at once,
   * and the websocket attach runs in the background.
   *
   * @param data the request, without the token and the session ID.
   * @param timeoutMs the time to wait for the response.
   */
  fastJoin = async (
    data: Omit<FastJoinRequest, 'token' | 'sessionId'>,
    timeoutMs: number,
  ): Promise<FastJoinResponse> => {
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), timeoutMs);
    const onDispose = () => controller.abort();
    this.abortController.signal.addEventListener('abort', onDispose);
    try {
      const { response } = await this.fastJoinRpc.fastJoin(
        { ...data, token: this.credentials.token, sessionId: this.sessionId },
        { abort: controller.signal },
      );
      if (!response.error) {
        this.isFastJoined = true;
        if (
          this.joinResponseTask.isResolved() ||
          this.joinResponseTask.isRejected()
        ) {
          this.joinResponseTask = makeJoinResponseTask();
        }
        this.joinResponseTask.resolve(
          JoinResponse.create({
            callState: response.callState,
            fastReconnectDeadlineSeconds: response.fastReconnectDeadlineSeconds,
            publishOptions: response.publishOptions,
          }),
        );
        if (!this.deferWebSocket) {
          this.attachFastJoin();
        }
      }
      return response;
    } finally {
      clearTimeout(timeoutId);
      this.abortController.signal.removeEventListener('abort', onDispose);
    }
  };

  private settleFastJoinAttach = (attached: boolean) => {
    if (this.fastJoinAttachSettled) return;
    this.fastJoinAttachSettled = true;
    this.fastJoinAttachTask.resolve(attached);
  };

  /**
   * Waits for the background `attachFastJoin` WebSocket handshake to finish.
   * Resolves `true` immediately if this client did not use FastJoin or already
   * attached, and `false` on attach failure, disposal, or timeout.
   */
  waitForFastJoinAttach = async (
    timeoutMs: number = StreamSfuClient.FAST_JOIN_ATTACH_TIMEOUT_MS,
  ): Promise<boolean> => {
    if (!this.isFastJoined) return true;
    if (this.signalClosed || this.isLeaving) return false;
    if (this.fastJoinAttachSettled) return this.fastJoinAttachTask.promise;
    let timer: NodeJS.Timeout | undefined;
    try {
      return await Promise.race([
        this.fastJoinAttachTask.promise,
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), timeoutMs);
        }),
      ]);
    } finally {
      clearTimeout(timer);
    }
  };

  /**
   * Attaches the websocket to the participant that `FastJoin` created.
   * The SFU holds the events until then, and removes the participant if no
   * attach arrives within 10 seconds.
   */
  attachFastJoin = () => {
    if (this.fastJoinAttached || this.isLeaving || this.signalClosed) return;
    this.fastJoinAttached = true;
    this.ensureWebSocket();
    const cleanupAttach = () => {
      unsubscribeJoin();
      unsubscribeError();
      if (this.attachUnsubscribe === cleanupAttach) {
        this.attachUnsubscribe = undefined;
      }
      clearTimeout(this.attachTimeout);
    };
    const fail = (reason: string) => {
      cleanupAttach();
      this.settleFastJoinAttach(false);
      this.tracer?.trace('fastJoinAttachFailed', reason);
      this.close(StreamSfuClient.ERROR_CONNECTION_UNHEALTHY, reason);
    };
    const unsubscribeJoin = this.dispatcher.on('joinResponse', this.tag, () => {
      cleanupAttach();
      this.settleFastJoinAttach(true);
      this.keepAlive();
    });
    const unsubscribeError = this.dispatcher.on('error', this.tag, (e) => {
      fail(`Fast join attach rejected: ${e.error?.message ?? 'unknown error'}`);
    });
    this.attachUnsubscribe = cleanupAttach;
    this.attachTimeout = setTimeout(
      () => fail('Fast join attach timed out'),
      StreamSfuClient.FAST_JOIN_ATTACH_TIMEOUT_MS,
    );
    this.tracer?.trace('fastJoinAttach', { sessionId: this.sessionId });
    this.send(
      SfuRequest.create({
        requestPayload: {
          oneofKind: 'joinRequest',
          joinRequest: JoinRequest.create({
            token: this.credentials.token,
            sessionId: this.sessionId,
            attachFastJoin: true,
          }),
        },
      }),
    ).catch((err) => fail(`Fast join attach failed: ${err?.message}`));
  };

  join = async (
    data: Omit<JoinRequest, 'sessionId' | 'token' | 'attachFastJoin'>,
  ): Promise<JoinResponse> => {
    // wait for the signal web socket to be ready before sending "joinRequest"
    this.ensureWebSocket();
    await this.signalReady!();
    if (
      this.joinResponseTask.isResolved() ||
      this.joinResponseTask.isRejected()
    ) {
      // we need to lock the RPC requests until we receive a JoinResponse.
      // that's why we have this primitive lock mechanism.
      // the client starts with an already initialized joinResponseTask,
      // and this code creates a new one for the next join request.
      this.joinResponseTask = makeJoinResponseTask();
    }

    // capture a reference to the current joinResponseTask as it might
    // be replaced with a new one in case a second join request is made
    const current = this.joinResponseTask;

    let timeoutId: NodeJS.Timeout | undefined = undefined;
    let unsubscribeJoinResponse: (() => void) | undefined = undefined;
    let unsubscribeJoinErrorEvents: (() => void) | undefined = undefined;

    const cleanupJoinSubscriptions = () => {
      clearTimeout(timeoutId);
      timeoutId = undefined;
      unsubscribeJoinErrorEvents?.();
      unsubscribeJoinErrorEvents = undefined;
      unsubscribeJoinResponse?.();
      unsubscribeJoinResponse = undefined;
    };

    unsubscribeJoinErrorEvents = this.dispatcher.on(
      'error',
      this.tag,
      (event) => {
        if (
          SfuJoinError.isJoinErrorCode(event) ||
          event.reconnectStrategy === WebsocketReconnectStrategy.DISCONNECT
        ) {
          cleanupJoinSubscriptions();
          current.reject(new SfuJoinError(event));
        } else if (
          data.fastReconnect &&
          (event.error?.code === ErrorCode.PARTICIPANT_NOT_FOUND ||
            event.reconnectStrategy === WebsocketReconnectStrategy.REJOIN)
        ) {
          // The SFU already dropped our session, so it can't be resumed.
          // Fail now instead of waiting for the join timeout, the reconnect
          // loop then rejoins.
          cleanupJoinSubscriptions();
          current.reject(
            new FastReconnectRejectedError(
              event.error?.message || 'SFU did not find the participant',
            ),
          );
        }
      },
    );
    unsubscribeJoinResponse = this.dispatcher.on(
      'joinResponse',
      this.tag,
      (joinResponse) => {
        cleanupJoinSubscriptions();
        this.keepAlive();
        current.resolve(joinResponse);
      },
    );

    timeoutId = setTimeout(() => {
      cleanupJoinSubscriptions();
      const message = `Waiting for "joinResponse" has timed out after ${this.joinResponseTimeout}ms`;
      this.tracer?.trace('joinRequestTimeout', message);
      current.reject(new SfuTimeoutError(message));
    }, this.joinResponseTimeout);

    const joinRequest = SfuRequest.create({
      requestPayload: {
        oneofKind: 'joinRequest',
        joinRequest: JoinRequest.create({
          ...data,
          sessionId: this.sessionId,
          token: this.credentials.token,
        }),
      },
    });

    this.tracer?.trace('joinRequest', joinRequest);
    await this.send(joinRequest);

    return current.promise;
  };

  private ping = async () => {
    return this.send(
      SfuRequest.create({
        requestPayload: {
          oneofKind: 'healthCheckRequest',
          healthCheckRequest: {},
        },
      }),
    );
  };

  /**
   * Checks that the signal connection still reaches the SFU by completing
   * `roundTrips` health checks in a row, each sent after the previous
   * response. More than one round trip keeps a response that was already
   * on its way, or queued while the page was frozen, from passing as proof.
   *
   * @param roundTrips the number of consecutive round trips required.
   * @param timeoutMs the time budget for all round trips.
   * @returns whether all round trips completed within the budget.
   */
  probe = async (roundTrips: number, timeoutMs: number): Promise<boolean> => {
    const deadline = Date.now() + timeoutMs;
    for (let i = 0; i < roundTrips; i++) {
      if (!this.isHealthy) return false;
      const responded = await this.pingAndWait(deadline - Date.now());
      if (!responded) return false;
    }
    return true;
  };

  private pingAndWait = (timeoutMs: number) => {
    return new Promise<boolean>((resolve) => {
      const { signal } = this.abortController;
      if (timeoutMs <= 0 || signal.aborted) return resolve(false);
      const timeoutId = setTimeout(() => done(false), timeoutMs);
      const unsubscribe = this.dispatcher.on(
        'healthCheckResponse',
        this.tag,
        () => done(true),
      );
      const onAbort = () => done(false);
      const done = (responded: boolean) => {
        clearTimeout(timeoutId);
        unsubscribe();
        signal.removeEventListener('abort', onAbort);
        resolve(responded);
      };
      signal.addEventListener('abort', onAbort);
      this.ping().catch((err) => {
        this.logger.warn('Failed to send a probing healthCheckRequest', err);
        done(false);
      });
    });
  };

  private notifyLeave = async (reason: string) => {
    return this.send(
      SfuRequest.create({
        requestPayload: {
          oneofKind: 'leaveCallRequest',
          leaveCallRequest: {
            sessionId: this.sessionId,
            reason,
          },
        },
      }),
    );
  };

  private send = async (message: SfuRequest) => {
    this.ensureWebSocket();
    await this.signalReady!(); // wait for the signal ws to be open
    const msgJson = SfuRequest.toJson(message);
    if (!this.signalWs || this.signalWs.readyState !== WebSocket.OPEN) {
      this.logger.debug('Signal WS is not open. Skipping message', msgJson);
      return;
    }
    this.logger.debug(`Sending message to: ${this.edgeName}`, msgJson);
    this.signalWs.send(SfuRequest.toBinary(message) as Uint8Array<ArrayBuffer>);
  };

  private keepAlive = () => {
    const timers = getTimers();
    timers.clearInterval(this.keepAliveInterval);
    this.keepAliveInterval = timers.setInterval(() => {
      this.ping().catch((e) => {
        this.logger.error('Error sending healthCheckRequest to SFU', e);
      });
    }, this.pingIntervalInMs);
  };

  private scheduleConnectionCheck = () => {
    const timers = getTimers();
    timers.clearInterval(this.connectionCheckInterval);
    this.connectionCheckInterval = timers.setInterval(() => {
      if (this.lastMessageTimestamp) {
        const timeSinceLastMessage = Date.now() - this.lastMessageTimestamp;
        if (timeSinceLastMessage > this.unhealthyTimeoutInMs) {
          this.close(
            StreamSfuClient.ERROR_CONNECTION_UNHEALTHY,
            `SFU connection unhealthy. Didn't receive any message for ${this.unhealthyTimeoutInMs}ms`,
          );
        }
      }
    }, this.connectionCheckIntervalInMs);
  };
}
