import { ScopedLogger, videoLoggerSystem } from '../logger';
import type { CallEventListener } from '../coordinator/connection/types';
import { CallingState, CallState } from '../store';
import { createSafeAsyncSubscription } from '../store/rxUtils';
import {
  ErrorCode,
  PeerType,
  TrackType,
  WebsocketReconnectStrategy,
} from '../gen/video/sfu/models/models';
import type { E2EEManager } from './e2ee/E2EEManager';
import { hasInsertableStreams } from './e2ee/transformSupport';
import { NegotiationError } from './NegotiationError';
import { StreamSfuClient } from '../StreamSfuClient';
import { AllSfuEvents, Dispatcher } from './Dispatcher';
import { withoutConcurrency } from '../helpers/concurrency';
import { StatsTracer, Tracer, traceRTCPeerConnection } from '../stats';
import { toJSON } from './helpers/iceCandiates';
import {
  BasePeerConnectionOpts,
  OnIceConnected,
  OnNoLocalCandidates,
  OnPeerConnectionStateChange,
  OnReconnectionNeeded,
  OnRemoteTrackUnmute,
  ReconnectReason,
} from './types';
import type { ClientPublishOptions } from '../types';

/**
 * A base class for the `Publisher` and `Subscriber` classes.
 * @internal
 */
export abstract class BasePeerConnection {
  protected readonly logger: ScopedLogger;
  protected readonly peerType: PeerType;
  protected readonly pc: RTCPeerConnection;
  protected readonly state: CallState;
  protected readonly dispatcher: Dispatcher;
  protected readonly clientPublishOptions?: ClientPublishOptions;
  protected readonly e2ee?: E2EEManager;
  protected tag: string;
  protected sfuClient: StreamSfuClient;

  protected onReconnectionNeeded?: OnReconnectionNeeded;
  private onIceConnected?: OnIceConnected;
  private onNoLocalCandidates?: OnNoLocalCandidates;
  private onPeerConnectionStateChange?: OnPeerConnectionStateChange;
  protected onRemoteTrackUnmute?: OnRemoteTrackUnmute;
  private readonly iceRestartDelay: number;
  protected iceHasEverConnected = false;
  private localCandidatesGathered = 0;
  private iceRestartTimeout?: NodeJS.Timeout;
  private preConnectStuckTimeout?: NodeJS.Timeout;
  private noLocalCandidatesTimeout?: NodeJS.Timeout;
  protected isIceRestarting = false;
  protected isDisposed = false;

  protected trackIdToTrackType = new Map<string, TrackType>();

  readonly tracer?: Tracer;
  readonly stats: StatsTracer;

  private subscriptions: (() => void)[] = [];
  private unsubscribeIceTrickle?: () => void;
  protected readonly lock = Math.random().toString(36).slice(2);

  /**
   * Constructs a new `BasePeerConnection` instance.
   */
  protected constructor(
    peerType: PeerType,
    {
      sfuClient,
      connectionConfig,
      state,
      dispatcher,
      onReconnectionNeeded,
      onIceConnected,
      onNoLocalCandidates,
      onPeerConnectionStateChange,
      onRemoteTrackUnmute,
      tag,
      enableTracing,
      clientPublishOptions,
      e2ee,
      iceRestartDelay = 2500,
      statsTimestampDriftThresholdMs = 0,
      precreatedPeerConnection,
    }: BasePeerConnectionOpts,
  ) {
    this.peerType = peerType;
    this.sfuClient = sfuClient;
    this.state = state;
    this.dispatcher = dispatcher;
    this.iceRestartDelay = iceRestartDelay;
    this.clientPublishOptions = clientPublishOptions;
    this.e2ee = e2ee;
    this.tag = tag;
    this.onReconnectionNeeded = onReconnectionNeeded;
    this.onIceConnected = onIceConnected;
    this.onNoLocalCandidates = onNoLocalCandidates;
    this.onPeerConnectionStateChange = onPeerConnectionStateChange;
    this.onRemoteTrackUnmute = onRemoteTrackUnmute;
    this.logger = videoLoggerSystem.getLogger(
      peerType === PeerType.SUBSCRIBER ? 'Subscriber' : 'Publisher',
      { tags: [tag] },
    );
    this.pc = this.createPeerConnection(
      connectionConfig,
      precreatedPeerConnection,
    );
    this.stats = new StatsTracer(
      this.pc,
      peerType,
      this.trackIdToTrackType,
      statsTimestampDriftThresholdMs,
    );
    if (enableTracing) {
      this.tracer = new Tracer(
        `${tag}-${peerType === PeerType.SUBSCRIBER ? 'sub' : 'pub'}`,
      );
      this.tracer.trace('create', {
        url: sfuClient.edgeName,
        ...connectionConfig,
      });
      traceRTCPeerConnection(this.pc, this.tracer.trace);
    }
  }

