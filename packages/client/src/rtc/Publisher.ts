import { VideoSender } from '../gen/video/sfu/event/events';
import {
  PeerType,
  PublishOption,
  TrackInfo,
  TrackType,
} from '../gen/video/sfu/models/models';
import { isFirefox } from '../helpers/browsers';
import { withoutConcurrency } from '../helpers/concurrency';
import { isReactNative } from '../helpers/platforms';
import { promiseWithResolvers } from '../helpers/promise';
import { BasePeerConnection } from './BasePeerConnection';
import { isSvcCodec } from './codecs';
import {
  contentHintToRTCDegradationPreference,
  fromRTCDegradationPreference,
  toRTCDegradationPreference,
} from './helpers/degradationPreference';
import {
  extractMid,
  removeCodecsExcept,
  setAnswerStartBitrate,
  setStartBitrate,
} from './helpers/sdp';
import { isAudioTrackType } from './helpers/tracks';
import {
  computeAudioLayers,
  computeVideoLayers,
  toSvcEncodings,
  toVideoLayers,
} from './layers';
import { NegotiationError } from './NegotiationError';
import { TransceiverCache } from './TransceiverCache';
import type {
  BasePeerConnectionOpts,
  PublishBundle,
  TrackPublishOptions,
} from './types';

/**
 * The `Publisher` is responsible for publishing/unpublishing media streams to/from the SFU
 *
 * @internal
 */
export class Publisher extends BasePeerConnection {
  private readonly transceiverCache = new TransceiverCache();
  private readonly clonedTracks = new Set<MediaStreamTrack>();
  private readonly singleLayerStartBitrateByMid = new Map<string, number>();
  private publishOptions: PublishOption[];
  private readonly selfSubEnabled: boolean;
  private readonly transceiverLockKey = `pub.tx.${this.lock}`;
  private readonly disposed = promiseWithResolvers<void>();

  /**
   * Constructs a new `Publisher` instance.
   */
  constructor(
    baseOptions: BasePeerConnectionOpts,
    publishOptions: PublishOption[],
    opts: { selfSubEnabled?: boolean } = {},
  ) {
    super(PeerType.PUBLISHER_UNSPECIFIED, baseOptions);
    this.publishOptions = publishOptions;
    this.selfSubEnabled = opts.selfSubEnabled ?? false;

    this.on('iceRestart', (iceRestart) => {
      if (iceRestart.peerType !== PeerType.PUBLISHER_UNSPECIFIED) return;
      this.tryRestartIce();
    });

    this.on('changePublishQuality', async (event) => {
      for (const videoSender of event.videoSenders) {
        // if not publishing, update the encodingConfigCache and don't modify the state.
        // we'll apply this config on the next publish/unmute.
        const { trackType, publishOptionId } = videoSender;
        const bundle = this.transceiverCache.getBy(publishOptionId, trackType);
        if (bundle) {
          this.transceiverCache.update(bundle.publishOption, { videoSender });
        }
        if (isFirefox() && !this.isPublishing(trackType)) continue;

        await this.changePublishQuality(videoSender, bundle);
      }
    });

    this.on('changePublishOptions', (event) => {
      this.publishOptions = event.publishOptions;
      return this.syncPublishOptions();
    });
  }

  /**
   * Disposes this Publisher instance.
   */
  async dispose(): Promise<void> {
    await super.dispose();
    this.stopAllTracks();
    this.clonedTracks.clear();
    this.disposed.resolve();
  }

  /**
   * Starts publishing the given track of the given media stream.
   *
   * Consecutive calls to this method will replace the stream.
   * The previous stream will be stopped.
   *
   * @param track the track to publish.
   * @param trackType the track type to publish.
   * @param options the publish options to use.
   */
  publish = async (
    track: MediaStreamTrack,
    trackType: TrackType,
    options: TrackPublishOptions = {},
  ) => {
    return withoutConcurrency(this.transceiverLockKey, async () => {
      const publishOptions = this.publishOptions.filter(
        (o) => o.trackType === trackType,
      );
      if (!publishOptions.length) {
        throw new Error(`No publish options found for ${TrackType[trackType]}`);
      }

      for (const publishOption of publishOptions) {
        // create a clone of the track as otherwise the same trackId will
        // appear in the SDP in multiple transceivers
        const trackToPublish = this.cloneTrack(track);

        const bundle = this.transceiverCache.get(publishOption);
        try {
          if (!bundle) {
            await this.addTransceiver(trackToPublish, publishOption, options);
          } else {
            const previousTrack = bundle.transceiver.sender.track;
            try {
              await this.updateTransceiver(bundle, trackToPublish, options);
            } catch (err) {
              // replaced before the failure: no sender sends it any more
              const { track: sent } = bundle.transceiver.sender;
              if (!isReactNative() && sent !== previousTrack) {
                this.stopTrack(previousTrack);
              }
              throw err;
            }
            if (!isReactNative()) {
              this.stopTrack(previousTrack);
            }
          }
        } catch (err) {
          // a live clone keeps the capture running, even off the sender.
          // On React Native it shares its native source with the caller's
          // track, so it is left to the caller (and dispose()).
          if (!isReactNative()) this.stopTrack(trackToPublish);
          throw err;
        }
      }
    });
  };

