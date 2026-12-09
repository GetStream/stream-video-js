import { BasePeerConnection } from './BasePeerConnection';
import { BasePeerConnectionOpts, ReconnectReason } from './types';
import { NegotiationError } from './NegotiationError';
import {
  PeerType,
  TrackType,
  WebsocketReconnectStrategy,
} from '../gen/video/sfu/models/models';
import { SubscriberOffer } from '../gen/video/sfu/event/events';
import { toTrackType, trackTypeToParticipantStreamKey } from './helpers/tracks';
import { pushToIfMissing, removeFromIfPresent } from '../helpers/array';
import { enableStereo, removeCodecsExcept } from './helpers/sdp';
import { AdaptiveAudioJitterBufferController } from './helpers/adaptiveAudioJitterBuffer';
import { promiseWithResolvers, PromiseWithResolvers } from '../helpers/promise';

/**
 * A wrapper around the `RTCPeerConnection` that handles the incoming
 * media streams from the SFU.
 *
 * @internal
 */
export class Subscriber extends BasePeerConnection {
  /**
   * Remote streams received from the SFU. For a self-sub case
   * we need to be able to distinguish between the local capture stream.
   * The map will never contain local streams so we can safely use it to
   * check if the stream is remote and dispose it when needed.
   */
  private trackedStreams?: WeakSet<MediaStream>;
  private negotiationFailures = 0;
  private onFirstAnswerDispatched?: () => void;
  private turnFallbackTimer?: ReturnType<typeof setTimeout>;
  private turnFallbackCleanup?: () => void;
  private turnConfigApplied = false;
  private readonly adaptiveAudioJitterBuffer: AdaptiveAudioJitterBufferController;
  private offerTask?: PromiseWithResolvers<boolean>;
  private readonly offerTimeoutMs = 5000;

  protected override shouldDeferPreConnectIceFailure(): boolean {
    return this.turnFallbackTimer !== undefined;
  }

  /**
   * Installs the full ICE/TURN server configuration onto a pre-created
   * subscriber PC that started with `iceServers: []`. Merges with
   * `pc.getConfiguration()` (preserving immutable creation fields such as
   * `certificates` and `iceCandidatePoolSize` — Chromium throws
   * `InvalidModificationError` if `certificates` is stripped from a PC created
   * with a pre-generated certificate). Safe to call silently after direct UDP
   * connects so mid-call ICE restarts can fail over to TURN/TCP.
   */
  applyTurnConfig = (fullConfig: RTCConfiguration): boolean => {
    if (this.turnConfigApplied || this.isDisposed) return false;
    if (!fullConfig.iceServers?.length) return false;
    if (this.pc.iceConnectionState === 'closed') return false;
    try {
      const currentConfig =
        typeof this.pc.getConfiguration === 'function'
          ? this.pc.getConfiguration()
          : undefined;
      const restFull: RTCConfiguration = { ...fullConfig };
      delete restFull.certificates;
      const safeConfig: RTCConfiguration = currentConfig
        ? {
            ...currentConfig,
            iceServers: fullConfig.iceServers,
          }
        : {
            ...restFull,
            iceServers: fullConfig.iceServers,
          };
      this.pc.setConfiguration(safeConfig);
      this.turnConfigApplied = true;
      return true;
    } catch (err) {
      this.logger.warn('Failed to apply TURN configuration', err);
      return false;
    }
  };

