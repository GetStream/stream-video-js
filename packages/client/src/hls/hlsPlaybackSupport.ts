import { isReactNative } from '../helpers/platforms';
import { videoLoggerSystem } from '../logger';

/**
 * Tells whether this platform can play HLS, so a join may declare it
 * (`playback_capabilities`). Registered once at SDK startup via
 * {@link setHlsPlaybackSupportProvider}.
 *
 * @internal
 */
export type HlsPlaybackSupportProvider = () => boolean;

/**
 * The default: web plays HLS with hls.js, which the app passes to
 * `call.bindHlsVideoElement()`. React Native has no player of its own, so
 * it declares HLS only once its SDK registers one.
 */
const defaultProvider: HlsPlaybackSupportProvider = () => !isReactNative();

let provider: HlsPlaybackSupportProvider = defaultProvider;

/**
 * Replaces the check of whether this platform can play HLS.
 *
 * @internal used by the React Native SDK.
 */
export const setHlsPlaybackSupportProvider = (
  newProvider: HlsPlaybackSupportProvider,
): void => {
  provider = newProvider;
};

export const isHlsPlaybackSupported = (): boolean => {
  try {
    return provider();
  } catch (err) {
    videoLoggerSystem
      .getLogger('HlsPlaybackSupport')
      .warn('HLS playback support check failed', err);
    return false;
  }
};
