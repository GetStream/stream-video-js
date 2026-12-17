import type { HlsPlayerCallbacks } from '@stream-io/video-client';
import type {
  OnBandwidthUpdateData,
  OnBufferData,
  OnLoadData,
  OnPlaybackStateChangedData,
  OnProgressData,
  OnVideoErrorData,
  VideoRef,
} from 'react-native-video';
import { BaseHlsPlayer, type HlsErrorReason } from './BaseHlsPlayer';
import {
  IOS_DECODER_ERRORS,
  IOS_PERMANENT_HTTP_ERRORS,
  IOS_SOURCE_ERRORS,
} from './iosErrorCodes';

/**
 * `currentPlaybackTime` (the `#EXT-X-PROGRAM-DATE-TIME` of the playhead) is
 * in seconds on iOS and in milliseconds on Android: values below this are
 * seconds.
 */
const PROGRAM_DATE_TIME_SECONDS_MAX = 1e11;

/**
 * Sorts a `react-native-video` error into a reason, and the code the stats
 * reports carry (`error_code`): `<reason> <platform code>`.
 *
 * Android reports Media3's `PlaybackException` error code: 1xxx misc (1002
 * is behind the live window, fixed by a reload), 2xxx IO, 3xxx parsing,
 * 4xxx decoding. iOS reports an `NSError` domain and code.
 */
export const classifyVideoError = ({
  error,
}: OnVideoErrorData): { reason: HlsErrorReason; code: string } => {
  const { domain, code, errorCode } = error;

  let reason: HlsErrorReason = 'other';
  let raw: string;
  if (domain) {
    raw = `${domain} ${code ?? 0}`;
    if (domain === 'NSURLErrorDomain') {
      reason = 'network';
    } else if (code !== undefined && IOS_PERMANENT_HTTP_ERRORS.has(code)) {
      reason = 'source';
    } else if (code !== undefined && IOS_SOURCE_ERRORS.has(code)) {
      reason = 'source';
    } else if (code !== undefined && IOS_DECODER_ERRORS.has(code)) {
      reason = 'decoder';
    } else if (domain === 'CoreMediaErrorDomain') {
      // other CoreMedia errors are playlist and segment loading failures
      reason = 'network';
    }
  } else {
    raw = errorCode ?? String(code ?? 'unknown');
    const numeric = Number(raw);
    if (numeric === 1002 || (numeric >= 2000 && numeric < 3000)) {
      reason = 'network';
    } else if (numeric >= 3000 && numeric < 4000) {
      reason = 'source';
    } else if (numeric >= 4000 && numeric < 5000) {
      reason = 'decoder';
    }
  }

  return { reason, code: `${reason} ${raw}` };
};

/**
 * How far the playhead is behind live, in milliseconds: by its program date
 * time (`#EXT-X-PROGRAM-DATE-TIME`) against the device clock where the stream
 * has one, as the native SDKs report it, otherwise by the end of the seekable
 * range.
 */
export const getLiveLatencyMs = (
  currentTime: number,
  seekableDuration: number,
  programDateTime: number | undefined,
) => {
  if (programDateTime && programDateTime > 0) {
    const programDateTimeMs =
      programDateTime < PROGRAM_DATE_TIME_SECONDS_MAX
        ? programDateTime * 1000
        : programDateTime;
    return Math.max(0, Math.round(Date.now() - programDateTimeMs));
  }
  if (!(seekableDuration > 0)) return 0;
  return Math.max(0, Math.round((seekableDuration - currentTime) * 1000));
};

export type ReactNativeVideoPlayerSnapshot = {
  /** Changes to reload the stream: the `<Video>` is re-keyed with it. */
  readonly reloadKey: number;
  readonly volume: number;
};

/**
 * Plays one HLS playlist in a `react-native-video` `<Video>`, for
 * `call.bindHlsPlayer()`. `<HlsVideo />` renders the `<Video>` and forwards
 * its events here; the player turns them into the call's playback state,
 * stats and errors, and tells the view when to reload or resume.
 *
 * @internal
 */
