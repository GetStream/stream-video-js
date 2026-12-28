import type { HlsPlayerCallbacks } from '@stream-io/video-client';
import type {
  StatusChangeEventPayload,
  TimeUpdateEventPayload,
  VideoPlayer,
  VideoSource,
  VideoTrack,
} from 'expo-video';
import { getExpoVideoLib } from '../../utils/internal/optionallibs';
import { BaseHlsPlayer, type HlsErrorReason } from './BaseHlsPlayer';
import {
  IOS_DECODER_ERRORS,
  IOS_PERMANENT_HTTP_ERRORS,
  IOS_SOURCE_ERRORS,
} from './iosErrorCodes';

/**
 * How many reloads in a row may fail after the first frame. `expo-video`
 * reports errors as text only, so a playlist that is gone for good (403, 404)
 * can't always be told from a network drop: past this, playback fails instead
 * of retrying forever (about 50 s with the reload backoff).
 */
export const EXPO_VIDEO_MAX_RELOAD_ATTEMPTS = 8;

/** How long an error message the stats reports carry may be. */
const MAX_ERROR_MESSAGE_LENGTH = 120;

/** HTTP statuses that a reload does not fix. */
const PERMANENT_HTTP_STATUSES = new Set([401, 403, 404, 410]);

/**
 * Sorts an `expo-video` error into a reason, and the code the stats reports
 * carry (`error_code`): `<reason> expo: <message>`.
 *
 * `expo-video` reports only a message: iOS sends the `NSError`'s localized
 * description (which names the domain and code for CoreMedia and NSURL
 * errors), Android `A playback exception has occurred: <message> <cause>`
 * (Media3 names the HTTP status: `Response code: 404`). An error the message
 * doesn't explain counts as a network error, so it is retried.
 */
export const classifyExpoVideoError = (
  message: string | undefined,
): { reason: HlsErrorReason; code: string } => {
  const text = message ?? '';
  const reason = getExpoVideoErrorReason(text);
  const trimmed = text.trim().slice(0, MAX_ERROR_MESSAGE_LENGTH) || 'unknown';
  return { reason, code: `${reason} expo: ${trimmed}` };
};

const getExpoVideoErrorReason = (text: string): HlsErrorReason => {
  const httpStatus = /response code:?\s*(\d{3})/i.exec(text);
  if (httpStatus) {
    return PERMANENT_HTTP_STATUSES.has(Number(httpStatus[1]))
      ? 'source'
      : 'network';
  }

  const iosError = /(\w+ErrorDomain) error (-?\d+)/.exec(text);
  if (iosError) {
    const [, domain, rawCode] = iosError;
    const code = Number(rawCode);
    if (domain === 'NSURLErrorDomain') return 'network';
    if (IOS_PERMANENT_HTTP_ERRORS.has(code)) return 'source';
    if (IOS_SOURCE_ERRORS.has(code)) return 'source';
    if (IOS_DECODER_ERRORS.has(code)) return 'decoder';
  }

  return 'network';
};

/**
 * How far the playhead is behind live, in milliseconds, from `expo-video`'s
 * offset from live (seconds; `null` when the stream has no program date
 * time).
 */
export const getExpoLiveLatencyMs = (
  currentOffsetFromLive: number | null | undefined,
) => {
  if (typeof currentOffsetFromLive !== 'number') return 0;
  if (!(currentOffsetFromLive > 0)) return 0;
  return Math.round(currentOffsetFromLive * 1000);
};

export type ExpoVideoPlayerSnapshot = {
  /** The native player the `<VideoView>` renders. */
  readonly videoPlayer: VideoPlayer | null;
};

type Subscription = { remove: () => void };

/**
 * Plays one HLS playlist with `expo-video`, for `call.bindHlsPlayer()`. The
 * native player (`createVideoPlayer`) is created on `start()` and released
 * on `destroy()`;
 * `<HlsVideo />` renders it in a `<VideoView>` and forwards the first frame
 * here. The player turns the native player's events into the call's playback
 * state, stats and errors.
 *
 * @internal
 */
export class ExpoVideoPlayer extends BaseHlsPlayer<ExpoVideoPlayerSnapshot> {
  private subscriptions: Subscription[] = [];
  private volume = 1;
  private muted = false;

  constructor(playlistUrl: string, callbacks: HlsPlayerCallbacks) {
    super(
      playlistUrl,
      callbacks,
      { videoPlayer: null },
      { maxReloadAttempts: EXPO_VIDEO_MAX_RELOAD_ATTEMPTS },
    );
  }

  setVolume = (volume: number) => {
    this.volume = volume;
    const { videoPlayer } = this.getSnapshot();
    if (videoPlayer) videoPlayer.volume = volume;
  };

  /** Mutes the stream. */
  setMuted = (muted: boolean) => {
    this.muted = muted;
    const { videoPlayer } = this.getSnapshot();
    if (videoPlayer) videoPlayer.muted = muted;
  };

  // `<VideoView>` events

