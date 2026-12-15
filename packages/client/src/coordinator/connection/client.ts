import axios, {
  AxiosError,
  AxiosHeaders,
  AxiosInstance,
  AxiosRequestConfig,
  AxiosResponse,
} from 'axios';
import https from 'https';
import { StableWSConnection } from './connection';
import { TokenManager } from './token_manager';
import {
  addConnectionEventListeners,
  generateUUIDv4,
  invokeEventListener,
  isErrorResponse,
  KnownCodes,
  removeConnectionEventListeners,
  retryInterval,
  sleep,
} from './utils';
import {
  AllClientEvents,
  AllClientEventTypes,
  APIErrorResponse,
  ClientEventListener,
  ConnectAPIResponse,
  ErrorFromResponse,
  StreamClientOptions,
  StreamVideoEvent,
  TokenOrProvider,
  User,
  UserWithId,
} from './types';
import { getLocationHint } from './location';
import { stringifyQueryParams } from './query-params';
import { buildRequestMetadata } from './api-client';
import type { ConnectedEvent } from '../../gen/coordinator';
import type { CreateGuestRequest, CreateGuestResponse } from '../../gen/shims';
import { makeSafePromise, type SafePromise } from '../../helpers/promise';
import { ScopedLogger, videoLoggerSystem } from '../../logger';

const stripCredentials = (error: AxiosError) => {
  if (error.config) {
    const headers = new AxiosHeaders(error.config.headers);
    if (headers.has('Authorization'))
      headers.set('Authorization', '[REDACTED]');
    error.config.headers = headers;
  }
  delete error.request;
  if (error.response) delete error.response.request;
};

const describeFailedRequest = (error: unknown) => {
  if (!axios.isAxiosError<Partial<APIErrorResponse>>(error)) return error;
  const { response } = error;
  return {
    status: response?.status,
    code: response?.data?.code ?? error.code,
    message: response?.data?.message ?? error.message,
    client_request_id: (error as { client_request_id?: string })
      .client_request_id,
  };
};

export class StreamClient {
  _user?: UserWithId;
  anonymous: boolean;
  persistUserOnConnectionFailure?: boolean;
  axiosInstance: AxiosInstance;
  readonly baseURL: string;
  browser: boolean;
  clientID?: string;
  key: string;
  listeners: Partial<
    Record<AllClientEventTypes, ClientEventListener<any>[] | undefined>
  > = {};
  logger: ScopedLogger;

  private locationHint: Promise<string> | undefined;

  node: boolean;
  options: StreamClientOptions;
  connectUserTask: ConnectAPIResponse | null;
  tokenManager: TokenManager;
  user?: UserWithId;
  private cachedUserAgent?: string;
  userID?: string;
  readonly wsBaseURL: string;
  wsConnection: StableWSConnection | null;
  private wsPromiseSafe: SafePromise<ConnectedEvent | undefined> | null;
  consecutiveFailures: number;
  defaultWSTimeout: number;
  resolveConnectionId?: Function;
  rejectConnectionId?: Function;
  private connectionIdPromiseSafe?: SafePromise<string | undefined>;
  guestUserCreatePromise?: Promise<CreateGuestResponse>;

  /**
   * Initialize a client.
   *
   * @param {string} key - the api key
   * @param {StreamClientOptions} [options] - additional options, here you can pass custom options to axios instance
   * @param {boolean} [options.browser] - enforce the client to be in browser mode
   * @param {boolean} [options.warmUp] - default to false, if true, client will open a connection as soon as possible to speed up following requests
   * @param {Logger} [options.Logger] - custom logger
   * @param {number} [options.timeout] - default to 3000
   * @param {httpsAgent} [options.httpsAgent] - custom httpsAgent, in node it's default to https.agent()
   */
  constructor(key: string, options?: StreamClientOptions) {
    // set the key
    this.key = key;

    // set the options... and figure out defaults...
    const inputOptions = options
      ? options
      : ({
          browser: typeof window !== 'undefined',
        } as Partial<StreamClientOptions>);

    this.browser = inputOptions.browser || typeof window !== 'undefined';
    this.node = !this.browser;

    this.options = {
      timeout: 5000,
      withCredentials: false, // making sure cookies are not sent
      ...inputOptions,
    };

    if (this.node && !this.options.httpsAgent) {
      this.options.httpsAgent = new https.Agent({
        keepAlive: true,
        keepAliveMsecs: 3000,
      });
    }

    this.baseURL = this.options.baseURL || 'https://video.stream-io-api.com';
    this.wsBaseURL = this.baseURL
      .replace('http', 'ws')
      .replace(':3030', ':8800');

    this.axiosInstance = axios.create({
      ...this.options,
      baseURL: this.baseURL,
      paramsSerializer: stringifyQueryParams,
    });

    // WS connection is initialized when setUser is called
    this.wsConnection = null;
    this.wsPromiseSafe = null;
    this.connectUserTask = null;

    // mapping between channel groups and configs
    this.anonymous = false;
    this.persistUserOnConnectionFailure =
      this.options?.persistUserOnConnectionFailure;

    this.tokenManager = new TokenManager();
    this.consecutiveFailures = 0;

    this.defaultWSTimeout = this.options.defaultWsTimeout ?? 15000;

    this.logger = videoLoggerSystem.getLogger('coordinator');
  }