  /**
   * Adds a new transceiver carrying the given track to the peer connection.
   */
  private addTransceiver = async (
    track: MediaStreamTrack,
    publishOption: PublishOption,
    options: TrackPublishOptions,
  ) => {
    const trackType = publishOption.trackType;
    const encodings = isAudioTrackType(publishOption.trackType)
      ? computeAudioLayers(publishOption, options)
      : computeVideoLayers(track, publishOption);
    const sendEncodings = isSvcCodec(publishOption.codec?.name)
      ? toSvcEncodings(encodings)
      : encodings;
    // on a constrained uplink, let the screen share out-bid the camera.
    // priority is per sender: Chrome and Safari reject it on any encoding
    // other than the first one. networkPriority is left unset on purpose:
    // a non-default value takes audio out of libwebrtc's bitrate allocation.
    const priority: RTCPriorityType | undefined = isAudioTrackType(trackType)
      ? 'high'
      : trackType === TrackType.SCREEN_SHARE
        ? 'medium'
        : undefined;
    if (priority && sendEncodings?.[0]) sendEncodings[0].priority = priority;
    // An E2EE sender must never have media before its transform is attached,
    // including when another track or an ICE restart negotiates this PC.
    const transceiver = this.pc.addTransceiver(this.e2ee ? track.kind : track, {
      direction: 'sendonly',
      sendEncodings,
    });
    // claim the cache entry in the same task that created the transceiver:
    // an await in between would let a concurrent caller add a second one
    // for the same publish option
    this.transceiverCache.add({ publishOption, transceiver, options });
    this.trackIdToTrackType.set(track.id, trackType);
    this.logger.debug(`Added ${TrackType[trackType]} transceiver`);

    if (this.e2ee) {
      await this.initEncryptedSender(
        transceiver,
        track,
        publishOption,
        options,
      );
    } else {
      await this.setDegradationPreference(
        transceiver.sender,
        publishOption,
        options,
      );
    }

    await this.negotiate();
  };

  /**
   * Attaches the encryptor, applies sender parameters, then attaches the track.
   *
   * `encrypt` must run before the first await: Chrome short-circuits a sender
   * whose encoded streams aren't created in the task that created it, and the
   * track goes on last so the sender has no media until both steps succeed.
   */
  private initEncryptedSender = async (
    transceiver: RTCRtpTransceiver,
    track: MediaStreamTrack,
    publishOption: PublishOption,
    options: TrackPublishOptions,
  ) => {
    try {
      const { sender } = transceiver;
      const codec = publishOption.codec?.name.toLowerCase();
      this.e2ee!.encrypt(sender, codec, TrackType[publishOption.trackType]);
      this.logger.debug('E2EE encryptor attached to sender');
      await this.setDegradationPreference(sender, publishOption, options);
      await sender.replaceTrack(track);
    } catch (err) {
      this.retireTransceiver(transceiver, track);
      throw err;
    }
  };

  /**
   * Applies the degradation preference implied by the video track's content
   * hint, falling back to the SFU's preference when the app set no hint.
   */
  private setDegradationPreference = async (
    sender: RTCRtpSender,
    publishOption: PublishOption,
    options: TrackPublishOptions,
  ) => {
    const params = sender.getParameters();
    const hintedPreference = isAudioTrackType(publishOption.trackType)
      ? undefined
      : contentHintToRTCDegradationPreference(options.contentHint);
    params.degradationPreference =
      hintedPreference ??
      toRTCDegradationPreference(publishOption.degradationPreference) ??
      'maintain-framerate';
    await sender.setParameters(params);
  };

