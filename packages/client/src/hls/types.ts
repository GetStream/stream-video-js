import type { HLSPlaybackStats } from '../gen/coordinator';
import type { HlsStatsTracer } from '../stats/hls/HlsStatsTracer';
import type { HlsPlaybackError } from './HLSPlayer';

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
 */
export type HlsPlaybackState =
  'loading' | 'playing' | 'buffering' | 'seeking' | 'paused' | 'ended';

/** What a player reads from the stream for a stats report. */
export type HlsPlayerMetrics = Pick<
  HLSPlaybackStats,
  'width' | 'height' | 'dropped_frames' | 'buffer_length_ms' | 'live_latency_ms'
>;

/** How a player tells the call what it is doing. */
export type HlsPlayerCallbacks = {
  /** Called with the initial `loading` on `start()`, then on each change. */
  onStateChange: (state: HlsPlaybackState) => void;
  /** Called when playback can't start or can't recover. */
  onError: (error: HlsPlaybackError) => void;
  /**
   * Called when the platform blocks autoplay; the stream itself is fine.
   * Only players with a `mediaElement` report it.
   */
  onAutoplayBlocked: () => void;
};

/**
 * A player for one playlist URL, which the call drives: it starts it, sends
 * it the speaker volume and output device, reads its stats, and destroys
 * it. The web player plays in a `<video>` with hls.js; another platform
 * (React Native) brings its own.
 *
 * @internal
 */
export interface HlsPlayer {
  /** Counts the playback for the stats reports; the player feeds it. */
  readonly stats: HlsStatsTracer;
  /**
   * The media element the stream plays in, where there is one (web). Blocked
   * autoplay is tracked on it, and resumed with its `play()`.
   */
  readonly mediaElement?: HTMLMediaElement;
  /** Starts loading and playing. Calls `onStateChange('loading')` first. */
  start: () => void;
  /** Stops playback and releases the player. */
  destroy: () => void;
  /** What the player reads from the stream right now. */
  getMetrics: () => HlsPlayerMetrics;
  /** Sets the playback volume, from 0 to 1. */
  setVolume: (volume: number) => void;
  /** Plays on this audio output device, where the platform can choose one. */
  setSinkId?: (deviceId: string) => Promise<void>;
}

/**
 * Creates the player for `playlistUrl`, reporting to `callbacks`. The call
 * creates a new player when the broadcast restarts on a new URL.
 *
 * @internal
 */
export type HlsPlayerFactory = (
  playlistUrl: string,
  callbacks: HlsPlayerCallbacks,
) => HlsPlayer;
