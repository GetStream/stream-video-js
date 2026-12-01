/**
 * The parts of an hls.js `Hls` instance the HLS player uses.
 */
interface HlsJsInstance {
  loadSource(url: string): void;
  attachMedia(media: HTMLMediaElement): void;
  on(event: any, listener: (event: any, data: any) => void): void;
  recoverMediaError(): void;
  stopLoad(): void;
  destroy(): void;
  /**
   * Where live playback should be: the target distance from the live edge,
   * in seconds of media time. `null` before the playlist loads, or when the
   * stream isn't live.
   */
  readonly liveSyncPosition: number | null;
  /**
   * The recording time of the frame playing, from the playlist's
   * `#EXT-X-PROGRAM-DATE-TIME`. `null` when the playlist has none.
   */
  readonly playingDate: Date | null;
}

/**
 * The hls.js `Hls` class, as `import Hls from 'hls.js'` gives it. The client
 * never imports hls.js itself, so it works in React Native too.
 *
 * Only hls.js 1.x works (tested with 1.6): the player relies on its config
 * options, events and error details, not only on the members listed here.
 *
 * @beta
 */
export interface HlsJsConstructor {
  new (config?: any): HlsJsInstance;
  isSupported(): boolean;
  Events: { MANIFEST_PARSED: string; ERROR: string; FRAG_BUFFERED: string };
  ErrorTypes: { NETWORK_ERROR: string; MEDIA_ERROR: string };
  ErrorDetails: {
    MANIFEST_LOAD_ERROR: string;
    LEVEL_LOAD_ERROR: string;
    AUDIO_TRACK_LOAD_ERROR: string;
  };
}

/**
 * What the HLS player is doing:
 *
 * - `loading`: loading the stream, before the first frame plays.
 * - `playing`: the stream is playing.
 * - `buffering`: waiting for data after it played.
 * - `seeking`: loading after a seek.
 * - `paused`: paused, or waiting for the viewer to start it while autoplay
 *   is blocked.
 * - `ended`: the stream ended.
 *
 * @beta
 */
export type HlsPlaybackState =
  'loading' | 'playing' | 'buffering' | 'seeking' | 'paused' | 'ended';