  /**
   * Discards a sender whose E2EE initialization failed.
   *
   * A partially initialized sender may carry no transform, so publish() must
   * not reuse it: retiring it from the cache is what keeps a later publish or
   * ICE restart from putting cleartext on the wire. Cleanup cannot throw, so
   * the initialization failure is what reaches the caller.
   */
  private retireTransceiver = (
    transceiver: RTCRtpTransceiver,
    track: MediaStreamTrack,
  ) => {
    this.transceiverCache.remove(transceiver);
    this.trackIdToTrackType.delete(track.id);
    // on React Native a clone shares its native source, so stopping it here
    // would stop the track the caller passed in. dispose() releases it.
    if (!isReactNative()) this.stopTrack(track);
    try {
      transceiver.stop();
    } catch (err) {
      this.logger.debug('Failed to stop a retired transceiver', err);
    }
  };

  /**
   * Updates the transceiver with the given track and track type.
   */
  private updateTransceiver = async (
    bundle: PublishBundle,
    track: MediaStreamTrack | null,
    options: TrackPublishOptions = {},
  ) => {
    const { transceiver, publishOption } = bundle;
    const trackType = publishOption.trackType;
    const sender = transceiver.sender;
    if (sender.track) this.trackIdToTrackType.delete(sender.track.id);
    if (
      track &&
      !isAudioTrackType(trackType) &&
      bundle.options.contentHint !== options.contentHint
    ) {
      // changePublishQuality also writes this sender's parameters
      await withoutConcurrency(this.eventLockKey('changePublishQuality'), () =>
        this.setDegradationPreference(sender, publishOption, options),
      );
      this.transceiverCache.update(publishOption, { options });
    }
    await sender.replaceTrack(track);
    if (track) {
      this.trackIdToTrackType.set(track.id, trackType);
      if (isFirefox() && bundle.videoSender) {
        // restore the encoding config from the cache, if any
        await this.changePublishQuality(bundle.videoSender, bundle);
      }
    }
    if (isAudioTrackType(trackType)) {
      await this.updateAudioPublishOptions(trackType, options);
    }
    if (track && !bundle.negotiated) {
      await this.negotiate();
    }
  };

  /**
   * Updates the publish options for the given track type.
   */
  private updateAudioPublishOptions = async (
    trackType: TrackType,
    options: TrackPublishOptions,
  ) => {
    for (const publishOption of this.publishOptions) {
      if (publishOption.trackType !== trackType) continue;
      const bundle = this.transceiverCache.get(publishOption);
      if (!bundle) continue;

      const { transceiver, options: current } = bundle;
      if (current.audioBitrateProfile !== options.audioBitrateProfile) {
        const encodings = computeAudioLayers(publishOption, options);
        if (encodings && encodings.length > 0) {
          const params = transceiver.sender.getParameters();
          const [currentEncoding] = params.encodings;
          const [targetEncoding] = encodings;
          if (currentEncoding.maxBitrate !== targetEncoding.maxBitrate) {
            currentEncoding.maxBitrate = targetEncoding.maxBitrate;
          }
          await transceiver.sender.setParameters(params);
        }
      }
      this.transceiverCache.update(publishOption, { options });
    }
  };

  /**
   * Synchronizes the current Publisher state with the provided publish options.
   */
  private syncPublishOptions = async () => {
    return withoutConcurrency(this.transceiverLockKey, async () => {
      // enable publishing with new options -> [av1, vp9]
      for (const publishOption of this.publishOptions) {
        const { trackType } = publishOption;
        if (!this.isPublishing(trackType)) continue;
        if (this.transceiverCache.has(publishOption)) continue;

        const item = this.transceiverCache.find(
          (i) =>
            !!i.transceiver.sender.track &&
            i.publishOption.trackType === trackType,
        );
        if (!item) continue;

        // take the track from the existing transceiver for the same track type,
        // clone it and publish it with the new publish options
        const track = this.cloneTrack(item.transceiver.sender.track!);
        await this.addTransceiver(track, publishOption, item.options);
      }

      // stop publishing with options not required anymore -> [vp9]
      for (const item of this.transceiverCache.items()) {
        const { publishOption, transceiver } = item;
        const hasPublishOption = this.publishOptions.some(
          (option) =>
            option.id === publishOption.id &&
            option.trackType === publishOption.trackType,
        );
        if (hasPublishOption) continue;
        // it is safe to stop the track here, it is a clone
        this.stopTrack(transceiver.sender.track);
        await this.updateTransceiver(item, null);
      }
    });
  };

