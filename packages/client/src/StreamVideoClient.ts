import { Call } from './Call';
import { VideoApi } from './gen/coordinator/video/VideoApi';
import { ApiClient } from './coordinator/connection/api-client';
import { StreamClient } from './coordinator/connection/client';
import { isFinalConnectionError } from './coordinator/connection/socket';
import { CallingState, ClientState } from './store';
import type {
  CallCreatedEvent,
  CallRingEvent,
  ConnectedEvent,
  QueryAggregateCallStatsRequest,
  QueryCallStatsRequest,
  QueryCallsRequest,
} from './gen/coordinator';
import type {
  CreateDeviceRequest,
  CreateGuestRequest,
  ListDevicesResponse,
  Response,
} from './gen/shims';
import {
  AllClientEvents,
  ClientEventListener,
  ErrorFromResponse,
  StreamClientOptions,
  TokenOrProvider,
  User,
  UserWithId,
} from './coordinator/connection/types';
import type { CallConstructor, StreamVideoClientOptions } from './types';
import {
  retryInterval,
  sleep,
  timeboxed,
} from './coordinator/connection/utils';
import {
  createCoordinatorClient,
  createTokenOrProvider,
  getCallInitConcurrencyTag,
  getInstanceKey,
} from './helpers/clientUtils';
import { logToConsole, ScopedLogger, videoLoggerSystem } from './logger';
import { withoutConcurrency } from './helpers/concurrency';
import { enableTimerWorker } from './timers';
import { ClientEventReporter } from './reporting';
import { reconcileRingState } from './ringing';

/**
 * A `StreamVideoClient` instance lets you communicate with our API, and authenticate users.
 */
const DEVICES_PATH = '/api/v2/devices';

// Android's internal cleanup has a 2s grace period; allow an extra 300ms here.
const NATIVE_CLIENT_TERMINATION_TIMEOUT_MS = 2_300;

// The most calls a single query returns, and therefore watches.
const REWATCH_PAGE_SIZE = 100;

export class StreamVideoClient {
  /**
   * The reactive state of this client.
   * You can subscribe to changes of the different state variables.
   */
  readonly state = new ClientState();
  readonly logger: ScopedLogger;

  /**
   * The generated API for all coordinator operations.
   */
  readonly api: VideoApi;

  readonly streamClient: StreamClient;
  private readonly apiClient: ApiClient;
  private readonly clientEventReporter: ClientEventReporter;

  private effectsRegistered = false;
  private eventHandlersToUnregister: Array<() => void> = [];
  private readonly connectionConcurrencyTag = Symbol(
    'connectionConcurrencyTag',
  );

  private static _instances = new Map<string, StreamVideoClient>();
  private rejectCallWhenBusy = false;

  /**
   * You should create only one instance of `StreamVideoClient`.
   */
  constructor(apiKey: string, opts?: StreamClientOptions);
  constructor(args: StreamVideoClientOptions);
  constructor(
    apiKeyOrArgs: string | StreamVideoClientOptions,
    opts?: StreamClientOptions,
  ) {
    const apiKey =
      typeof apiKeyOrArgs === 'string' ? apiKeyOrArgs : apiKeyOrArgs.apiKey;
    const clientOptions =
      typeof apiKeyOrArgs === 'string' ? opts : apiKeyOrArgs.options;

    if (clientOptions?.enableTimerWorker) enableTimerWorker();

    const { default: defaultLogOptions, ...scopedLogOptions } =
      clientOptions?.logOptions ?? {};
    videoLoggerSystem.configureLoggers({
      ...scopedLogOptions,
      default: { sink: logToConsole, level: 'warn', ...defaultLogOptions },
    });

    const streamClient = createCoordinatorClient(apiKey, clientOptions);
    this.streamClient = streamClient;
    this.apiClient = new ApiClient(streamClient);
    this.api = new VideoApi(this.apiClient);

    this.logger = videoLoggerSystem.getLogger('client');
    this.rejectCallWhenBusy = clientOptions?.rejectCallWhenBusy ?? false;

    this.clientEventReporter = new ClientEventReporter({
      streamClient: this.streamClient,
      enabled: clientOptions?.clientEventsReportingEnabled ?? true,
    });

    if (typeof apiKeyOrArgs !== 'string' && apiKeyOrArgs.user) {
      const user = apiKeyOrArgs.user;
      if (user.type === 'anonymous') user.id = '!anon';
      if (user.id) this.registerClientInstance(apiKey, user);

      const tokenOrProvider = createTokenOrProvider(apiKeyOrArgs);
      this.connectUser(user, tokenOrProvider).catch((err) => {
        this.logger.error('Failed to connect', err);
      });
    }
  }