  private createPeerConnection = (
    connectionConfig?: RTCConfiguration,
    precreated?: RTCPeerConnection,
  ) => {
    const config: RTCConfiguration = { ...connectionConfig };
    // The legacy Insertable Streams path requires this non-standard flag.
    if (this.e2ee && hasInsertableStreams()) {
      // @ts-expect-error not part of the standard lib yet
      config.encodedInsertableStreams = true;
    }
    const pc = precreated ?? new RTCPeerConnection(config);
    pc.addEventListener('icecandidate', this.onIceCandidate);
    pc.addEventListener('icecandidateerror', this.onIceCandidateError);
    pc.addEventListener(
      'iceconnectionstatechange',
      this.onIceConnectionStateChange,
    );
    pc.addEventListener('icegatheringstatechange', this.onIceGatherChange);
    pc.addEventListener('signalingstatechange', this.onSignalingChange);
    pc.addEventListener('connectionstatechange', this.onConnectionStateChange);
    return pc;
  };

  /**
   * Disposes the `RTCPeerConnection` instance.
   */
  async dispose(): Promise<void> {
    this.isDisposed = true;
    this.detachEventHandlers();
    this.pc.close();
    this.tracer?.dispose();
  }

  /**
   * Detaches the event handlers from the `RTCPeerConnection`, and silences
   * its callbacks and pending timers, so a replaced instance can't act on
   * the call while it's kept alive (e.g. for a final stats sample).
   */
  detachEventHandlers() {
    clearTimeout(this.iceRestartTimeout);
    this.iceRestartTimeout = undefined;
    clearTimeout(this.preConnectStuckTimeout);
    this.preConnectStuckTimeout = undefined;
    clearTimeout(this.noLocalCandidatesTimeout);
    this.noLocalCandidatesTimeout = undefined;
    this.onReconnectionNeeded = undefined;
    this.onIceConnected = undefined;
    this.onNoLocalCandidates = undefined;
    this.onPeerConnectionStateChange = undefined;
    this.onRemoteTrackUnmute = undefined;
    const pc = this.pc;
    pc.removeEventListener('icecandidate', this.onIceCandidate);
    pc.removeEventListener('icecandidateerror', this.onIceCandidateError);
    pc.removeEventListener('signalingstatechange', this.onSignalingChange);
    pc.removeEventListener(
      'iceconnectionstatechange',
      this.onIceConnectionStateChange,
    );
    pc.removeEventListener('icegatheringstatechange', this.onIceGatherChange);
    pc.removeEventListener(
      'connectionstatechange',
      this.onConnectionStateChange,
    );
    this.unsubscribeIceTrickle?.();
    this.subscriptions.forEach((unsubscribe) => unsubscribe());
    this.subscriptions = [];
  }

  /**
   * Performs an ICE restart on the `RTCPeerConnection`.
   */
  protected abstract restartIce(): Promise<void>;

  /**
   * Hook allowing subclasses (such as Subscriber during fast-join direct-UDP
   * TURN fallback) to handle a pre-connect ICE `failed` transition via ICE
   * restart before BasePeerConnection escalates to a full REJOIN.
   */
  protected shouldDeferPreConnectIceFailure(): boolean {
    return false;
  }

  /**
   * Attempts to restart ICE on the `RTCPeerConnection`.
   * This method intentionally doesn't await the `restartIce()` method,
   * allowing it to run in the background and handle any errors that may occur.
   */
  protected tryRestartIce = () => {
    if (this.isDisposed) return;
    this.restartIce().catch((e) => {
      if (this.isDisposed) return;
      this.logger.error('restartICE() failed, initiating reconnect', e);
      const strategy =
        e instanceof NegotiationError &&
        e.error.code === ErrorCode.PARTICIPANT_SIGNAL_LOST
          ? WebsocketReconnectStrategy.FAST
          : WebsocketReconnectStrategy.REJOIN;
      this.onReconnectionNeeded?.(
        strategy,
        ReconnectReason.RESTART_ICE_FAILED,
        this.peerType,
      );
    });
  };

  /**
   * Handles events synchronously.
   * Consecutive events are queued and executed one after the other.
   */
  protected on = <E extends keyof AllSfuEvents>(
    event: E,
    fn: CallEventListener<E>,
  ): void => {
    const getTag = () => this.tag;
    this.subscriptions.push(
      this.dispatcher.on(event, getTag, (e) => {
        const lockKey = this.eventLockKey(event);
        withoutConcurrency(lockKey, async () => fn(e)).catch((err) => {
          if (this.isDisposed) return;
          this.logger.warn(`Error handling ${event}`, err);
        });
      }),
    );
  };