export class ReactNativeVideoPlayer extends BaseHlsPlayer<ReactNativeVideoPlayerSnapshot> {
  private view: VideoRef | null = null;

  constructor(playlistUrl: string, callbacks: HlsPlayerCallbacks) {
    super(playlistUrl, callbacks, { reloadKey: 0, volume: 1 });
  }

  setVolume = (volume: number) => {
    if (volume === this.getSnapshot().volume) return;
    this.update({ volume });
  };

  /** The `<Video>` ref, to resume with. */
  setView = (view: VideoRef | null) => {
    this.view = this.isDestroyed ? null : view;
  };

  // `<Video>` events

  handleLoadStart = () => {
    if (this.isStopped || this.hasPlayed) return;
    this.setState('loading');
  };

  handleLoad = (data: Pick<OnLoadData, 'naturalSize'>) => {
    if (this.isStopped) return;
    this.width = Math.round(data.naturalSize.width);
    this.height = Math.round(data.naturalSize.height);
  };

  /**
   * The first frame. Android sends it again on every pause and resume (on any
   * `playWhenReady` change), so after the first frame the state follows
   * `onPlaybackStateChanged` only.
   */
  handleReadyForDisplay = () => {
    this.firstFrame();
  };

  handlePlaybackStateChanged = (data: OnPlaybackStateChangedData) => {
    if (this.isStopped) return;
    this.isSeeking = data.isSeeking;
    if (data.isPlaying) {
      this.isBuffering = false;
      this.setState('playing');
      return;
    }
    if (this.isPaused || this.state === 'ended') return;
    if (data.isSeeking) {
      this.setState(this.hasPlayed ? 'seeking' : 'loading');
      return;
    }
    // paused because the app left the foreground: neither watched nor a stall
    if (this.inactiveSince !== undefined && this.hasPlayed) {
      this.setState('paused');
      return;
    }
    // not paused by the viewer: waiting for data
    this.setState(this.hasPlayed ? 'buffering' : 'loading');
  };

  handleBuffer = (data: OnBufferData) => {
    if (this.isStopped) return;
    this.isBuffering = data.isBuffering;
    if (!data.isBuffering || this.isPaused || this.state === 'ended') return;
    // still paused while the app is away
    if (this.inactiveSince !== undefined && this.state === 'paused') return;
    if (!this.hasPlayed) {
      this.setState('loading');
    } else if (!this.isSeeking) {
      this.setState('buffering');
    }
  };

  handleProgress = (data: OnProgressData) => {
    if (this.isStopped) return;
    const { currentTime, playableDuration, seekableDuration } = data;
    // the program date time of the playhead: sent natively, but missing from
    // the typings (seconds on iOS, milliseconds on Android)
    const { currentPlaybackTime } = data as OnProgressData & {
      currentPlaybackTime?: number;
    };
    this.bufferLengthMs = Math.max(
      0,
      Math.round((playableDuration - currentTime) * 1000),
    );
    this.liveLatencyMs = getLiveLatencyMs(
      currentTime,
      seekableDuration,
      currentPlaybackTime,
    );
    this.progress(currentTime);
  };

  handleBandwidthUpdate = (data: OnBandwidthUpdateData) => {
    if (this.isStopped) return;
    this.bitrate = data.bitrate;
    if (data.width && data.height) {
      this.width = Math.round(data.width);
      this.height = Math.round(data.height);
    }
  };

  handleEnd = () => {
    if (this.isStopped) return;
    this.setState('ended');
  };

  handleError = (data: OnVideoErrorData) => {
    const { reason, code } = classifyVideoError(data);
    this.playbackError(reason, code);
  };

  // The native player

  protected reloadMedia = () => {
    this.update({ reloadKey: this.getSnapshot().reloadKey + 1 });
  };

  protected resumeMedia = () => {
    this.view?.resume();
  };

  protected canResumeMedia = () => !!this.view;

  protected releaseMedia = () => {
    this.view = null;
  };
}