  /**
   * Gets or creates a StreamVideoClient instance based on the given options.
   */
  static getOrCreateInstance(
    args: StreamVideoClientOptions & { user: User },
  ): StreamVideoClient {
    const { apiKey, user, token, tokenProvider } = args;
    if (!user.id && user.type !== 'anonymous') {
      throw new Error('user.id is required for a non-anonymous user');
    }

    if (
      !token &&
      !tokenProvider &&
      user.type !== 'anonymous' &&
      user.type !== 'guest'
    ) {
      throw new Error(
        'tokenProvider or token is required for a authenticated users',
      );
    }

    return (
      StreamVideoClient._instances.get(getInstanceKey(apiKey, user)) ||
      new StreamVideoClient(args)
    );
  }

  private registerClientInstance = (apiKey: string, user: User) => {
    const instanceKey = getInstanceKey(apiKey, user);
    if (StreamVideoClient._instances.has(instanceKey)) {
      this.logger.warn(
        `A StreamVideoClient already exists for ${user.id}; Prefer using getOrCreateInstance method`,
      );
    }
    StreamVideoClient._instances.set(instanceKey, this);
  };

  private registerEffects = () => {
    if (this.effectsRegistered) return;

    this.eventHandlersToUnregister.push(
      this.on('call.created', (event) => this.initCallFromEvent(event)),
      this.on('call.ring', (event) => this.initCallFromEvent(event)),
      this.on('connection.changed', (event) => {
        if (!event.online) return;

        const callsToReWatch = [
          ...new Set(
            [
              ...this.state.calls.filter((call) => call.watching),
              ...this.state.getCallsWatchedAfterLeave(),
            ].map((call) => call.cid),
          ),
        ];
        // a query watches only the calls of the page it returns
        for (let i = 0; i < callsToReWatch.length; i += REWATCH_PAGE_SIZE) {
          const page = callsToReWatch.slice(i, i + REWATCH_PAGE_SIZE);
          this.rewatchCalls(page).catch((err) => {
            this.logger.error('Failed to re-watch calls', err);
          });
        }
      }),
    );

    this.effectsRegistered = true;
  };

