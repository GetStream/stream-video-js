import type {
  AxiosError,
  AxiosInstance,
  AxiosRequestConfig,
  AxiosResponse,
} from 'axios';
import axios, { AxiosHeaders } from 'axios';
import https from 'https';
import { CoordinatorSocket, NetworkMonitor, TokenManager } from '@stream-io/ws';
import {
  addConnectionEventListeners,
  generateUUIDv4,
  invokeEventListener,
  isErrorResponse,
  isFunction,
  KnownCodes,
  removeConnectionEventListeners,
  retryInterval,
  sleep,
} from './utils';
import {
  reportConnectionChanges,
  toConnectionError,
  type VideoCoordinatorSocket,
} from './socket';
import { getUserFromToken } from './signing';
import type {
  AllClientEvents,
  AllClientEventTypes,
  APIErrorResponse,
  ClientEventListener,
  ConnectAPIResponse,
  StreamClientOptions,
  StreamVideoEvent,
  TokenOrProvider,
  User,
  UserWithId,
} from './types';
import { ErrorFromResponse } from './types';
import { getLocationHint } from './location';
import { stringifyQueryParams } from './query-params';
import { buildRequestMetadata } from './api-client';
import type { ConnectedEvent } from '../../gen/coordinator';
import type { CreateGuestRequest, CreateGuestResponse } from '../../gen/shims';
import type { ScopedLogger } from '../../logger';
import { videoLoggerSystem } from '../../logger';
import { getTimers } from '../../timers';
import { isReactNative } from '../../helpers/platforms';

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
  key: string;
  listeners: Partial<
    Record<AllClientEventTypes, ClientEventListener<any>[] | undefined>
  > = {};
  logger: ScopedLogger;

  private locationHint: Promise<string> | undefined;

  node: boolean;
  options: StreamClientOptions;
  /** The sign-in in flight. Unset once it settled: the socket holds the connection from then on. */
  connectUserTask: ConnectAPIResponse | null;
  /** Bumped by every sign-in and sign-out, so that work started for one user never acts for the next. */
  private session = 0;
  /** The user's token, shared by the requests and the WebSocket. Unset while no user is connected. */
  tokenManager?: TokenManager;
  user?: UserWithId;
  private cachedUserAgent?: string;
  userID?: string;
  /** The WebSocket of the connected user. Anonymous users have none. */
  socket?: VideoCoordinatorSocket;
  private stopReportingConnectionChanges?: () => void;
  /** The device's network, read by the WebSocket. */
  readonly network: NetworkMonitor;
  consecutiveFailures: number;
  defaultWSTimeout: number;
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

    if (this.browser) {
      this.locationHint = getLocationHint(
        options?.locationHintUrl,
        options?.locationHintTimeout,
        options?.locationHintMaxAttempts,
      );
    }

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

    this.axiosInstance = axios.create({
      ...this.options,
      baseURL: this.baseURL,
      paramsSerializer: stringifyQueryParams,
    });

    this.connectUserTask = null;

    // mapping between channel groups and configs
    this.anonymous = false;
    this.persistUserOnConnectionFailure =
      this.options?.persistUserOnConnectionFailure;

    this.consecutiveFailures = 0;

    this.defaultWSTimeout = this.options.defaultWsTimeout ?? 15000;

    this.logger = videoLoggerSystem.getLogger('coordinator');

    this.network = new NetworkMonitor();
    const appForeground =
      globalThis.streamRNVideoSDK?.nativeEvents?.appForeground;
    if (isReactNative() && appForeground) {
      this.network.setPlatformReporters({
        foregroundReporter: (onForeground) =>
          appForeground.subscribe(onForeground),
      });
    }
  }

  getAuthType = () => {
    return this.anonymous ? 'anonymous' : 'jwt';
  };

  getLocationHint = async (
    hintUrl?: string,
    timeout?: number,
  ): Promise<string> => {
    const hint = await this.locationHint;
    if (!hint || hint === 'ERR') {
      this.locationHint = getLocationHint(
        hintUrl ?? this.options.locationHintUrl,
        timeout ?? this.options.locationHintTimeout,
      );
      return this.locationHint;
    }
    return hint;
  };

  _getConnectionID = () => this.socket?.currentConnectionId;

  /**
   * Whether requests are tied to a connection: true from `connectUser` until
   * `closeConnection` or `disconnectUser`, also while the WebSocket redials.
   * Calls watched in that time are watched again after each redial.
   */
  _hasConnectionID = () => {
    const kind = this.socket?.state.getLatestValue().kind;
    return !!kind && kind !== 'idle' && kind !== 'closed';
  };

  /**
   * connectUser - Set the current user and open a WebSocket connection
   *
   * @param user Data about this user. IE {name: "john"}
   * @param {TokenOrProvider} tokenOrProvider Token or provider
   *
   * @return {ConnectAPIResponse} Returns a promise that resolves when the connection is setup
   */
  connectUser = async (
    user: UserWithId,
    tokenOrProvider: TokenOrProvider,
  ): ConnectAPIResponse => {
    if (!user.id) {
      throw new Error('The "id" field on the user is missing');
    }

    /**
     * Calling connectUser multiple times is potentially the result of a  bad integration, however,
     * If the user id remains the same we don't throw error
     */
    if (this.userID === user.id && !this.anonymous) {
      if (this.connectUserTask || this._hasConnectionID()) {
        this.logger.warn(
          'Consecutive calls to connectUser is detected, ideally you should only call this function once in your app.',
        );
        // the sign-in in flight, or the connection as it is now
        return this.connectUserTask ?? this.openConnection();
      }
      // an earlier attempt failed, or its connection closed: start over
      await this.disconnectUser();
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

    const session = ++this.session;
    // we generate the client id client side
    this.userID = user.id;
    this.anonymous = false;
    try {
      this.setTokenOrProvider(tokenOrProvider, false);
    } catch (err) {
      delete this.userID;
      throw err;
    }
    this._setUser(user);

    const task = this.openConnection();
    this.connectUserTask = task;

    try {
      addConnectionEventListeners(this.updateNetworkConnectionStatus);
      return await task;
    } catch (err) {
      // a user who signed in since owns the client now
      if (session !== this.session) throw err;
      this.connectUserTask = null;
      if (this.persistUserOnConnectionFailure) {
        // cleanup client to allow the user to retry connectUser again
        await this.closeConnection();
      } else {
        await this.disconnectUser();
      }
      throw err;
    } finally {
      if (this.connectUserTask === task) this.connectUserTask = null;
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
    await this.socket?.disconnect(timeout);
  };

  /**
   * Opens the WebSocket connection of the current user, and keeps it up from then on.
   * Resolves right away when it is already connected.
   */
  openConnection = async (): Promise<ConnectedEvent | undefined> => {
    if (!this.userID || !this._user) {
      throw Error(
        'UserWithId is not set on client, use client.connectUser or client.connectAnonymousUser instead',
      );
    }
    if (this.anonymous) return;

    const socket = (this.socket ??= this.createSocket(this._user));
    try {
      const connected = await socket.connect(this.defaultWSTimeout);
      // video's own ConnectedEvent brands its nanosecond timestamps
      return connected as unknown as ConnectedEvent;
    } catch (err) {
      const state = socket.state.getLatestValue();
      throw toConnectionError(
        err,
        state.kind === 'closed' && state.reason === 'refused',
      );
    }
  };

  private createSocket = (user: UserWithId): VideoCoordinatorSocket => {
    const socket = new CoordinatorSocket<StreamVideoEvent>({
      baseUrl: this.baseURL,
      apiKey: this.key,
      userAgent: this.getUserAgent(),
      products: ['video'],
      user: {
        id: user.id,
        name: user.name,
        image: user.image,
        custom: user.custom as Record<string, unknown> | undefined,
      },
      tokens: this.tokenManager,
      logger: this.logger,
      network: this.network,
      timers: getTimers(),
      timing: { connectTimeoutMs: this.defaultWSTimeout },
    });
    socket.on('*', this.dispatchEvent);
    this.stopReportingConnectionChanges = reportConnectionChanges(
      socket,
      this.dispatchEvent,
    );
    return socket;
  };

  /**
   * Waits for the id of the live connection, which requests send along.
   * Resolves with nothing when no connection is wanted: before `connectUser`, for anonymous
   * users and after `closeConnection`. Rejects when the coordinator refused the connection for
   * good: a request sent without it would look watched while nothing arrives.
   */
  private connectionId = async (): Promise<string | undefined> => {
    const { socket } = this;
    const state = socket?.state.getLatestValue();
    if (!socket || !state || state.kind === 'idle') return undefined;
    if (state.kind === 'closed') {
      if (state.reason === 'user') return undefined;
      throw state.cause
        ? toConnectionError(state.cause, true)
        : new Error('The coordinator refused the connection');
    }

    return socket.connectionId(this.defaultWSTimeout);
  };

  /**
   * Disconnects the websocket and removes the user from client.
   *
   * @param timeout Max number of ms, to wait for close event of websocket, before forcefully assuming successful disconnection.
   *                https://developer.mozilla.org/en-US/docs/Web/API/CloseEvent
   */
  disconnectUser = async (timeout?: number) => {
    this.logger.info('client:disconnect() - Disconnecting the client');
    this.session += 1;

    // remove the user specific fields
    delete this.user;
    delete this._user;
    delete this.userID;

    this.anonymous = false;

    // detached before the wait: a user who connects meanwhile gets fresh ones
    const { socket, stopReportingConnectionChanges, tokenManager } = this;
    this.socket = undefined;
    this.connectUserTask = null;
    this.stopReportingConnectionChanges = undefined;
    this.tokenManager = undefined;
    stopReportingConnectionChanges?.();
    removeConnectionEventListeners(this.updateNetworkConnectionStatus);
    tokenManager?.reset();

    await socket?.disconnect(timeout);
    socket?.dispose();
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

    this.session += 1;
    this.anonymous = true;
    this.setTokenOrProvider(tokenOrProvider, true);
    await this.tokenManager?.getToken();

    // anonymous users open no WebSocket: their requests go without a connection id
    this._setUser(user);
  };

  /**
   * Holds the user's token, or asks `tokenOrProvider` for it from now on.
   * Throws when it is neither a token nor a token provider. Whether a token belongs to the
   * user is checked by the token manager, for the WebSocket and the requests alike.
   */
  private setTokenOrProvider = (
    tokenOrProvider: TokenOrProvider,
    isAnonymous: boolean,
  ) => {
    this.tokenManager?.reset();
    this.tokenManager = undefined;
    // an anonymous user may have no token
    if (isAnonymous && !tokenOrProvider) return;

    const validate = (token: unknown) => validateToken(token, isAnonymous);
    validate(tokenOrProvider);

    // the token manager rejects a token that is not for the connected user
    const userId = isAnonymous ? undefined : this.userID;
    if (typeof tokenOrProvider === 'string') {
      const token = tokenOrProvider;
      this.tokenManager = new TokenManager(() => token, {
        refreshable: false,
        userId,
      });
    } else if (isFunction(tokenOrProvider)) {
      const provider = tokenOrProvider;
      this.tokenManager = new TokenManager(
        async () => {
          const token = await provider();
          validate(token);
          return token;
        },
        { userId },
      );
    }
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
    if (!options.publicEndpoint && this.guestUserCreatePromise) {
      // a request made while a guest is created is the guest's
      await this.guestUserCreatePromise;
    }
    // the request belongs to the user it started with, never to one who signs in meanwhile
    const { session, tokenManager } = this;
    const signedIn = this.userID !== undefined || this.anonymous;
    const assertSameUser = (when: string, cause?: unknown) => {
      if (signedIn && session !== this.session) {
        const message = `The user was disconnected before the request was ${when}`;
        throw new Error(message, { cause });
      }
    };
    /** Waits for `promise`, then fails if the user changed meanwhile, also when it rejected for that. */
    const waitAsSameUser = async (promise: Promise<unknown>, when: string) => {
      try {
        await promise;
      } catch (err) {
        assertSameUser(when, err);
        throw err;
      }
      assertSameUser(when);
    };
    if (!options.publicEndpoint) {
      if (tokenManager) await waitAsSameUser(tokenManager.getToken(), 'sent');
      // requests carry the id of the live connection
      await waitAsSameUser(this.connectionId(), 'sent');
    }
    const requestConfig = this._enrichAxiosOptions(options);
    const sentToken = this._getToken();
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
          response = await this.axiosInstance.post(url, data, requestConfig);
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
      if (isTokenExpired && tokenManager?.refreshable) {
        this.logger.warn(
          `client:${type}: url: ${url}`,
          describeFailedRequest(e),
        );
        if (this.consecutiveFailures > 1) {
          await sleep(retryInterval(this.consecutiveFailures));
        }
        assertSameUser('retried', e);
        // refresh and retry the request; the WebSocket shares the new token
        await waitAsSameUser(tokenManager.refresh(sentToken), 'retried');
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
          response,
          status,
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
    } = {
      params: {},
      headers: {},
      config: {},
    },
  ): AxiosRequestConfig => {
    const token =
      options.publicEndpoint && !this.user ? undefined : this._getToken();
    const authorization = token ? { Authorization: token } : undefined;

    if (!options.headers?.['x-client-request-id']) {
      options.headers = {
        ...options.headers,
        'x-client-request-id': generateUUIDv4(),
      };
    }

    const {
      params: axiosConfigParams,
      headers: axiosConfigHeaders,
      ...axiosRequestConfig
    } = this.options.axiosRequestConfig || {};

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

  _getToken = () => this.tokenManager?.token;

  /**
   * Checks that the coordinator WebSocket still reaches the server, even
   * when an `offline` event marked it unhealthy.
   *
   * @returns `false` without an open connection.
   */
  probeConnection = (): Promise<boolean> =>
    this.socket?.probe() ?? Promise.resolve(false);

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

/**
 * Checks a token, or that a token provider is a function.
 * A token has to name `userId`, unless the user is anonymous.
 */
const validateToken = (tokenOrProvider: unknown, isAnonymous: boolean) => {
  if (!tokenOrProvider) {
    throw new Error('User token can not be empty');
  }
  if (typeof tokenOrProvider !== 'string' && !isFunction(tokenOrProvider)) {
    throw new Error('User token should either be a string or a function');
  }
  // the token manager checks that a connected user's token is theirs
  if (!isAnonymous || typeof tokenOrProvider !== 'string') return;

  if (!getUserFromToken(tokenOrProvider)) {
    throw new Error(
      'userToken does not have a user_id or is not matching with user.id',
    );
  }
};