  getAuthType = () => {
    return this.anonymous ? 'anonymous' : 'jwt';
  };

  private static readonly LOCATION_HINT_FAILURE_COOLDOWN_MS = 30_000;
  private resolvedLocationHint?: string;
  private locationHintFailedAt = 0;
  private locationHintInFlight?: Promise<string>;

  /**
   * Returns the last successfully resolved location hint (non-'ERR'), if any,
   * without triggering network requests. Used on reconnects so outages never
   * block behind sequential hint retries.
   */
  getCachedLocationHint = (): string | undefined => this.resolvedLocationHint;

  getLocationHint = async (
    hintUrl?: string,
    timeout?: number,
  ): Promise<string> => {
    const hint = await this.locationHint;
    if (hint && hint !== 'ERR') {
      this.resolvedLocationHint = hint;
      return hint;
    }
    if (this.locationHintInFlight) {
      return this.locationHintInFlight;
    }
    const now = Date.now();
    if (
      this.locationHintFailedAt > 0 &&
      now - this.locationHintFailedAt <
        StreamClient.LOCATION_HINT_FAILURE_COOLDOWN_MS
    ) {
      return 'ERR';
    }
    const pending = getLocationHint(
      hintUrl ?? this.options.locationHintUrl,
      timeout ?? this.options.locationHintTimeout,
      this.options.locationHintMaxAttempts,
    )
      .then((result) => {
        if (result && result !== 'ERR') {
          this.resolvedLocationHint = result;
          this.locationHintFailedAt = 0;
        } else {
          this.locationHintFailedAt = Date.now();
        }
        return result;
      })
      .finally(() => {
        if (this.locationHintInFlight === pending) {
          this.locationHintInFlight = undefined;
        }
      });
    this.locationHintInFlight = pending;
    this.locationHint = pending;
    return pending;
  };

  _getConnectionID = () => this.wsConnection?.connectionID;

  _hasConnectionID = () => Boolean(this._getConnectionID());

  /**
   * connectUser - Set the current user and open a WebSocket connection
   *
   * @param user Data about this user. IE {name: "john"}
   * @param {TokenOrProvider} tokenOrProvider Token or provider
   *
   * @return {ConnectAPIResponse} Returns a promise that resolves when the connection is setup
   */
  private fastJoinWsHoldCount = 0;
  private deferredWsResolvers: Array<() => void> = [];

  /**
   * Temporarily pauses a deferred coordinator WebSocket open (started by
   * `new StreamVideoClient({ user, ... })`) while a fast-join flow is in flight
   * so the coordinator WS TCP/TLS handshake does not compete with `POST /fast_join`
   * and `POST /FastJoin` on the critical path. Returns an idempotent release
   * function; also auto-releases after `maxHoldMs`.
   * @internal
   */
  holdWsConnectionForFastJoin = (maxHoldMs = 500): (() => void) => {
    this.fastJoinWsHoldCount++;
    let released = false;
    const release = () => {
      if (released) return;
      released = true;
      clearTimeout(timer);
      this.fastJoinWsHoldCount = Math.max(0, this.fastJoinWsHoldCount - 1);
      if (this.fastJoinWsHoldCount === 0 && this.deferredWsResolvers.length) {
        const resolvers = this.deferredWsResolvers.splice(0);
        resolvers.forEach((r) => r());
      }
    };
    const timer = setTimeout(release, maxHoldMs);
    return release;
  };