  /**
   * Initializes a call from a call created or ringing event.
   * @param e the event.
   */
  private initCallFromEvent = async (e: CallCreatedEvent | CallRingEvent) => {
    try {
      const concurrencyTag = getCallInitConcurrencyTag(e.call_cid);
      await withoutConcurrency(concurrencyTag, async () => {
        const inUse = this.state.getCall(e.call_cid);

        if (e.type !== 'call.ring') {
          // also a call that is in use without being listed yet, e.g. the
          // call the app just created to ring somebody
          let call = inUse;
          if (!call) {
            call = new Call({
              videoApi: this.api,
              streamClient: this.streamClient,
              clientEventReporter: this.clientEventReporter,
              type: e.call.type,
              id: e.call.id,
              members: e.members,
              clientState: this.state,
            });
            this.state.addCall(call);
          }
          call.state.updateFromCallResponse(e.call);
          // no-op for a call that is listed already
          this.state.registerCall(call);
          return;
        }

        const ring = e as CallRingEvent;
        // A ring uses the call that already rings, or that the client lists.
        // A call the app only holds stays as it is: the ring gets a call of
        // its own, which is the call in use from then on.
        const existing =
          inUse && (inUse.ringing || this.state.calls.includes(inUse))
            ? inUse
            : undefined;

        if (this.shouldRejectCall(e.call_cid)) {
          if (existing) {
            this.logger.info(
              `Leaving call with busy reject reason ${existing.cid} because user is busy`,
            );
            // remove the instance from the state store
            await existing.leave();
          }
          this.logger.info(`Rejecting call ${e.call_cid} because user is busy`);
          // without an existing call, nobody will hold this one: it never
          // becomes the call in use, the reject api is enough
          const call =
            existing ??
            new Call({
              videoApi: this.api,
              streamClient: this.streamClient,
              clientEventReporter: this.clientEventReporter,
              type: e.call.type,
              id: e.call.id,
              members: e.members,
              clientState: this.state,
              ringing: true,
            });
          // leave() cleared the ring id: the reject must name this ring
          call.setRingId(ring.ring_id);
          // explicitly reject the call with busy reason as calling state was not ringing before and leave would not call it therefore
          await call.reject({ reason: 'busy' });
          return;
        }

        const call =
          existing ?? this.createRingingCall(e.call.type, e.call.id, e.members);
        await call.updateFromRingingEvent(ring);
        await call.get();
      });
    } catch (err) {
      this.logger.error(`Failed to init call from event ${e.type}`, err);
    }
  };

  /**
   * Queries per-call stats.
   *
   * @param data the query data.
   */
  queryCallStats = (data: QueryCallStatsRequest = {}) => {
    return this.api.queryCallStats(data);
  };

  /**
   * Queries aggregated call stats.
   *
   * @param data the query data.
   */
  queryAggregateCallStats = (data: QueryAggregateCallStatsRequest = {}) => {
    return this.api.queryAggregateCallStats(data);
  };

  /**
   * Queries the API for calls matching the given filters.
   * @param data the query data.
   */
  private doQueryCalls = (data: QueryCallsRequest) => {
    return this.api.queryCalls(data);
  };

  /**
   * Rewatches the given calls with retry logic.
   * @param callsToReWatch array of call IDs to rewatch
   */
  private rewatchCalls = async (callsToReWatch: string[]): Promise<void> => {
    this.logger.info(`Rewatching calls ${callsToReWatch.join(', ')}`);
    const maxRetries = 3;
    for (let attempt = 0; attempt < maxRetries; attempt++) {
      try {
        this.logger.info(
          `Rewatching calls ${callsToReWatch.join(', ')} attempt ${attempt + 1}`,
        );

        const response = await this.doQueryCalls({
          watch: true,
          limit: REWATCH_PAGE_SIZE,
          filter_conditions: { cid: { $in: callsToReWatch } },
        });

        for (const c of response.calls) {
          for (const watched of this.state.getCallsWatchedAfterLeave()) {
            if (watched.cid === c.call.cid) {
              watched.updateFromCallStateResponse(c);
            }
          }

          const call = this.state.findCall(c.call.type, c.call.id);

          if (call) {
            call.updateFromCallStateResponse(c);
            // ring events missed while the WS was down aren't replayed
            reconcileRingState(call, 'ring-poll-api').catch((err) => {
              call.logger.error(
                'Failed to reconcile the ring state after rewatch',
                err,
              );
            });
          }
        }

        return;
      } catch (err) {
        if (err instanceof ErrorFromResponse && err.unrecoverable) {
          throw err;
        }

        this.logger.warn(
          `Failed to re-watch calls (attempt ${attempt + 1}/${maxRetries}), retrying.`,
          err,
        );

        if (attempt === maxRetries - 1) {
          throw err;
        }
      }

      await sleep(retryInterval(attempt));
    }
  };