  /**
   * Returns the per-event `withoutConcurrency` tag used to serialize the
   * dispatcher handler for `event` on this peer connection.
   */
  protected eventLockKey = (event: keyof AllSfuEvents): string => {
    return `pc.${this.lock}.${event}`;
  };

  /**
   * Appends the trickled ICE candidates to the `RTCPeerConnection`.
   */
  protected addTrickledIceCandidates = () => {
    // Declare the ICE generation this negotiation established so the buffer
    // only replays candidates of the current generation.
    const { iceTrickleBuffer } = this.sfuClient;
    const sdp = this.pc.remoteDescription?.sdp;
    iceTrickleBuffer.updateActiveGeneration(this.peerType, sdp);

    const { subscriber, publisher } = iceTrickleBuffer;
    const observable =
      this.peerType === PeerType.SUBSCRIBER
        ? subscriber.candidates
        : publisher.candidates;

    this.unsubscribeIceTrickle?.();
    this.unsubscribeIceTrickle = createSafeAsyncSubscription(
      observable,
      async (candidate) => {
        return this.pc.addIceCandidate(candidate).catch((e) => {
          if (this.isDisposed) return;
          this.logger.warn(`ICE candidate error`, e, candidate);
        });
      },
    );
  };

  /**
   * Sets the SFU client to use.
   *
   * @param sfuClient the SFU client to use.
   */
  setSfuClient = (sfuClient: StreamSfuClient) => {
    this.sfuClient = sfuClient;
    this.tag = sfuClient.tag;
    this.onSfuClientChanged();
  };

  protected onSfuClientChanged(): void {}

  /**
   * Returns the result of the `RTCPeerConnection.getStats()` method
   * @param selector an optional `MediaStreamTrack` to get the stats for.
   */
  getStats = (selector?: MediaStreamTrack | null) => {
    return this.pc.getStats(selector);
  };

  /**
   * Maps the given track ID to the corresponding track type.
   */
  getTrackType = (trackId: string): TrackType | undefined => {
    return this.trackIdToTrackType.get(trackId);
  };

  /**
   * Returns `true` once ICE has reached `connected`/`completed` at least
   * once during the lifetime of this peer connection.
   */
  hasIceEverConnected = () => this.iceHasEverConnected;

  /**
   * Returns `true` when the latest ICE gathering round completed without
   * producing a single local candidate, and none arrived within the grace
   * period after it.
   */
  hasNoLocalCandidates = () =>
    this.pc.iceGatheringState === 'complete' &&
    this.localCandidatesGathered === 0 &&
    !this.noLocalCandidatesTimeout;

  /**
   * Checks if the `RTCPeerConnection` is healthy.
   * It checks the ICE connection state and the peer connection state.
   * If either state is `failed`, `disconnected`, or `closed`,
   * it returns `false`, otherwise it returns `true`.
   */
  isHealthy = () => {
    const failedStates = new Set<
      RTCIceConnectionState | RTCPeerConnectionState
    >(['failed', 'closed']);

    const iceState = this.pc.iceConnectionState;
    const connectionState = this.pc.connectionState;
    return !failedStates.has(iceState) && !failedStates.has(connectionState);
  };

  /**
   * Whether ICE hasn't dropped: anything but `disconnected`, `failed` or
   * `closed`. A connection that never connected (`new`, `checking`) counts
   * as intact, as there is nothing to repair.
   */
  isIceIntact = () => {
    const iceState = this.pc.iceConnectionState;
    return (
      iceState !== 'disconnected' &&
      iceState !== 'failed' &&
      iceState !== 'closed'
    );
  };

  /**
   * Handles the ICECandidate event and
   * Initiates an ICE Trickle process with the SFU.
   */
  private onIceCandidate = (e: RTCPeerConnectionIceEvent) => {
    const { candidate } = e;
    if (!candidate) {
      this.logger.debug('null ice candidate');
      return;
    }
    if (candidate.candidate) {
      this.localCandidatesGathered++;
      clearTimeout(this.noLocalCandidatesTimeout);
      this.noLocalCandidatesTimeout = undefined;
    }
    // the SFU is ICE-lite and learns the address from the checks
    if (this.sfuClient.isFastJoined) return;

    const iceCandidate = toJSON(candidate);
    this.sfuClient
      .iceTrickle({ peerType: this.peerType, iceCandidate })
      .catch((err) => {
        if (this.isDisposed) return;
        this.logger.warn(`ICETrickle failed`, err);
      });
  };