  private waitForFastJoinWsHold = async (): Promise<void> => {
    // Yield one macrotask so an immediate `client.call(...).join({ fastJoin: true })`
    // right after `new StreamVideoClient(...)` can acquire the hold before the
    // coordinator WebSocket opens.
    await new Promise<void>((resolve) => setTimeout(resolve, 0));
    if (this.fastJoinWsHoldCount <= 0) return;
    await new Promise<void>((resolve) => {
      this.deferredWsResolvers.push(resolve);
    });
  };

  /**
   * connectUser - Set user and open the websocket connection
   */
  connectUser = async (
    user: UserWithId,
    tokenOrProvider: TokenOrProvider,
    opts?: { deferWs?: boolean },
  ): ConnectAPIResponse => {
    if (!user.id) {
      throw new Error('The "id" field on the user is missing');
    }

    /**
     * Calling connectUser multiple times is potentially the result of a  bad integration, however,
     * If the user id remains the same we don't throw error
     */
    if (this.userID === user.id && this.connectUserTask) {
      this.logger.warn(
        'Consecutive calls to connectUser is detected, ideally you should only call this function once in your app.',
      );
      return this.connectUserTask;
    }

    if (this.userID) {
      throw new Error(
        'Use client.disconnect() before trying to connect as a different user. connectUser was called twice.',
      );
    }

    if (this.node) {
      this.logger.warn(
        'Please do not use connectUser server side. Use our @stream-io/node-sdk instead: https://getstream.io/video/docs/api/',
      );
    }

    // we generate the client id client side
    this.userID = user.id;
    this.anonymous = false;
    // Set up connectionIdPromise BEFORE any async yield (including deferWs hold)
    // so both legacy doAxiosRequest() callers and fast_join watch/retry callers
    // always observe a pending connectionIdPromise rather than `undefined`.
    this._setupConnectionIdPromise();

    const task = (async () => {
      await this.tokenManager.setTokenOrProvider(tokenOrProvider, user, false);
      if (this.userID !== user.id) {
        return;
      }
      this._setUser(user);

      if (opts?.deferWs) {
        await this.waitForFastJoinWsHold();
        if (this.userID !== user.id) {
          return;
        }
      }

      addConnectionEventListeners(this.updateNetworkConnectionStatus);
      return await this.openConnection();
    })();
    this.connectUserTask = task;

    try {
      return await task;
    } catch (err) {
      if (this.connectUserTask === task) {
        this.connectUserTask = null;
      }
      if (this.persistUserOnConnectionFailure) {
        // cleanup client to allow the user to retry connectUser again
        await this.closeConnection();
      } else {
        await this.disconnectUser();
      }
      throw err;
    }
  };

  _setUser = (user: UserWithId) => {
    /**
     * This one is used by the frontend. This is a copy of the current user object stored on backend.
     * It contains reserved properties and own user properties which are not present in `this._user`.
     */
    this.user = user;
    this.userID = user.id;
    // this one is actually used for requests. This is a copy of current user provided to `connectUser` function.
    this._user = { ...user };
  };

  /**
   * Disconnects the websocket connection, without removing the user set on client.
   * client.closeConnection will not trigger default auto-retry mechanism for reconnection. You need
   * to call client.openConnection to reconnect to websocket.
   *
   * This is mainly useful on mobile side. You can only receive push notifications
   * if you don't have active websocket connection.
   * So when your app goes to background, you can call `client.closeConnection`.
   * And when app comes back to foreground, call `client.openConnection`.
   *
   * @param timeout Max number of ms, to wait for close event of websocket, before forcefully assuming succesful disconnection.
   *                https://developer.mozilla.org/en-US/docs/Web/API/CloseEvent
   */
  closeConnection = async (timeout?: number) => {
    await this.wsConnection?.disconnect(timeout);
  };

  /**
   * Creates a new WebSocket connection with the current user. Returns empty promise, if there is an active connection
   */
  openConnection = async () => {
    if (!this.userID) {
      throw Error(
        'UserWithId is not set on client, use client.connectUser or client.connectAnonymousUser instead',
      );
    }

    const wsPromise = this.wsPromiseSafe?.();
    if (this.wsConnection?.isConnecting && wsPromise) {
      this.logger.info(
        'client:openConnection() - connection already in progress',
      );
      return await wsPromise;
    }

    if (this.wsConnection?.isHealthy && this._hasConnectionID()) {
      this.logger.info(
        'client:openConnection() - openConnection called twice, healthy connection already exists',
      );

      return;
    }

    if (!this.isConnectionIdPromisePending) {
      this._setupConnectionIdPromise();
    }

    this.clientID = `${this.userID}--${generateUUIDv4()}`;
    const newWsPromise = this.connect();
    this.wsPromiseSafe = makeSafePromise(newWsPromise);
    return await newWsPromise;
  };