  /**
   * Connects the given user to the client.
   *
   * @param user the user to connect.
   * @param tokenOrProvider a token or a function that returns a token.
   */
  connectUser = async (
    user: User,
    tokenOrProvider?: TokenOrProvider,
  ): Promise<void | ConnectedEvent> => {
    if (user.type === 'anonymous') {
      user.id = '!anon';
      return this.connectAnonymousUser(user as UserWithId, tokenOrProvider);
    }

    const reporter = this.clientEventReporter;
    reporter.startCoordinatorConnection(user.id);

    const connectUserResponse = await withoutConcurrency(
      this.connectionConcurrencyTag,
      async () => {
        const client = this.streamClient;
        const { onConnectUserError, persistUserOnConnectionFailure } =
          client.options;
        let { maxConnectUserRetries = 5 } = client.options;
        maxConnectUserRetries = Math.max(maxConnectUserRetries, 1);

        const errorQueue: Error[] = [];
        for (let attempt = 0; attempt < maxConnectUserRetries; attempt++) {
          try {
            this.logger.trace(`Connecting user (${attempt})`, user);
            return await reporter.trackCoordinatorWs(() =>
              user.type === 'guest'
                ? client.connectGuestUser(user)
                : client.connectUser(user, tokenOrProvider),
            );
          } catch (err) {
            this.logger.warn(`Failed to connect a user (${attempt})`, err);
            errorQueue.push(err as Error);
            if (
              attempt === maxConnectUserRetries - 1 ||
              isFinalConnectionError(err)
            ) {
              reporter.closeCoordinatorWs();
              onConnectUserError?.(err as Error, errorQueue);
              throw err;
            }

            // we need to force to disconnect the user if the client is
            // configured to persist the user on connection failure
            if (persistUserOnConnectionFailure) {
              await client.disconnectUser();
            }

            await sleep(retryInterval(attempt));
          }
        }
      },
    );

    // connectUserResponse will be void if connectUser called twice for the same user
    if (connectUserResponse?.me) {
      this.state.setConnectedUser(connectUserResponse.me);
    }

    this.registerEffects();

    return connectUserResponse;
  };

  /**
   * Leaves every call this client still tracks. Runs while the coordinator
   * connection is alive, so that the leave requests each call sends reach the
   * backend.
   */
  private leaveAllCalls = async () => {
    for (const call of this.state.getAllCalls()) {
      call.stopWatching();
      if (call.state.callingState !== CallingState.LEFT) {
        this.logger.info(`User disconnected, leaving call: ${call.cid}`);
        await call
          .leave({ message: 'client.disconnectUser() called' })
          .catch((err) => {
            this.logger.error(`Error leaving call: ${call.cid}`, err);
          });
      }
      this.state.removeCall(call);
    }
  };

  /**
   * Disconnects the currently connected user from the client.
   * Leaves every call the user is still in, and updates `client.state`accordingly.
   *
   * @param timeout Max number of ms, to wait for close event of websocket, before forcefully assuming successful disconnection.
   */
  disconnectUser = async (timeout?: number) => {
    await withoutConcurrency(this.connectionConcurrencyTag, async () => {
      const { user, key } = this.streamClient;
      if (!user) return;

      await this.leaveAllCalls();
      await this.streamClient.disconnectUser(timeout);

      if (user.id) {
        StreamVideoClient._instances.delete(getInstanceKey(key, user));
      }
      this.eventHandlersToUnregister.forEach((unregister) => unregister());
      this.eventHandlersToUnregister = [];
      this.effectsRegistered = false;
      this.state.setConnectedUser(undefined);

      try {
        // Native termination must not indefinitely block the connection queue.
        await timeboxed(
          [
            Promise.resolve(
              globalThis.streamRNVideoSDK?.callingX?.terminateClient?.(),
            ),
          ],
          NATIVE_CLIENT_TERMINATION_TIMEOUT_MS,
        );
      } catch (error) {
        this.logger.error(
          'Failed to terminate the native calling client',
          error,
        );
      }
    });
  };