  /**
   * Handles the ConnectionStateChange event.
   */
  private onConnectionStateChange = async () => {
    const state = this.pc.connectionState;
    this.logger.debug(`Connection state changed`, state);
    this.fireOnPeerConnectionStateChange({
      stateType: 'peerConnection',
      state,
    });
    if (this.tracer && (state === 'connected' || state === 'failed')) {
      try {
        // Sample stats into the delivery chain at connect/fail. The reporter
        // ships and commits the un-acked chain, so we must not trace the delta
        // separately here (that would double-send it and corrupt the chain).
        await this.stats.takeSample();
      } catch (err) {
        this.tracer.trace('getstatsOnFailure', (err as Error).toString());
      }
    }

    if (this.isDisposed) return;

    // we can't recover from a failed connection state (contrary to ICE)
    if (state === 'failed') {
      const { callingState } = this.state;
      if (
        callingState === CallingState.OFFLINE ||
        callingState === CallingState.RECONNECTING ||
        (callingState === CallingState.JOINING && this.iceHasEverConnected) ||
        this.isIceRestarting
      ) {
        return;
      }
      if (!this.iceHasEverConnected && this.shouldDeferPreConnectIceFailure()) {
        this.logger.info(
          'PeerConnection failed before connected while TURN fallback is pending, deferring REJOIN',
        );
        return;
      }
      const reason = this.iceHasEverConnected
        ? ReconnectReason.CONNECTION_FAILED
        : ReconnectReason.ICE_NEVER_CONNECTED;
      clearTimeout(this.preConnectStuckTimeout);
      this.preConnectStuckTimeout = undefined;
      this.onReconnectionNeeded?.(
        WebsocketReconnectStrategy.REJOIN,
        reason,
        this.peerType,
      );
      return;
    }

    this.handleConnectionStateUpdate(state);
  };

  /**
   * Handles the ICE connection state change event.
   */
  private onIceConnectionStateChange = () => {
    const state = this.pc.iceConnectionState;
    this.logger.debug(`ICE connection state changed`, state);
    this.fireOnPeerConnectionStateChange({ stateType: 'ice', state });
    this.handleConnectionStateUpdate(state);
  };

  private fireOnPeerConnectionStateChange = (
    event:
      | { stateType: 'ice'; state: RTCIceConnectionState }
      | { stateType: 'peerConnection'; state: RTCPeerConnectionState },
  ) => {
    try {
      this.onPeerConnectionStateChange?.({
        peerType: this.peerType,
        iceConnectionState: this.pc.iceConnectionState,
        ...event,
      });
    } catch (err) {
      this.logger.warn('onPeerConnectionStateChange listener threw', err);
    }
  };