  /**
   * Returns true if the given track type is currently being published to the SFU.
   *
   * @param trackType the track type to check. If omitted, checks if any track is being published.
   */
  isPublishing = (trackType?: TrackType): boolean => {
    for (const item of this.transceiverCache.items()) {
      if (trackType && item.publishOption.trackType !== trackType) continue;

      const track = item.transceiver.sender.track;
      if (!track) continue;

      if (track.readyState === 'live' && track.enabled) return true;
    }
    return false;
  };

  /**
   * Re-arms the encoder for the given track type by detaching and
   * reattaching the currently published track on each matching sender.
   *
   * Workaround for a WebKit / iOS Safari quirk: after a system audio
   * session interruption (Siri, PSTN call), the `RTCRtpSender` encoder
   * can stop producing RTP packets even though the underlying
   * `MediaStreamTrack` is `live` and `track.muted === false`.
   * `replaceTrack(null)` followed by `replaceTrack(track)` resets the
   * sender's encoder pipeline without renegotiation, restoring packet
   * flow with the same SSRC.
   *
   * No-op when nothing is published for the given track type.
   *
   * @param trackType the track type to refresh.
   */
  refreshTrack = async (trackType: TrackType) => {
    for (const item of this.transceiverCache.items()) {
      if (item.publishOption.trackType !== trackType) continue;
      const { sender } = item.transceiver;
      const track = sender.track;
      if (!track || track.readyState !== 'live') continue;
      try {
        await sender.replaceTrack(null);
        await sender.replaceTrack(track);
        this.logger.debug(`Refreshed ${TrackType[trackType]} sender`);
      } catch (err) {
        this.logger.warn(`Failed to refresh ${TrackType[trackType]}`, err);
      }
    }
  };

  /**
   * Stops the cloned track that is being published to the SFU.
   *
   * Settles once this Publisher is disposed, as dispose() stops every track:
   * a `changePublishQuality` handler stuck on a `setParameters()` that never
   * settles after close would otherwise keep this call queued forever.
   */
  stopTracks = async (...trackTypes: TrackType[]) => {
    const stopping = withoutConcurrency(
      this.eventLockKey('changePublishQuality'),
      async () => {
        for (const item of this.transceiverCache.items()) {
          const { publishOption, transceiver } = item;
          if (!trackTypes.includes(publishOption.trackType)) continue;
          const track = transceiver.sender.track;
          await this.silenceSenderOnFirefox(item);
          this.stopTrack(track);
        }
      },
    );
    return Promise.race([stopping, this.disposed.promise]);
  };

  /**
   * Takes the published track of the given track types off its sender,
   * without stopping it. On React Native a clone shares its native source
   * with the device track, so stopping it would stop the device track too.
   */
  detachTracks = async (...trackTypes: TrackType[]) => {
    const detaching = withoutConcurrency(this.transceiverLockKey, async () => {
      for (const item of this.transceiverCache.items()) {
        if (!trackTypes.includes(item.publishOption.trackType)) continue;
        const { sender } = item.transceiver;
        if (!sender.track) continue;
        this.trackIdToTrackType.delete(sender.track.id);
        await sender.replaceTrack(null);
      }
    });
    return Promise.race([detaching, this.disposed.promise]);
  };

  /**
   * Stops all the cloned tracks that are being published to the SFU.
   *
   * Takes no lock, as it runs after the peer connection is closed: a
   * `setParameters()` pending at that point may never settle (Chromium),
   * so a `changePublishQuality` handler awaiting it never releases its lock.
   */
  stopAllTracks = () => {
    for (const item of this.transceiverCache.items()) {
      this.stopTrack(item.transceiver.sender.track);
    }
    for (const track of this.clonedTracks) {
      this.stopTrack(track);
    }
  };