  /**
   * You can subscribe to WebSocket events provided by the API.
   * To remove a subscription, call the `off` method or, execute the returned unsubscribe function.
   * Please note that subscribing to WebSocket events is an advanced use-case,
   * for most use-cases it should be enough to watch for changes in the reactive
   * `client.state`.
   *
   * @param eventName the event name or 'all'.
   * @param callback the callback which will be called when the event is emitted.
   * @returns an unsubscribe function.
   */
  on = <E extends keyof AllClientEvents>(
    eventName: E,
    callback: ClientEventListener<E>,
  ) => {
    return this.streamClient.on(eventName, callback);
  };

  /**
   * Remove subscription for WebSocket events that were created by the `on` method.
   *
   * @param eventName the event name.
   * @param callback the callback which was passed to the `on` method.
   */
  off = <E extends keyof AllClientEvents>(
    eventName: E,
    callback: ClientEventListener<E>,
  ) => {
    return this.streamClient.off(eventName, callback);
  };

  /**
   * Returns the call with the given type and id.
   *
   * While a call is in use, everyone who asks for it gets the same
   * {@link Call} object: the app, incoming ring and call created events, push
   * notifications, and {@link queryCalls}. Leaving the call ends that: the
   * object you hold can still be used again, but the next one who asks gets a
   * new object.
   *
   * @param type the type of the call.
   * @param id the id of the call.
   * @param options additional options for call creation.
   */
  call = (
    type: string,
    id: string,
    options: {
      /**
       * Keeps the state of the call following the backend after
       * {@link Call.leave}, until {@link Call.stopWatching}. Without it,
       * leaving the call stops the updates.
       *
       * The call object is shared: once asked for, it holds for everyone who
       * uses this call, until `stopWatching()`.
       */
      watchAfterLeave?: boolean;
    } = {},
  ) => {
    let call = this.state.getCall(`${type}:${id}`);
    if (!call) {
      call = new Call({
        videoApi: this.api,
        streamClient: this.streamClient,
        clientEventReporter: this.clientEventReporter,
        type,
        id,
        clientState: this.state,
      });
      this.state.addCall(call);
    }
    if (options.watchAfterLeave) call.keepWatchingAfterLeave();
    return call;
  };

  /**
   * Constructs a ringing `Call`, and makes it the call in use for its cid.
   * A call that was in use for it without ringing stays with whoever holds it.
   */
  private createRingingCall = (
    type: string,
    id: string,
    members?: CallConstructor['members'],
  ) => {
    const inUse = this.state.getCall(`${type}:${id}`);
    if (inUse) this.state.removeCall(inUse);
    const call = new Call({
      videoApi: this.api,
      streamClient: this.streamClient,
      clientEventReporter: this.clientEventReporter,
      type,
      id,
      members,
      clientState: this.state,
      ringing: true,
    });
    this.state.addCall(call);
    return call;
  };

  /**
   * Creates a new guest user with the given data.
   *
   * @param data the data for the guest user.
   */
  createGuestUser = async (data: CreateGuestRequest) => {
    return this.streamClient.createGuestUser(data);
  };

  /**
   * Queries calls and returns them as live {@link Call} instances, applying the
   * device config and, with `watch: true`, setting up and registering each one.
   *
   * @param data the query data.
   * @param opts additional options, for tweaking the API behavior.
   */
  queryCalls = async (
    data: QueryCallsRequest = {},
    opts: { withDisabledDevices?: boolean } = {},
  ) => {
    const { withDisabledDevices = true } = opts;
    const response = await this.doQueryCalls(data);
    const calls = [];
    for (const c of response.calls) {
      let call = this.state.getCall(c.call.cid);
      if (call) {
        call.state.updateFromCallResponse(c.call);
        call.state.setOwnCapabilities(c.own_capabilities);
        // A query returns the first few members only: a call that has its
        // members keeps them, a call that was never loaded gets these.
        if (call.state.members.length === 0) {
          call.state.setMembers(c.members);
        }
      } else {
        call = new Call({
          videoApi: this.api,
          streamClient: this.streamClient,
          clientEventReporter: this.clientEventReporter,
          type: c.call.type,
          id: c.call.id,
          members: c.members,
          ownCapabilities: c.own_capabilities,
          clientState: this.state,
        });
        // a call that is only listed isn't in use, a watched one is
        if (data.watch) this.state.addCall(call);
        call.state.updateFromCallResponse(c.call);
        await call.applyDeviceConfig(c.call.settings, {
          publish: false,
          withDisabledDevices,
        });
      }
      if (data.watch) {
        call.watching = true;
        call.keepWatchingAfterLeave();
        await call.setup();
        this.state.registerCall(call);
      }
      calls.push(call);
    }
    return {
      ...response,
      calls: calls,
    };
  };

