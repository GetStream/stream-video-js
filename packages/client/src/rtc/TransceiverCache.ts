import type { PublishOption, TrackType } from '../gen/video/sfu/models/models';
import type { OptimalVideoLayer } from './layers';
import type { PublishBundle, TrackLayersCache } from './types';

export class TransceiverCache {
  private readonly cache: PublishBundle[] = [];
  private readonly layers: TrackLayersCache[] = [];

  /**
   * An array maintaining the order how transceivers were added to the peer connection.
   * This is needed because some browsers (Firefox) don't reliably report
   * trackId and `mid` parameters.
   */
  private readonly transceiverOrder: RTCRtpTransceiver[] = [];

  /**
   * Adds a transceiver to the cache.
   */
  add = (bundle: PublishBundle) => {
    this.cache.push(bundle);
    this.transceiverOrder.push(bundle.transceiver);
  };

  /**
   * Retires a failed sender from the reusable cache.
   *
   * A transceiver that never reached an m-section also leaves the creation
   * history: once stopped, it is left out of every later offer, so counting
   * it would shift the `mid` index of every transceiver added after it. One
   * that is already associated keeps its slot, since its m-section survives
   * as a rejected one.
   */
  remove = (transceiver: RTCRtpTransceiver) => {
    const index = this.cache.findIndex((b) => b.transceiver === transceiver);
    if (index !== -1) this.cache.splice(index, 1);
    if (transceiver.mid) return;
    const orderIndex = this.transceiverOrder.indexOf(transceiver);
    if (orderIndex !== -1) this.transceiverOrder.splice(orderIndex, 1);
  };

  /**
   * Gets the transceiver for the given publish option.
   */
  get = (publishOption: PublishOption): PublishBundle | undefined => {
    return this.getBy(publishOption.id, publishOption.trackType);
  };

  /**
   * Gets the transceiver for the given publish option id and track type.
   */
  getBy = (publishOptionId: number, trackType: TrackType) => {
    return this.cache.find(
      (bundle) =>
        bundle.publishOption.id === publishOptionId &&
        bundle.publishOption.trackType === trackType,
    );
  };

  /**
   * Updates the cached bundle with the given patch.
   */
  update = (publishOption: PublishOption, patch: Partial<PublishBundle>) => {
    const bundle = this.get(publishOption);
    if (bundle) Object.assign(bundle, patch);
  };

  /**
   * Checks if the cache has the given publish option.
   */
  has = (publishOption: PublishOption): boolean => {
    return !!this.get(publishOption);
  };

  /**
   * Finds the first transceiver that satisfies the given predicate.
   */
  find = (
    predicate: (bundle: PublishBundle) => boolean,
  ): PublishBundle | undefined => {
    return this.cache.find(predicate);
  };

  /**
   * Provides all the items in the cache.
   */
  items = (): PublishBundle[] => {
    return this.cache;
  };

  /**
   * Init index of the transceiver in the cache.
   */
  indexOf = (transceiver: RTCRtpTransceiver): number => {
    return this.transceiverOrder.indexOf(transceiver);
  };

  /**
   * Gets cached video layers for the given track.
   */
  getLayers = (
    publishOption: PublishOption,
  ): OptimalVideoLayer[] | undefined => {
    const entry = this.layers.find(
      (item) =>
        item.publishOption.id === publishOption.id &&
        item.publishOption.trackType === publishOption.trackType,
    );
    return entry?.layers;
  };

  /**
   * Sets the video layers for the given track.
   */
  setLayers = (
    publishOption: PublishOption,
    layers: OptimalVideoLayer[] = [],
  ) => {
    const entry = this.findLayer(publishOption);
    if (entry) {
      entry.layers = layers;
    } else {
      this.layers.push({ publishOption, layers });
    }
  };

  private findLayer = (publishOption: PublishOption) => {
    return this.layers.find(
      (item) =>
        item.publishOption.id === publishOption.id &&
        item.publishOption.trackType === publishOption.trackType,
    );
  };
}