  private changePublishQuality = async (
    videoSender: VideoSender,
    bundle: PublishBundle | undefined,
  ) => {
    const enabledLayers = videoSender.layers.filter((l) => l.active);

    const tag = 'Update publish quality:';
    this.logger.info(`${tag} requested layers by SFU:`, enabledLayers);

    const sender = bundle?.transceiver.sender;
    if (!sender) {
      return this.logger.warn(`${tag} no video sender found.`);
    }

    const params = sender.getParameters();
    if (params.encodings.length === 0) {
      return this.logger.warn(`${tag} there are no encodings set.`);
    }

    const codecInUse = bundle?.publishOption.codec?.name;
    const usesSvcCodec = codecInUse && isSvcCodec(codecInUse);

    let changed = false;
    for (const encoder of params.encodings) {
      const layer = usesSvcCodec
        ? // for SVC, we only have one layer (q) and often rid is omitted
          enabledLayers[0]
        : // for non-SVC, we need to find the layer by rid (simulcast)
          (enabledLayers.find((l) => l.name === encoder.rid) ??
          (params.encodings.length === 1 ? enabledLayers[0] : undefined));

      // flip 'active' flag only when necessary
      const shouldActivate = !!layer?.active;
      if (shouldActivate !== encoder.active) {
        encoder.active = shouldActivate;
        changed = true;
      }

      // skip the rest of the settings if the layer is disabled or not found
      if (!layer) continue;

      const {
        maxFramerate,
        scaleResolutionDownBy,
        maxBitrate,
        scalabilityMode,
      } = layer;
      if (
        scaleResolutionDownBy >= 1 &&
        scaleResolutionDownBy !== encoder.scaleResolutionDownBy
      ) {
        encoder.scaleResolutionDownBy = scaleResolutionDownBy;
        changed = true;
      }
      if (maxBitrate > 0 && maxBitrate !== encoder.maxBitrate) {
        encoder.maxBitrate = maxBitrate;
        changed = true;
      }
      if (maxFramerate > 0 && maxFramerate !== encoder.maxFramerate) {
        encoder.maxFramerate = maxFramerate;
        changed = true;
      }
      // @ts-expect-error scalabilityMode is not in the typedefs yet
      if (scalabilityMode && scalabilityMode !== encoder.scalabilityMode) {
        // @ts-expect-error scalabilityMode is not in the typedefs yet
        encoder.scalabilityMode = scalabilityMode;
        changed = true;
      }
    }

    // a content hint was applied on publish and takes precedence over the SFU
    const degradationPreference = contentHintToRTCDegradationPreference(
      bundle?.options.contentHint,
    )
      ? undefined
      : toRTCDegradationPreference(videoSender.degradationPreference);
    if (
      degradationPreference &&
      params.degradationPreference !== degradationPreference
    ) {
      params.degradationPreference = degradationPreference;
      changed = true;
    }

    const activeEncoders = params.encodings.filter((e) => e.active);
    if (!changed) {
      return this.logger.info(`${tag} no change:`, activeEncoders);
    }

    await sender.setParameters(params);
    this.logger.info(`${tag} enabled rids:`, activeEncoders);
  };

  /**
   * Restarts the ICE connection and renegotiates with the SFU.
   */
  restartIce = async (): Promise<void> => {
    this.logger.debug('Restarting ICE connection');
    const signalingState = this.pc.signalingState;
    if (this.isIceRestarting || signalingState === 'have-local-offer') {
      this.logger.debug('ICE restart is already in progress');
      return;
    }
    await this.negotiate({ iceRestart: true });
  };