  /**
   * When fast join pre-creates the subscriber PC with `iceServers: []` to avoid
   * TURN DNS/TCP/TLS/Allocate storms on the direct UDP path, this schedules a
   * seamless fallback to the full TURN `rtcConfig` + ICE restart if direct UDP
   * does not connect within `delayMs` (or immediately on `failed`). Once direct
   * UDP reaches `connected`/`completed`, the full TURN config is still applied
   * silently (without restarting ICE) so future mid-call UDP blackouts can fail
   * over to TURN/TCP immediately.
   */
  scheduleTurnFallback = (
    fullConfig: RTCConfiguration,
    delayMs = 800,
    onBeforeFallback?: () => void,
  ) => {
    this.clearTurnFallback();
    if (!fullConfig.iceServers?.length) return;
    const state = this.pc.iceConnectionState;
    if (state === 'connected' || state === 'completed') {
      this.applyTurnConfig(fullConfig);
      return;
    }
    if (state === 'closed') {
      return;
    }
    const escalateFailedIceIfNeeded = () => {
      if (
        this.isDisposed ||
        this.iceHasEverConnected ||
        this.pc.iceConnectionState !== 'failed'
      ) {
        return;
      }
      this.onReconnectionNeeded?.(
        WebsocketReconnectStrategy.REJOIN,
        ReconnectReason.ICE_NEVER_CONNECTED,
        this.peerType,
      );
    };
    const triggerFallback = () => {
      this.clearTurnFallback();
      if (this.isDisposed) return;
      const s = this.pc.iceConnectionState;
      if (s === 'connected' || s === 'completed') {
        this.applyTurnConfig(fullConfig);
        return;
      }
      if (s === 'closed') return;
      onBeforeFallback?.();
      if (!this.applyTurnConfig(fullConfig)) {
        escalateFailedIceIfNeeded();
        return;
      }
      void this.restartIce({ force: true }).catch((err) => {
        this.logger.warn('Failed to restart ICE for TURN fallback', err);
        escalateFailedIceIfNeeded();
      });
    };
    if (state === 'failed') {
      triggerFallback();
      return;
    }
    const onIceChange = () => {
      const s = this.pc.iceConnectionState;
      if (s === 'connected' || s === 'completed') {
        this.applyTurnConfig(fullConfig);
        this.clearTurnFallback();
      } else if (s === 'closed') {
        this.clearTurnFallback();
      } else if (s === 'failed') {
        triggerFallback();
      }
    };
    this.pc.addEventListener('iceconnectionstatechange', onIceChange);
    this.turnFallbackCleanup = () => {
      this.pc.removeEventListener('iceconnectionstatechange', onIceChange);
    };
    this.turnFallbackTimer = setTimeout(triggerFallback, delayMs);
  };

  private clearTurnFallback = () => {
    if (this.turnFallbackTimer !== undefined) {
      clearTimeout(this.turnFallbackTimer);
      this.turnFallbackTimer = undefined;
    }
    this.turnFallbackCleanup?.();
    this.turnFallbackCleanup = undefined;
  };

  override async dispose(): Promise<void> {
    this.clearTurnFallback();
    this.adaptiveAudioJitterBuffer.dispose();
    await super.dispose();
  }

  setOnFirstAnswerDispatched = (cb: () => void) => {
    this.onFirstAnswerDispatched = cb;
  };

  private fireFirstAnswerDispatched = () => {
    const cb = this.onFirstAnswerDispatched;
    this.onFirstAnswerDispatched = undefined;
    cb?.();
  };