  /**
   * Disconnects the websocket and removes the user from client.
   *
   * @param timeout Max number of ms, to wait for close event of websocket, before forcefully assuming successful disconnection.
   *                https://developer.mozilla.org/en-US/docs/Web/API/CloseEvent
   */
  disconnectUser = async (timeout?: number) => {
    this.logger.info('client:disconnect() - Disconnecting the client');

    // remove the user specific fields
    delete this.user;
    delete this._user;
    delete this.userID;

    this.anonymous = false;
    this.connectUserTask = null;
    // Flush any deferred WS hold waiters so an in-flight connectUser() exits promptly.
    this.fastJoinWsHoldCount = 0;
    if (this.deferredWsResolvers.length) {
      const resolvers = this.deferredWsResolvers.splice(0);
      resolvers.forEach((r) => r());
    }

    await this.closeConnection(timeout);
    removeConnectionEventListeners(this.updateNetworkConnectionStatus);

    this.tokenManager.reset();

    if (this.isConnectionIdPromisePending) {
      this.rejectConnectionId?.(new Error('User disconnected'));
    }
    this.connectionIdPromiseSafe = undefined;
    this.rejectConnectionId = undefined;
    this.resolveConnectionId = undefined;
  };

  /**
   * Creates a guest user. Public endpoint: it needs no connected user.
   */
  createGuestUser = (data: CreateGuestRequest) => {
    return this.doAxiosRequest<CreateGuestResponse, CreateGuestRequest>(
      'post',
      '/api/v2/guest',
      data,
      { publicEndpoint: true },
    ).then((response) => response.data);
  };

  connectGuestUser = async (user: User & { type: 'guest' }) => {
    this.guestUserCreatePromise = this.createGuestUser({ user });

    const response = await this.guestUserCreatePromise;
    this.guestUserCreatePromise.finally(
      () => (this.guestUserCreatePromise = undefined),
    );

    return this.connectUser(response.user, response.access_token);
  };

  /**
   * connectAnonymousUser - Set an anonymous user and open a WebSocket connection
   */
  connectAnonymousUser = async (
    user: UserWithId,
    tokenOrProvider: TokenOrProvider,
  ) => {
    addConnectionEventListeners(this.updateNetworkConnectionStatus);
    if (!this.isConnectionIdPromisePending) {
      this._setupConnectionIdPromise();
    }

    this.anonymous = true;
    await this.tokenManager.setTokenOrProvider(tokenOrProvider, user, true);

    this._setUser(user);
    // some endpoints require a connection_id to be resolved.
    // as anonymous users aren't allowed to open WS connections, we just
    // resolve the connection_id here.
    this.resolveConnectionId?.();
  };

  /**
   * on - Listen to events on all channels and users your watching
   *
   * client.on('message.new', event => {console.log("my new message", event, channel.state.messages)})
   *
   * @param eventName The event type to listen for (optional)
   * @param callback The callback to call
   *
   * @return  Returns a function which, when called, unsubscribes the event handler.
   */
  on = <E extends keyof AllClientEvents>(
    eventName: E,
    callback: ClientEventListener<E>,
  ) => {
    if (!this.listeners[eventName]) {
      this.listeners[eventName] = [];
    }

    this.logger.debug(`Adding listener for ${eventName} event`);
    this.listeners[eventName]?.push(callback as ClientEventListener<any>);
    return () => {
      this.off(eventName, callback);
    };
  };

  /**
   * off - Remove the event handler
   */
  off = <E extends keyof AllClientEvents>(
    eventName: E,
    callback: ClientEventListener<E>,
  ) => {
    if (!this.listeners[eventName]) {
      this.listeners[eventName] = [];
    }

    this.logger.debug(`Removing listener for ${eventName} event`);
    this.listeners[eventName] = this.listeners[eventName]?.filter(
      (value) => value !== callback,
    );
  };

  /**
   * sets up the this.connectionIdPromise
   */
  _setupConnectionIdPromise = () => {
    /** a promise that is resolved once connection id is set */
    this.connectionIdPromiseSafe = makeSafePromise(
      new Promise<string | undefined>((resolve, reject) => {
        this.resolveConnectionId = resolve;
        this.rejectConnectionId = reject;
      }),
    );
  };

  get connectionIdPromise() {
    return this.connectionIdPromiseSafe?.();
  }

