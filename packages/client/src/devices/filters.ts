export type MediaStreamFilter = (input: MediaStream) => MediaStreamFilterResult;
export type MediaStreamFilterCleanup = () => void;

export interface MediaStreamFilterResult {
  /**
   * Transformed media stream. If the filter is asynchronous, a promise which
   * resolves with a transformed media stream.
   */
  output: MediaStream | Promise<MediaStream>;

  /**
   * An optional cleanup callback. It is called when the filter is stopped, and
   * when it is unregistered.
   */
  stop?: MediaStreamFilterCleanup;
}

export interface MediaStreamFilterOptions {
  /**
   * The capture constraints the filter needs, applied over the device
   * constraints while the filter is registered. For example, noise
   * cancellation turns the browser's own noise suppression off. Swapping to
   * or from a filter with constraints restarts the device, as they only
   * apply to a new stream.
   */
  constraints?: MediaTrackConstraints;
}

export interface MediaStreamFilterEntry {
  start: MediaStreamFilter;

  /**
   * The capture constraints the filter needs, if any.
   */
  constraints: MediaTrackConstraints | undefined;

  /**
   * When the filter is running, it holds a cleanup callback returned when the filter
   * was started.
   */
  stop: MediaStreamFilterCleanup | undefined;
}

export interface MediaStreamFilterRegistrationResult {
  /**
   * Promise that resolves when the filter is applied to the stream.
   */
  registered: Promise<void>;

  /**
   * Function that can be called to unregister the filter. It does nothing
   * when a newer filter already replaced this one.
   */
  unregister: () => Promise<void>;
}