  /**
   * Resolves once the subscriber's ICE connection reaches `connected` or
   * `completed`, or after `timeoutMs` (whichever comes first). Used on fast
   * join to keep non-critical background work (signaling WS attach, telemetry)
   * off the ICE/DTLS critical path.
   */
  waitForIceConnected = (timeoutMs: number): Promise<void> => {
    const state = this.pc.iceConnectionState;
    if (
      this.isDisposed ||
      state === 'connected' ||
      state === 'completed' ||
      state === 'closed'
    ) {
      return Promise.resolve();
    }
    return new Promise<void>((resolve) => {
      let settled = false;
      const done = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        this.pc.removeEventListener('iceconnectionstatechange', onIceChange);
        resolve();
      };
      const onIceChange = () => {
        const s = this.pc.iceConnectionState;
        if (
          s === 'connected' ||
          s === 'completed' ||
          s === 'failed' ||
          s === 'closed'
        ) {
          done();
        }
      };
      const timer = setTimeout(done, timeoutMs);
      this.pc.addEventListener('iceconnectionstatechange', onIceChange);
    });
  };

  /**
   * Constructs a new `Subscriber` instance.
   */
  constructor(opts: BasePeerConnectionOpts) {
    super(PeerType.SUBSCRIBER, opts);
    this.adaptiveAudioJitterBuffer = new AdaptiveAudioJitterBufferController(
      this.pc,
    );
    this.pc.addEventListener('track', this.handleOnTrack);

    this.on('subscriberOffer', async (subscriberOffer) => {
      this.resolveOfferWait(true);
      try {
        const result = await this.negotiate(subscriberOffer);
        this.negotiationFailures = 0;
        return result;
      } catch (err: any) {
        const message = 'subscriber.negotiationFailed';
        this.tracer?.trace(message, err.message);
        this.logger.warn(message, err);

        const failures = ++this.negotiationFailures;
        if (failures < 3) return this.tryRestartIce();

        this.logger.error(`negotiation failed ${failures} times, rejoining`);
        this.onReconnectionNeeded?.(
          WebsocketReconnectStrategy.REJOIN,
          ReconnectReason.SUBSCRIBER_NEGOTIATION_FAILED,
          this.peerType,
        );
      }
    });

    this.replayPendingSubscriberOffer();
  }

  private replayPendingSubscriberOffer = () => {
    const pendingOffer = this.sfuClient.consumePendingSubscriberOffer?.();
    if (!pendingOffer || this.isDisposed) return;
    this.dispatcher.dispatch(
      {
        eventPayload: {
          oneofKind: 'subscriberOffer',
          subscriberOffer: pendingOffer,
        },
      },
      this.tag,
    );
  };

  protected override onSfuClientChanged(): void {
    this.replayPendingSubscriberOffer();
  }

  /**
   * Detaches the event handlers from the `RTCPeerConnection`.
   * This is useful when we want to replace the `RTCPeerConnection`
   * instance with a new one (in case of migration).
   */
  detachEventHandlers() {
    this.clearTurnFallback();
    super.detachEventHandlers();
    this.pc.removeEventListener('track', this.handleOnTrack);
    this.resolveOfferWait(true);
  }

  /**
   * Resolves `true` once the SFU sends a `subscriberOffer`, or `false` if
   * none arrives within `offerTimeoutMs`. Never rejects. Resolves `true`
   * right away if this subscriber was never negotiated (e.g. alone in the
   * call), as the SFU has nothing to restart then.
   */
  waitForOffer = (): Promise<boolean> => {
    if (!this.pc.remoteDescription) return Promise.resolve(true);
    this.resolveOfferWait(true);
    const task = (this.offerTask = promiseWithResolvers<boolean>());
    setTimeout(() => {
      if (this.offerTask !== task) return;
      this.tracer?.trace('subscriber.offerTimeout', this.offerTimeoutMs);
      this.resolveOfferWait(false);
    }, this.offerTimeoutMs);
    return task.promise;
  };

  private resolveOfferWait = (received: boolean) => {
    this.offerTask?.resolve(received);
    this.offerTask = undefined;
  };

  /**
   * Restarts the ICE connection and renegotiates with the SFU.
   */
  restartIce = async (opts?: { force?: boolean }) => {
    this.logger.debug('Restarting ICE connection');
    if (this.pc.signalingState === 'have-remote-offer') {
      if (!opts?.force) {
        this.logger.debug('ICE negotiation is already in progress');
        return;
      }
      await new Promise<void>((resolve) => {
        const done = () => {
          this.pc.removeEventListener('signalingstatechange', onChange);
          clearTimeout(timer);
          resolve();
        };
        const onChange = () => {
          if (this.pc.signalingState !== 'have-remote-offer') done();
        };
        const timer = setTimeout(done, 2000);
        this.pc.addEventListener('signalingstatechange', onChange);
        if (this.pc.signalingState !== 'have-remote-offer') done();
      });
      if (this.isDisposed || this.pc.iceConnectionState === 'closed') return;
      const s = this.pc.iceConnectionState;
      if (s === 'connected' || s === 'completed') return;
    }
    if (!opts?.force && this.pc.connectionState === 'new') {
      this.logger.debug(`ICE connection not yet established, skipping restart`);
      return;
    }
    const previousIsIceRestarting = this.isIceRestarting;
    this.isIceRestarting = true;
    try {
      const { response } = await this.sfuClient.iceRestart({
        peerType: PeerType.SUBSCRIBER,
      });
      if (response.error) throw new NegotiationError(response.error);
    } catch (e) {
      // restore the previous state, as our intent for restarting ICE failed
      this.isIceRestarting = previousIsIceRestarting;
      throw e;
    }
  };

  /**
   * Whether the given stream is one the SFU echoed back to us
   * (`allowOwnTracksLoopback`) rather than a local capture stream.
   */
  isSelfSubscribedStream = (stream: MediaStream | undefined): boolean =>
    !!stream && !!this.trackedStreams?.has(stream);

  private handleOnTrack = (e: RTCTrackEvent) => {
    const { streams, track } = e;
    const [primaryStream] = streams;
    // example: `e3f6aaf8-b03d-4911-be36-83f47d37a76a:TRACK_TYPE_VIDEO`
    const [trackId, rawTrackType] = primaryStream.id.split(':');
    const participantToUpdate = this.state.participants.find(
      (p) => p.trackLookupPrefix === trackId,
    );
    const isSelfSub = !!participantToUpdate?.isLocalParticipant;
    this.logger.debug(
      `[onTrack]: Got remote ${rawTrackType} track for userId: ${participantToUpdate?.userId}`,
      track.id,
      track,
    );

    const trackType = toTrackType(rawTrackType);
    if (!trackType) {
      return this.logger.error(`Unknown track type: ${rawTrackType}`);
    }

    const trackDebugInfo = `${participantToUpdate?.userId} ${rawTrackType}:${trackId}`;
    track.addEventListener('mute', () => {
      this.logger.info(`[onTrack]: Track muted: ${trackDebugInfo}`);
      this.setRemoteTrackInterrupted(trackId, trackType, true);
    });
    track.addEventListener('unmute', () => {
      this.logger.info(`[onTrack]: Track unmuted: ${trackDebugInfo}`);
      this.setRemoteTrackInterrupted(trackId, trackType, false);
      this.onRemoteTrackUnmute?.(trackType, track.id);
    });
    track.addEventListener('ended', () => {
      this.logger.info(`[onTrack]: Track ended: ${trackDebugInfo}`);
      this.setRemoteTrackInterrupted(trackId, trackType, false);
      this.state.removeOrphanedTrack(primaryStream.id);
    });

    if (track.muted) {
      this.setRemoteTrackInterrupted(trackId, trackType, true);
    }

    this.trackIdToTrackType.set(track.id, trackType);

    if (e.track.kind === 'audio' && e.receiver) {
      this.adaptiveAudioJitterBuffer.trackReceiver(e.receiver, e.track);
    }

    if (isSelfSub) {
      this.trackedStreams ??= new WeakSet<MediaStream>();
      this.trackedStreams.add(primaryStream);
    }

    if (!participantToUpdate) {
      this.logger.warn(
        `[onTrack]: Received track for unknown participant: ${trackId}`,
        e,
      );
      this.state.registerOrphanedTrack({
        id: primaryStream.id,
        trackLookupPrefix: trackId,
        track: primaryStream,
        trackType,
        receiver: this.e2ee ? e.receiver : undefined,
      });
      return;
    } else if (this.e2ee) {
      const { userId } = participantToUpdate;
      this.e2ee.decrypt(e.receiver, userId, TrackType[trackType]);
      this.logger.debug('E2EE decryptor attached to receiver', userId);
    }

    const streamKindProp = trackTypeToParticipantStreamKey(trackType);
    if (!streamKindProp) {
      this.logger.error(`Unknown track type: ${rawTrackType}`);
      return;
    }

    // Self-sub loopback audio routes to the speaker by default, which
    // would echo the local user's voice. Default-mute here; consumers
    // (the loopback recording hook) re-enable explicitly when needed.
    if (isSelfSub && e.track.kind === 'audio') {
      e.track.enabled = false;
    }

    // get the previous stream to dispose it later
    // usually this happens during migration, when the stream is replaced
    // with a new one but the old one is still in the state
    const previousStream = participantToUpdate[streamKindProp];

    // replace the previous stream with the new one, prevents flickering
    this.state.updateParticipant(participantToUpdate.sessionId, {
      [streamKindProp]: primaryStream,
    });

    if (previousStream) {
      if (isSelfSub && !this.trackedStreams?.has(previousStream)) {
        // this is the local capture stream, we don't want to dispose it
        this.logger.debug(
          `[onTrack]: Skipping cleanup of previous ${e.track.kind} stream for userId: ${participantToUpdate.userId} because it is not tracked`,
        );
        return;
      }

      this.logger.info(
        `[onTrack]: Cleaning up previous remote ${track.kind} tracks for userId: ${participantToUpdate.userId}`,
      );
      previousStream.getTracks().forEach((t) => {
        t.stop();
        previousStream.removeTrack(t);
      });
    }
  };

  private setRemoteTrackInterrupted = (
    trackId: string,
    trackType: TrackType,
    interrupted: boolean,
  ) => {
    if (trackType !== TrackType.AUDIO) return;
    const target = this.state.participants.find(
      (p) => p.trackLookupPrefix === trackId,
    );
    if (!target) return;
    if (target.isLocalParticipant) return;
    this.state.updateParticipant(target.sessionId, (p) => {
      const current = p.interruptedTracks ?? [];
      const has = current.includes(trackType);
      if (interrupted === has) return {};
      const next = interrupted
        ? pushToIfMissing([...current], trackType)
        : removeFromIfPresent([...current], trackType);
      return { interruptedTracks: next };
    });
  };

  private negotiate = async (subscriberOffer: SubscriberOffer) => {
    // The generation currently committed on the peer connection. If this
    // negotiation fails and rolls back, the buffer is restored to it.
    const previousSdp = this.pc.currentRemoteDescription?.sdp;
    try {
      await this.pc.setRemoteDescription({
        type: 'offer',
        sdp: subscriberOffer.sdp,
      });

      this.addTrickledIceCandidates();

      const answer = await this.pc.createAnswer();
      if (answer.sdp) {
        answer.sdp = enableStereo(subscriberOffer.sdp, answer.sdp);
        const { dangerouslyForceCodec, subscriberFmtpLine } =
          this.clientPublishOptions || {};
        if (dangerouslyForceCodec) {
          answer.sdp = removeCodecsExcept(
            answer.sdp,
            dangerouslyForceCodec,
            subscriberFmtpLine,
          );
        }
      }
      if (this.sfuClient.isFastJoined) {
        const sldPromise = this.pc.setLocalDescription(answer);
        const sendAnswerPromise = this.sfuClient.sendAnswer({
          peerType: PeerType.SUBSCRIBER,
          sdp: answer.sdp || '',
          negotiationId: subscriberOffer.negotiationId,
        });
        // Prevent unhandled rejection if setLocalDescription rejects before sendAnswerPromise is awaited.
        void sendAnswerPromise.catch(() => undefined);
        await sldPromise;
        this.fireFirstAnswerDispatched();
        await sendAnswerPromise;
      } else {
        await this.pc.setLocalDescription(answer);
        this.fireFirstAnswerDispatched();
        await this.sfuClient.sendAnswer({
          peerType: PeerType.SUBSCRIBER,
          sdp: answer.sdp || '',
          negotiationId: subscriberOffer.negotiationId,
        });
      }
    } catch (err) {
      this.fireFirstAnswerDispatched();
      if (this.pc.signalingState === 'have-remote-offer') {
        await this.pc.setRemoteDescription({ type: 'rollback' }).catch((e) => {
          this.logger.warn('Failed to rollback after negotiation error', e);
        });
        const { iceTrickleBuffer } = this.sfuClient;
        iceTrickleBuffer.updateActiveGeneration(this.peerType, previousSdp);
      }
      throw err;
    } finally {
      this.fireFirstAnswerDispatched();
      this.isIceRestarting = false;
    }
  };
}
