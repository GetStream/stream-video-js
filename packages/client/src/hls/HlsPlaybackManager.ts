import { distinctUntilChanged, filter, map, skip } from 'rxjs';
import { HLSPlayer } from './HLSPlayer';
import type { HlsJsConstructor } from './types';
import { HlsStatsReporter } from '../stats/hls';
import type { CallState, PlaybackType } from '../store';
import type { StreamClient } from '../coordinator/connection/client';
import type { JoinCallResponse, StatsOptions } from '../gen/coordinator';
import type {
  HLSPlaybackResponseShim,
  HLSStatsOptionsShim,
  PlaybackResponse,
} from '../gen/shims';
import type { ClientDetails } from '../gen/video/sfu/models/models';
import type { SpeakerState } from '../devices/SpeakerState';
import type { BlockedAudioTracker } from '../helpers/BlockedAudioTracker';
import { videoLoggerSystem } from '../logger';

export type HlsPlaybackManagerOptions = {
  state: CallState;
  speaker: SpeakerState;
  blockedAudioTracker: BlockedAudioTracker;
  streamClient: StreamClient;
  callType: string;
  callId: string;
  joinResponse: JoinCallResponse;
  playback: PlaybackResponse & HLSPlaybackResponseShim;
  clientDetails: ClientDetails;
  unifiedSessionId: string | undefined;
};

/** One player, playing one playlist URL. */
type Player = { url: string; stop: () => void };

/**
 * Plays a call's HLS stream, for the join that sent the viewer to HLS: one
 * player at a time, connected to the call state, the speaker, the
 * blocked-autoplay tracker and the HLS stats. Created on that join, and
 * disposed when the call leaves.
 */
export class HlsPlaybackManager {
  private readonly logger = videoLoggerSystem.getLogger('HlsPlaybackManager');
  private readonly state: CallState;
  private readonly speaker: SpeakerState;
  private readonly blockedAudioTracker: BlockedAudioTracker;
  private readonly streamClient: StreamClient;
  private readonly callType: string;
  private readonly callId: string;

  readonly playlistUrl: string;

  private readonly statsOptions: StatsOptions & HLSStatsOptionsShim;
  private readonly statsToken: string | undefined;
  private readonly callSessionId: string | undefined;
  private readonly unifiedSessionId: string | undefined;
  private readonly clientDetails: ClientDetails;

  private unregisterPlayer?: () => void;

  constructor(options: HlsPlaybackManagerOptions) {
    const { joinResponse, playback } = options;

    this.state = options.state;
    this.speaker = options.speaker;
    this.blockedAudioTracker = options.blockedAudioTracker;
    this.streamClient = options.streamClient;
    this.callType = options.callType;
    this.callId = options.callId;
    this.playlistUrl = playback.playlist_url;

    this.statsOptions = joinResponse.stats_options;
    this.statsToken = playback.stats_token;
    this.callSessionId = joinResponse.call.session?.id;
    this.unifiedSessionId = options.unifiedSessionId;
    this.clientDetails = options.clientDetails;
  }

  /**
   * Plays the call's HLS stream in `videoElement`, and follows it to its new
   * URL when the broadcast restarts. A new binding replaces the previous
   * one. See `Call.bindHlsVideoElement()`.
   *
   * @returns a function that stops playback in `videoElement`.
   */
  bind = (videoElement: HTMLVideoElement, Hls: HlsJsConstructor) => {
    const { playbackType } = this.state;
    if (playbackType.type !== 'hls') {
      throw new Error('The call is not on HLS playback');
    }
    this.unregisterPlayer?.();

    let player = this.play(Hls, videoElement, playbackType.playlistUrl);
    const unbindPlaylist = this.bindPlaylist((playlistUrl) => {
      player.stop();
      try {
        player = this.play(Hls, videoElement, playlistUrl);
      } catch (err) {
        this.logger.error('Failed to play the restarted HLS stream', err);
      }
    });
    const unbindSpeaker = this.bindSpeaker(videoElement);

    let unregistered = false;
    const unregister = () => {
      if (unregistered) return;
      unregistered = true;
      if (this.unregisterPlayer === unregister) {
        this.unregisterPlayer = undefined;
      }
      unbindPlaylist();
      player.stop();
      unbindSpeaker();
    };
    this.unregisterPlayer = unregister;

    return unregister;
  };