  /** The first frame (`onFirstFrameRender`). */
  handleFirstFrameRender = () => {
    this.firstFrame();
  };

  // The native player

  private get source(): VideoSource {
    // iOS reads the video tracks only when it knows the source is HLS
    return { uri: this.playlistUrl, contentType: 'hls' };
  }

  protected override startMedia = () => {
    const createVideoPlayer = getExpoVideoLib()?.createVideoPlayer;
    if (!createVideoPlayer) {
      this.playbackError('other', 'other expo: expo-video is not installed');
      return;
    }
    let videoPlayer: VideoPlayer;
    try {
      videoPlayer = createVideoPlayer(this.source);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      const { code } = classifyExpoVideoError(message);
      this.playbackError('other', code);
      return;
    }
    videoPlayer.timeUpdateEventInterval = 1;
    videoPlayer.staysActiveInBackground = false;
    videoPlayer.volume = this.volume;
    videoPlayer.muted = this.muted;
    this.subscriptions = [
      videoPlayer.addListener('statusChange', this.handleStatusChange),
      videoPlayer.addListener('playingChange', this.syncState),
      videoPlayer.addListener('timeUpdate', this.handleTimeUpdate),
      videoPlayer.addListener('videoTrackChange', ({ videoTrack }) =>
        this.handleVideoTrack(videoTrack),
      ),
      videoPlayer.addListener('sourceLoad', () =>
        this.handleVideoTrack(videoPlayer.videoTrack),
      ),
      videoPlayer.addListener('playToEnd', this.handleEnd),
    ];
    this.update({ videoPlayer });
    if (!this.isPaused) videoPlayer.play();
  };

  protected override pauseMedia = (paused: boolean) => {
    const { videoPlayer } = this.getSnapshot();
    if (!videoPlayer) return;
    if (paused) {
      videoPlayer.pause();
    } else {
      videoPlayer.play();
    }
  };

  protected reloadMedia = () => {
    const { videoPlayer } = this.getSnapshot();
    if (!videoPlayer) return;
    videoPlayer
      .replaceAsync(this.source)
      .then(() => {
        if (this.isStopped || this.isPaused) return;
        videoPlayer.play();
      })
      .catch((err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        const { reason, code } = classifyExpoVideoError(message);
        this.playbackError(reason, code);
      });
  };

  protected resumeMedia = () => {
    this.getSnapshot().videoPlayer?.play();
  };

  protected canResumeMedia = () => !!this.getSnapshot().videoPlayer;

  protected releaseMedia = () => {
    const { videoPlayer } = this.getSnapshot();
    this.subscriptions.forEach((subscription) => subscription.remove());
    this.subscriptions = [];
    if (!videoPlayer) return;
    try {
      videoPlayer.pause();
      videoPlayer.release();
    } catch {
      // already released natively
    }
  };

  private handleStatusChange = ({
    status,
    error,
  }: StatusChangeEventPayload) => {
    if (this.isStopped) return;
    if (status === 'error') {
      const { reason, code } = classifyExpoVideoError(error?.message);
      this.playbackError(reason, code);
      return;
    }
    this.syncState();
  };

  /**
   * Derives the playback state from the native player: playing when it plays
   * with media ready, otherwise loading before the first frame and buffering
   * after it, unless the viewer or the app paused it.
   */
  private syncState = () => {
    const { videoPlayer } = this.getSnapshot();
    if (this.isStopped || !videoPlayer) return;
    const { status, playing } = videoPlayer;
    if (status === 'error') return;
    this.isBuffering = status === 'loading';
    if (playing && status === 'readyToPlay') {
      this.setState('playing');
      return;
    }
    if (this.isPaused || this.state === 'ended') return;
    // paused because the app left the foreground: neither watched nor a stall
    if (this.inactiveSince !== undefined && this.hasPlayed) {
      this.setState('paused');
      return;
    }
    // not paused by the viewer: waiting for data
    this.setState(this.hasPlayed ? 'buffering' : 'loading');
  };

  private handleTimeUpdate = ({
    currentTime,
    bufferedPosition,
    currentOffsetFromLive,
  }: TimeUpdateEventPayload) => {
    if (this.isStopped) return;
    // -1 when the buffer is unknown
    this.bufferLengthMs =
      bufferedPosition >= 0
        ? Math.max(0, Math.round((bufferedPosition - currentTime) * 1000))
        : 0;
    this.liveLatencyMs = getExpoLiveLatencyMs(currentOffsetFromLive);
    this.progress(currentTime);
  };

  private handleVideoTrack = (videoTrack: VideoTrack | null) => {
    if (this.isStopped || !videoTrack) return;
    const { size, averageBitrate, bitrate, peakBitrate } = videoTrack;
    if (size.width && size.height) {
      this.width = Math.round(size.width);
      this.height = Math.round(size.height);
    }
    const trackBitrate = averageBitrate ?? bitrate ?? peakBitrate;
    if (trackBitrate) this.bitrate = trackBitrate;
  };

  private handleEnd = () => {
    if (this.isStopped) return;
    this.setState('ended');
  };
}