  /**
   * Initiates a new offer/answer exchange with the currently connected SFU.
   *
   * @param options the optional offer options to use.
   */
  private negotiate = async (options?: RTCOfferOptions): Promise<void> => {
    return withoutConcurrency(`publisher.negotiate.${this.lock}`, async () => {
      const offer = await this.pc.createOffer(options);
      try {
        this.isIceRestarting = options?.iceRestart ?? false;
        await this.pc.setLocalDescription(offer);

        // the announced tracks have to be read after `setLocalDescription`.
        // `transceiver.mid` is null until the offer is applied, and reading the
        // tracks earlier makes `extractMid` guess the mid from the offer SDP.
        // That guess goes stale after a rolled-back negotiation, and a mid that
        // doesn't match the m-section carrying the track stops the SFU from
        // correlating the two: it then answers with every offered codec instead
        // of the announced one, and we publish the first codec of that list.
        // Per https://www.w3.org/TR/webrtc/#set-description, applying a local
        // offer associates the transceiver with its m-section and sets
        // `[[Mid]]` to `[[JsepMid]]`; a rollback disassociates a transceiver
        // that wasn't associated before and resets both slots to null.
        const tracks = this.getAnnouncedTracks(offer.sdp);
        if (!tracks.length)
          throw new Error(`Can't negotiate without any tracks`);

        const { sdp: baseSdp = '' } = offer;
        const {
          dangerouslyForceCodec,
          dangerouslySetStartBitrateFactor,
          fmtpLine,
        } = this.clientPublishOptions || {};
        let sdp = dangerouslyForceCodec
          ? removeCodecsExcept(baseSdp, dangerouslyForceCodec, fmtpLine)
          : baseSdp;
        if (dangerouslySetStartBitrateFactor !== undefined) {
          this.transceiverCache.items().forEach((t) => {
            if (t.publishOption.trackType !== TrackType.VIDEO) return;
            const maxBitrateBps = t.publishOption.bitrate;
            const trackId = t.transceiver.sender.track?.id;
            if (!trackId) return;
            const mid = tracks.find((x) => x.trackId === trackId)?.mid;
            if (!mid) return;
            sdp = setStartBitrate(
              sdp,
              maxBitrateBps / 1000, // convert to kbps
              dangerouslySetStartBitrateFactor,
              mid,
            );
          });
        }
        const { response } = await this.sfuClient.setPublisher({ sdp, tracks });
        if (response.error) throw new NegotiationError(response.error);

        let { sdp: answerSdp } = response;
        if (answerSdp && dangerouslySetStartBitrateFactor === undefined) {
          this.transceiverCache.items().forEach((t) => {
            if (
              t.publishOption.trackType !== TrackType.VIDEO ||
              !t.publishOption.useSingleLayer
            ) {
              return;
            }
            const trackId = t.transceiver.sender.track?.id;
            if (!trackId) return;
            const mid = tracks.find((x) => x.trackId === trackId)?.mid;
            if (!mid) return;
            let startKbps = this.singleLayerStartBitrateByMid.get(mid);
            if (startKbps === undefined) {
              const maxKbps = Math.round(t.publishOption.bitrate / 1000);
              startKbps = maxKbps > 300 ? Math.min(maxKbps, 1200) : 0;
              this.singleLayerStartBitrateByMid.set(mid, startKbps);
            }
            if (startKbps > 300) {
              answerSdp = setAnswerStartBitrate(answerSdp, startKbps, mid);
            }
          });
        }
        await this.pc.setRemoteDescription({ type: 'answer', sdp: answerSdp });

        for (const bundle of this.transceiverCache.items()) {
          if (bundle.transceiver.sender.track) bundle.negotiated = true;
        }
      } catch (err) {
        // negotiation failed, rollback to the previous state
        if (this.pc.signalingState === 'have-local-offer') {
          await this.pc.setLocalDescription({ type: 'rollback' });
        }
        throw err;
      } finally {
        this.isIceRestarting = false;
      }

      this.addTrickledIceCandidates();
    });
  };

  /**
   * Returns a list of tracks that are currently being published.
   */
  getPublishedTracks = (): MediaStreamTrack[] => {
    const tracks: MediaStreamTrack[] = [];
    for (const { transceiver } of this.transceiverCache.items()) {
      const track = transceiver.sender.track;
      if (track && track.readyState === 'live') tracks.push(track);
    }
    return tracks;
  };

  /**
   * Returns a list of tracks that are currently being published.
   * @param sdp an optional SDP to extract the `mid` from.
   */
  getAnnouncedTracks = (sdp: string | undefined): TrackInfo[] => {
    const trackInfos: TrackInfo[] = [];
    for (const bundle of this.transceiverCache.items()) {
      if (!bundle.transceiver.sender.track) continue;
      trackInfos.push(this.toTrackInfo(bundle, sdp));
    }
    return trackInfos;
  };

  /**
   * Returns a list of tracks that are currently being published.
   * This method shall be used for the reconnection flow.
   * There we shouldn't announce the tracks that have been stopped due to a codec switch.
   */
  getAnnouncedTracksForReconnect = (): TrackInfo[] => {
    const sdp = this.pc.localDescription?.sdp;
    const trackInfos: TrackInfo[] = [];
    for (const publishOption of this.publishOptions) {
      const bundle = this.transceiverCache.get(publishOption);
      const track = bundle?.transceiver.sender.track;
      if (!bundle || !track || track.readyState !== 'live') continue;
      trackInfos.push(this.toTrackInfo(bundle, sdp));
    }
    return trackInfos;
  };