  /** Stops the player, if one plays. */
  dispose = () => {
    this.unregisterPlayer?.();
  };

  /** Starts a player on `url`, with its own stats session. */
  private play = (
    Hls: HlsJsConstructor,
    videoElement: HTMLVideoElement,
    url: string,
  ): Player => {
    const player = new HLSPlayer(Hls, videoElement, url, {
      onStateChange: (state) => {
        if (state === 'playing') {
          unmarkBlocked();
          this.state.setHlsPlaybackError(undefined);
        }
        if (state === 'ended') void reporter?.stop();
        this.state.setHlsPlaybackState(state);
      },
      onError: (error) => {
        this.logger.error(error.message, error);
        unmarkBlocked();
        // the player doesn't recover: its tracer holds the error
        void reporter?.stop();
        this.state.setHlsPlaybackError(error);
      },
      onAutoplayBlocked: () => {
        this.blockedAudioTracker.markBlocked(
          videoElement,
          true,
          undefined,
          () => videoElement.play(),
        );
      },
    });

    const reporter = this.createReporter(player);
    reporter?.start();
    const unmarkBlocked = () => {
      if (this.blockedAudioTracker.isBlocked(videoElement)) {
        this.blockedAudioTracker.markBlocked(videoElement, false);
      }
    };

    let stopped = false;
    const stop = () => {
      if (stopped) return;
      stopped = true;
      void reporter?.stop();
      player.destroy();
      unmarkBlocked();
      this.state.setHlsInstance(undefined);
      this.state.setHlsPlaybackState(undefined);
      this.state.setHlsPlaybackError(undefined);
    };

    try {
      player.start();
      this.state.setHlsInstance(player.getHls());
    } catch (err) {
      stop();
      throw err;
    }

    return { url, stop };
  };

  /**
   * The stats reporter of a player, or undefined when there are no reports:
   * turned off for the call, or the server couldn't sign a token.
   */
  private createReporter = (player: HLSPlayer) => {
    const { statsOptions, statsToken, callSessionId, unifiedSessionId } = this;
    if (
      statsOptions.enable_hls_stats === false ||
      !statsToken ||
      !callSessionId ||
      !unifiedSessionId
    ) {
      return;
    }

    return new HlsStatsReporter(this.streamClient, {
      options: statsOptions,
      statsToken,
      callSessionId,
      callType: this.callType,
      callId: this.callId,
      unifiedSessionId,
      clientDetails: this.clientDetails,
      player,
    });
  };

  /**
   * Calls `onRestart` with the new playlist URL when the broadcast restarts.
   *
   * @returns a function that stops following restarts.
   */
  private bindPlaylist = (onRestart: (playlistUrl: string) => void) => {
    const subscription = this.state.playbackType$
      .pipe(
        filter(
          (playback): playback is Extract<PlaybackType, { type: 'hls' }> =>
            playback.type === 'hls',
        ),
        map((playback) => playback.playlistUrl),
        distinctUntilChanged(),
        skip(1),
      )
      .subscribe(onRestart);
    return () => subscription.unsubscribe();
  };

  /**
   * Plays the stream on the call's speaker, as participants' audio is on
   * WebRTC: the output device of `call.speaker.select()` and the volume of
   * `call.speaker.setVolume()`.
   *
   * @returns a function that stops following the speaker.
   */
  private bindSpeaker = (videoElement: HTMLVideoElement) => {
    const { speaker } = this;
    const sinkSubscription = speaker.isDeviceSelectionSupported
      ? speaker.selectedDevice$.subscribe((deviceId) => {
          if (!('setSinkId' in videoElement)) return;
          if (videoElement.sinkId === deviceId) return;
          videoElement.setSinkId(deviceId).catch((err) => {
            this.logger.warn(`Can't set the HLS output device`, err);
          });
        })
      : undefined;
    const volumeSubscription = speaker.volume$.subscribe((volume) => {
      videoElement.volume = volume;
    });
    return () => {
      sinkSubscription?.unsubscribe();
      volumeSubscription.unsubscribe();
    };
  };
}