  get isConnectionIdPromisePending() {
    return this.connectionIdPromiseSafe?.checkPending() ?? false;
  }

  get wsPromise() {
    return this.wsPromiseSafe?.();
  }

  _logApiRequest = (
    type: string,
    url: string,
    data: unknown,
    config: AxiosRequestConfig & {
      config?: AxiosRequestConfig & { maxBodyLength?: number };
    },
  ) => {
    if (this.logger.getLogLevel() !== 'trace') return;
    this.logger.trace(`client: ${type} - Request - ${url}`, {
      payload: data,
      config,
    });
  };

  _logApiResponse = <T>(
    type: string,
    url: string,
    response: AxiosResponse<T>,
  ) => {
    if (this.logger.getLogLevel() !== 'trace') return;
    this.logger.trace(
      `client:${type} - Response - url: ${url} > status ${response.status}`,
      {
        response,
      },
    );
  };

  doAxiosRequest = async <T, D = unknown>(
    type: string,
    url: string,
    data?: D,
    options: AxiosRequestConfig & {
      config?: AxiosRequestConfig & { maxBodyLength?: number };
      publicEndpoint?: boolean;
    } = {},
  ): Promise<AxiosResponse<T>> => {
    if (!options.publicEndpoint) {
      await Promise.all([
        this.tokenManager.tokenReady(),
        this.guestUserCreatePromise,
      ]);
      // we need to wait for presence of connection id before making requests
      try {
        await this.connectionIdPromise;
      } catch {
        // in case connection id was rejected
        // reconnection maybe in progress
        // we can wait for healthy connection to resolve, which rejects when 15s timeout is reached
        await this.wsConnection?._waitForHealthy();
        await this.connectionIdPromise;
      }
    }
    const isCorsSimple =
      type === 'post' &&
      typeof window !== 'undefined' &&
      /\/fast_join$/.test(url);
    const requestConfig = this._enrichAxiosOptions({
      ...options,
      corsSimple: isCorsSimple,
    });
    const requestData =
      isCorsSimple && data !== undefined && typeof data !== 'string'
        ? JSON.stringify(data)
        : data;
    try {
      let response: AxiosResponse<T>;
      this._logApiRequest(type, url, data, requestConfig);
      switch (type) {
        case 'get':
          response = await this.axiosInstance.get(url, requestConfig);
          break;
        case 'delete':
          response = await this.axiosInstance.delete(url, requestConfig);
          break;
        case 'post':
          response = await this.axiosInstance.post(
            url,
            requestData,
            requestConfig,
          );
          break;
        case 'put':
          response = await this.axiosInstance.put(url, data, requestConfig);
          break;
        case 'patch':
          response = await this.axiosInstance.patch(url, data, requestConfig);
          break;
        case 'options':
          response = await this.axiosInstance.options(url, requestConfig);
          break;
        default:
          throw new Error('Invalid request type');
      }
      this._logApiResponse<T>(type, url, response);
      this.consecutiveFailures = 0;
      return response;
    } catch (e: any /**TODO: generalize error types  */) {
      e.client_request_id = requestConfig.headers?.['x-client-request-id'];
      if (axios.isAxiosError(e)) stripCredentials(e);

      this.consecutiveFailures += 1;
      const { response } = e;
      if (!response || !isErrorResponse(response)) {
        this.logger.error(
          `client:${type} url: ${url}`,
          describeFailedRequest(e),
        );
        throw e as AxiosError<APIErrorResponse>;
      }

      const { data: responseData, status } = response;
      const isTokenExpired = responseData.code === KnownCodes.TOKEN_EXPIRED;
      if (isTokenExpired && !this.tokenManager.isStatic()) {
        this.logger.warn(
          `client:${type}: url: ${url}`,
          describeFailedRequest(e),
        );
        if (this.consecutiveFailures > 1) {
          await sleep(retryInterval(this.consecutiveFailures));
        }
        // refresh and retry the request
        await this.tokenManager.loadToken();
        return await this.doAxiosRequest<T, D>(type, url, data, options);
      } else {
        this.logger.error(
          `client:${type} url: ${url}`,
          describeFailedRequest(e),
        );
        throw new ErrorFromResponse<APIErrorResponse>({
          message: `Stream error code ${responseData.code}: ${responseData.message}`,
          code: responseData.code ?? null,
          unrecoverable: responseData.unrecoverable ?? null,
          response: response,
          status: status,
          metadata: buildRequestMetadata(response),
        });
      }
    }
  };