  /**
   * Returns a list of available data centers available for hosting calls.
   */
  edges = async () => {
    return this.api.getEdges();
  };

  /**
   * Adds a push device for the connected user.
   *
   * @param data the device token, push provider, and optional device settings.
   */
  addDevice = async (data: CreateDeviceRequest) => {
    return await this.apiClient.sendRequest<Response>(
      'POST',
      DEVICES_PATH,
      undefined,
      undefined,
      data,
    );
  };

  /**
   * Adds a VoIP push device for the connected user.
   *
   * @param data the device token, push provider, and optional device settings.
   */
  addVoipDevice = async (data: Omit<CreateDeviceRequest, 'voip_token'>) => {
    return await this.addDevice({ ...data, voip_token: true });
  };

  /**
   * getDevices - Returns the devices associated with the current user.
   */
  getDevices = async () => {
    return await this.apiClient.sendRequest<ListDevicesResponse>(
      'GET',
      DEVICES_PATH,
    );
  };

  /**
   * removeDevice - Removes the device with the given id.
   */
  removeDevice = async ({ id }: Pick<CreateDeviceRequest, 'id'>) => {
    return await this.apiClient.sendRequest<Response>(
      'DELETE',
      DEVICES_PATH,
      undefined,
      { id },
    );
  };

  /**
   * A callback that can be used to create ringing calls from push notifications. If the call already exists, it will do nothing.
   * @param call_cid
   * @returns
   */
  onRingingCall = async (call_cid: string) => {
    return withoutConcurrency(getCallInitConcurrencyTag(call_cid), async () => {
      // if we find the call and is already ringing, we don't need to create a new call
      // as client would have received the call.ring state because the app had WS alive when receiving push notifications
      const inUse = this.state.getCall(call_cid);
      if (inUse?.ringing) return inUse;

      // if not it means that WS is not alive when receiving the push notifications and we need to fetch the call.
      // A call the app holds without ringing stays as it is: the ring gets a
      // call of its own, which is the call in use from then on.
      const [callType, callId] = call_cid.split(':');
      const call = this.createRingingCall(callType, callId);
      try {
        await call.get();
      } catch (err) {
        // nobody got this call: the next push for it starts over
        this.state.removeCall(call);
        if (inUse) this.state.addCall(inUse);
        throw err;
      }
      return call;
    });
  };

  /**
   * Connects the given anonymous user to the client.
   *
   * @param user the user to connect.
   * @param tokenOrProvider a token or a function that returns a token.
   */
  private connectAnonymousUser = async (
    user: UserWithId,
    tokenOrProvider: TokenOrProvider,
  ) => {
    return withoutConcurrency(this.connectionConcurrencyTag, () =>
      this.streamClient.connectAnonymousUser(user, tokenOrProvider),
    );
  };

  private shouldRejectCall = (currentCallId: string) => {
    if (!this.rejectCallWhenBusy) return false;
    return this.state.calls.some(
      (c) =>
        c.cid !== currentCallId &&
        c.ringing &&
        c.state.callingState !== CallingState.IDLE &&
        c.state.callingState !== CallingState.LEFT &&
        c.state.callingState !== CallingState.RECONNECTING_FAILED,
    );
  };
}