  private handleConnectionStateUpdate = (
    state: RTCIceConnectionState | RTCPeerConnectionState,
  ) => {
    if (this.isDisposed) return;

    // Fire `onIceConnected` exactly once per peer-connection lifetime, the
    // first time ICE reaches `connected`/`completed` end-to-end. Recorded
    // ahead of the guards below so a connection established while offline,
    // reconnecting or restarting ICE is not missed. Used by `Call` to reset
    // the unsupported-network failure counter only after WebRTC has actually
    // recovered, not merely on SFU join.
    if (
      (state === 'connected' || state === 'completed') &&
      !this.iceHasEverConnected
    ) {
      this.iceHasEverConnected = true;
      this.onIceConnected?.(this.peerType);
    }
    const { callingState } = this.state;
    if (callingState === CallingState.OFFLINE) return;
    if (callingState === CallingState.RECONNECTING) return;
    // During a REJOIN, Call.doJoin sets CallingState.JOINING while awaiting
    // coordinator /join and SFU WS join before disposing the old peer
    // connections. Ignore disconnect/failure transitions on an already-connected
    // superseded PC so it does not call restartICE() against an evicted session.
    if (
      callingState === CallingState.JOINING &&
      this.iceHasEverConnected &&
      (state === 'disconnected' || state === 'failed')
    ) {
      return;
    }

    // do nothing when ICE is restarting
    if (this.isIceRestarting) return;

    // Pre-connect handling: ICE has never reached `connected`/`completed`.
    // Restart is futile here (the data plane was never established), but
    // these two terminal-ish states need different treatment:
    // - `failed` is terminal, escalate to REJOIN so a new SFU/credentials
    //   /PC configuration gets a chance, and let `Call.reconnect` count
    //   this toward the unsupported-network budget.
    // - `disconnected` is transient, the browser may yet move back to
    //   `checking`/`connected`. Don't restart, don't escalate; wait it
    //   out. If it ultimately fails, ICE will transition to `failed` and
    //   the branch above will take over.
    if (!this.iceHasEverConnected) {
      if (state === 'failed') {
        if (this.shouldDeferPreConnectIceFailure()) {
          this.logger.info(
            'ICE failed before connected while TURN fallback is pending, deferring REJOIN',
          );
          return;
        }
        this.logger.info('ICE failed before connected, escalating to REJOIN');
        clearTimeout(this.preConnectStuckTimeout);
        this.preConnectStuckTimeout = undefined;
        this.onReconnectionNeeded?.(
          WebsocketReconnectStrategy.REJOIN,
          ReconnectReason.ICE_NEVER_CONNECTED,
          this.peerType,
        );
        return;
      }
      if (state === 'disconnected') {
        this.logger.info('ICE disconnected before connected, wait to recover');
        // Watchdog: if the browser stays in `disconnected` without ever
        // reaching `connected` or transitioning to `failed`, escalate to
        // REJOIN ourselves so we don't wait silently forever. Rare but
        // observed on flaky mobile networks.
        clearTimeout(this.preConnectStuckTimeout);
        this.preConnectStuckTimeout = setTimeout(() => {
          if (
            !this.iceHasEverConnected &&
            this.pc.iceConnectionState === 'disconnected'
          ) {
            this.logger.info(
              'ICE stuck in pre-connect disconnected, escalating to REJOIN',
            );
            this.onReconnectionNeeded?.(
              WebsocketReconnectStrategy.REJOIN,
              ReconnectReason.ICE_NEVER_CONNECTED,
              this.peerType,
            );
          }
        }, this.iceRestartDelay * 2);
        return;
      }
    }

    switch (state) {
      case 'failed':
        // in the `failed` state, we try to restart ICE immediately
        this.logger.info('restartICE due to failed connection');
        this.tryRestartIce();
        break;

      case 'disconnected':
        // in the `disconnected` state, we schedule a restartICE() after a delay
        // as the browser might recover the connection in the meantime
        this.logger.info('disconnected connection, scheduling restartICE');
        clearTimeout(this.iceRestartTimeout);
        this.iceRestartTimeout = setTimeout(() => {
          if (this.isDisposed) return;
          const cs = this.state.callingState;
          if (
            cs === CallingState.OFFLINE ||
            cs === CallingState.RECONNECTING ||
            (cs === CallingState.JOINING && this.iceHasEverConnected)
          ) {
            return;
          }
          const currentState = this.pc.iceConnectionState;
          if (currentState === 'disconnected' || currentState === 'failed') {
            this.tryRestartIce();
          }
        }, this.iceRestartDelay);
        break;

      case 'connected':
      case 'completed':
        // clear any scheduled restartICE since the connection is healthy
        if (this.iceRestartTimeout) {
          this.logger.info('connected connection, canceling restartICE');
          clearTimeout(this.iceRestartTimeout);
          this.iceRestartTimeout = undefined;
        }
        // clear the pre-connect watchdog if it was armed
        clearTimeout(this.preConnectStuckTimeout);
        this.preConnectStuckTimeout = undefined;
        break;
    }
  };

  /**
   * Handles the ICE candidate error event.
   */
  private onIceCandidateError = (e: Event) => {
    const errorMessage =
      e instanceof RTCPeerConnectionIceErrorEvent
        ? `${e.errorCode}: ${e.errorText}`
        : e;
    this.logger.debug('ICE Candidate error', errorMessage);
  };

  /**
   * Handles the ICE gathering state change event.
   */
  private onIceGatherChange = () => {
    const state = this.pc.iceGatheringState;
    this.logger.debug(`ICE Gathering State`, state);
    if (state === 'gathering') {
      this.localCandidatesGathered = 0;
      clearTimeout(this.noLocalCandidatesTimeout);
      this.noLocalCandidatesTimeout = undefined;
    } else if (
      state === 'complete' &&
      this.localCandidatesGathered === 0 &&
      !this.iceHasEverConnected
    ) {
      clearTimeout(this.noLocalCandidatesTimeout);
      this.noLocalCandidatesTimeout = setTimeout(() => {
        this.noLocalCandidatesTimeout = undefined;
        this.logger.info('ICE gathering completed without local candidates');
        this.onNoLocalCandidates?.(this.peerType);
      }, 2000);
    }
  };

  /**
   * Handles the signaling state change event.
   */
  private onSignalingChange = () => {
    this.logger.debug(`Signaling state changed`, this.pc.signalingState);
  };
}