  /**
   * Converts the given transceiver to a `TrackInfo` object.
   */
  private toTrackInfo = (
    bundle: PublishBundle,
    sdp: string | undefined,
  ): TrackInfo => {
    const { transceiver, publishOption } = bundle;
    const track = transceiver.sender.track!;
    const isTrackLive = track.readyState === 'live';
    const layers = isTrackLive
      ? computeVideoLayers(track, publishOption)
      : this.transceiverCache.getLayers(publishOption);
    this.transceiverCache.setLayers(publishOption, layers);

    const isAudioTrack = isAudioTrackType(publishOption.trackType);
    const transceiverIndex = this.transceiverCache.indexOf(transceiver);
    const audioSettings = this.state.settings?.audio;
    const stereo =
      publishOption.trackType === TrackType.SCREEN_SHARE_AUDIO ||
      (isAudioTrack && !!audioSettings?.hifi_audio_enabled);

    return {
      trackId: track.id,
      layers: toVideoLayers(layers),
      trackType: publishOption.trackType,
      mid: extractMid(transceiver, transceiverIndex, sdp),
      stereo,
      dtx: isAudioTrack && !!audioSettings?.opus_dtx_enabled,
      // Default RED to enabled only during fast join before call settings arrive;
      // legacy calls keep opt-in behavior from audioSettings.redundant_coding_enabled.
      red:
        isAudioTrack &&
        (audioSettings?.redundant_coding_enabled ??
          this.sfuClient.isFastJoined),
      muted: !isTrackLive,
      codec: publishOption.codec,
      publishOptionId: publishOption.id,
      selfSubAudioVideo: this.selfSubEnabled,
    };
  };

  private cloneTrack = (track: MediaStreamTrack): MediaStreamTrack => {
    const clone = track.clone();
    this.clonedTracks.add(clone);
    return clone;
  };

  private stopTrack = (track: MediaStreamTrack | null | undefined) => {
    if (!track) return;
    try {
      track.stop();
    } catch (err) {
      this.logger.warn('Failed to stop track', err);
    }
    this.clonedTracks.delete(track);
  };

  /**
   * Silences a Firefox sender on the wire during unpublish.
   *
   * Firefox keeps emitting RTP after track.stop(), but the right lever
   * differs by track type:
   *   - audio: `replaceTrack(null)` is the only reliable silencer;
   *     `setParameters({encodings:[...active:false]})` does NOT stop
   *     the Opus encoder.
   *   - video: `setParameters({encodings:[...active:false]})` pauses
   *     the encoder; `replaceTrack(null)` does NOT reliably stop the
   *     video encoder. The prior active=true configuration is captured
   *     onto `bundle.videoSender` so `updateTransceiver` can restore
   *     it on the next publish.
   *
   * No-op on non-Firefox browsers and during teardown.
   */
  private silenceSenderOnFirefox = async (bundle: PublishBundle) => {
    if (this.isDisposed || !isFirefox()) return;
    const { transceiver, publishOption } = bundle;
    if (isAudioTrackType(publishOption.trackType)) {
      await transceiver.sender.replaceTrack(null).catch((err) => {
        this.logger.warn('Failed to clear audio sender track', err);
      });
      return;
    }
    await this.disableAllEncodings(bundle);
  };

  private disableAllEncodings = async (bundle: PublishBundle) => {
    const { transceiver, publishOption } = bundle;
    const sender = transceiver.sender;
    const params = sender.getParameters();
    if (!params.encodings || params.encodings.length === 0) return;

    if (!bundle.videoSender) {
      this.transceiverCache.update(publishOption, {
        videoSender: {
          trackType: publishOption.trackType,
          publishOptionId: publishOption.id,
          codec: publishOption.codec,
          degradationPreference: fromRTCDegradationPreference(
            params.degradationPreference,
          ),
          layers: params.encodings.map((e) => ({
            name: e.rid ?? 'q',
            active: e.active ?? true,
            maxBitrate: e.maxBitrate ?? 0,
            scaleResolutionDownBy: e.scaleResolutionDownBy ?? 0,
            maxFramerate: e.maxFramerate ?? 0,
            // @ts-expect-error scalabilityMode is not in the typedefs yet
            scalabilityMode: e.scalabilityMode ?? '',
          })),
        },
      });
    }

    let changed = false;
    for (const encoding of params.encodings) {
      if (encoding.active !== false) {
        encoding.active = false;
        changed = true;
      }
    }
    if (!changed) return;
    await sender.setParameters(params).catch((err) => {
      this.logger.error('Failed to disable video sender encodings:', err);
    });
  };
}