  dispatchEvent = (event: StreamVideoEvent) => {
    this.logger.debug(`Dispatching event: ${event.type}`, event);
    if (!this.listeners) return;

    // call generic listeners
    for (const listener of this.listeners.all || []) {
      invokeEventListener(listener, event, this.logger);
    }

    // call type specific listeners
    for (const listener of this.listeners[event.type] || []) {
      invokeEventListener(listener, event, this.logger);
    }
  };

  /**
   * @private
   */
  connect = async () => {
    if (!this.userID || !this._user) {
      throw Error(
        'Call connectUser or connectAnonymousUser before starting the connection',
      );
    }
    if (!this.clientID) throw Error('clientID is not set');

    // The StableWSConnection handles all the reconnection logic.
    this.wsConnection = new StableWSConnection(this);

    this.logger.info('StreamClient.connect: this.wsConnection.connect()');
    return await this.wsConnection.connect(this.defaultWSTimeout);
  };

  getSdkVersion = (): string =>
    this.options.clientAppIdentifier?.sdkVersion ||
    process.env.PKG_VERSION ||
    '0.0.0';

  getUserAgent = (): string => {
    if (!this.cachedUserAgent) {
      const { clientAppIdentifier = {} } = this.options;
      const {
        sdkName = 'js',
        sdkVersion = process.env.PKG_VERSION || '0.0.0',
        ...extras
      } = clientAppIdentifier;

      this.cachedUserAgent = [
        `stream-video-${sdkName}-v${sdkVersion}`,
        ...Object.entries(extras).map(([key, value]) => `${key}=${value}`),
        `client_bundle=${process.env.CLIENT_BUNDLE || (this.node ? 'node' : 'browser')}`,
      ].join('|');
    }

    return this.cachedUserAgent;
  };

  _enrichAxiosOptions = (
    options: AxiosRequestConfig & { config?: AxiosRequestConfig } & {
      publicEndpoint?: boolean;
      corsSimple?: boolean;
    } = {
      params: {},
      headers: {},
      config: {},
    },
  ): AxiosRequestConfig => {
    const token =
      options.publicEndpoint && !this.user ? undefined : this._getToken();

    const {
      params: axiosConfigParams,
      headers: axiosConfigHeaders,
      ...axiosRequestConfig
    } = this.options.axiosRequestConfig || {};

    if (options.corsSimple) {
      const authType =
        options.publicEndpoint && !this.user ? 'anonymous' : this.getAuthType();
      return {
        ...options,
        params: {
          ...options.params,
          ...axiosConfigParams,
          user_id: this.userID,
          api_key: this.key,
          'stream-auth-type': authType,
          ...(token ? { authorization: token } : {}),
        },
        headers: {
          'Content-Type': 'text/plain',
        },
        ...options.config,
        ...axiosRequestConfig,
      };
    }

    const authorization = token ? { Authorization: token } : undefined;

    if (!options.headers?.['x-client-request-id']) {
      options.headers = {
        ...options.headers,
        'x-client-request-id': generateUUIDv4(),
      };
    }

    return {
      ...options,
      params: {
        ...options.params,
        ...axiosConfigParams,
        user_id: this.userID,
        connection_id: options.params?.connection_id || this._getConnectionID(),
        api_key: this.key,
      },
      headers: {
        ...axiosConfigHeaders,
        ...options.headers,
        ...authorization,
        'stream-auth-type':
          options.publicEndpoint && !this.user
            ? 'anonymous'
            : this.getAuthType(),
        'X-Stream-Client': this.getUserAgent(),
      },
      ...options.config,
      ...axiosRequestConfig,
    };
  };

  _getToken = () => {
    if (!this.tokenManager) return null;

    return this.tokenManager.getToken();
  };

  /**
   * Checks that the coordinator WebSocket still reaches the server, even
   * when an `offline` event marked it unhealthy.
   *
   * @returns `false` without an open connection.
   */
  probeConnection = (): Promise<boolean> =>
    this.wsConnection?.probe() ?? Promise.resolve(false);

  updateNetworkConnectionStatus = (
    event: { type: 'online' | 'offline' } | Event,
  ) => {
    if (event.type === 'offline') {
      this.logger.debug('device went offline');
      this.dispatchEvent({ type: 'network.changed', online: false });
    } else if (event.type === 'online') {
      this.logger.debug('device went online');
      this.dispatchEvent({ type: 'network.changed', online: true });
    }
  };
}
