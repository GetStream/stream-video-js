import React, {
  useEffect,
  useMemo,
  useState,
  useSyncExternalStore,
} from 'react';
import {
  AppState,
  Platform,
  type StyleProp,
  StyleSheet,
  type ViewStyle,
} from 'react-native';
import { videoLoggerSystem } from '@stream-io/video-client';
import { useCall, useCallStateHooks } from '@stream-io/video-react-bindings';
import type { ReactVideoProps } from 'react-native-video';
import type { VideoContentFit } from 'expo-video';
import {
  getExpoVideoLib,
  getReactNativeVideoLib,
} from '../../../utils/internal/optionallibs';
import {
  type BaseHlsPlayer,
  ExpoVideoPlayer,
  getHlsVideoBackend,
  type HlsVideoBackend,
  ReactNativeVideoPlayer,
} from '../../../modules/hls';
import { ViewerHlsStatus } from './ViewerHlsStatus';

/**
 * Android: how many times Media3 retries a failed playlist or segment load
 * before it reports an error, so short network drops recover in the player.
 */
const ANDROID_MIN_LOAD_RETRY_COUNT = 30;

export type HlsVideoProps = {
  /**
   * How the stream fits the view.
   *
   * @default 'contain'
   */
  resizeMode?: 'none' | 'contain' | 'cover' | 'stretch';
  /** Pauses playback; on resume, playback jumps back to the live edge. */
  paused?: boolean;
  /** Mutes the stream. */
  muted?: boolean;
  /**
   * The video library to play the stream with, when both are installed.
   * Without it, or when it is not installed, `react-native-video` plays it,
   * then `expo-video`.
   */
  preferredVideoPlayer?: HlsVideoBackend;
  style?: StyleProp<ViewStyle>;
};

type HlsPlayer = ReactNativeVideoPlayer | ExpoVideoPlayer;

const logger = videoLoggerSystem.getLogger('HlsVideo');

/**
 * Renders the call's HLS stream, when the backend sent this viewer to HLS at
 * join time (`usePlaybackType().type === 'hls'`). The playlist comes from the
 * call, not from props. Read the playback state with `useHlsPlaybackState()`.
 *
 * Needs `react-native-video` (6.19 or later) or `expo-video` installed;
 * renders nothing without either.
 *
 * Render one `<HlsVideo />` per call: one view plays the stream at a time, so
 * rendering another restarts playback in it and stops the previous one.
 */
export const HlsVideo = ({ preferredVideoPlayer, ...props }: HlsVideoProps) => {
  const call = useCall();
  const { usePlaybackType } = useCallStateHooks();
  const isHls = usePlaybackType().type === 'hls';
  const [player, setPlayer] = useState<HlsPlayer>();

  const backend = useMemo(
    () => getHlsVideoBackend(preferredVideoPlayer),
    [preferredVideoPlayer],
  );

  useEffect(() => {
    if (!call || !isHls) return;
    if (!backend) {
      logger.error(
        'HLS playback failed: no video library found. Install react-native-video (6.19 or later) or expo-video.',
      );
      return;
    }

    let unbind: (() => void) | undefined;
    try {
      // called again with the new URL when the broadcast restarts
      unbind = call.bindHlsPlayer((playlistUrl, callbacks) => {
        const next =
          backend === 'expo-video'
            ? new ExpoVideoPlayer(playlistUrl, callbacks)
            : new ReactNativeVideoPlayer(playlistUrl, callbacks);
        setPlayer(next);
        return next;
      });
    } catch (err) {
      logger.error('Failed to start HLS playback', err);
    }

    return () => {
      unbind?.();
      setPlayer(undefined);
    };
  }, [call, isHls, backend]);

  if (!player) return null;

  return (
    <>
      {player instanceof ExpoVideoPlayer ? (
        <ExpoVideoHlsView key={player.id} player={player} {...props} />
      ) : (
        <ReactNativeVideoHlsView key={player.id} player={player} {...props} />
      )}
      <ViewerHlsStatus />
    </>
  );
};

/**
 * Resumes playback when the app becomes active again, or reloads it after a
 * long time away.
 */
const useResumeAfterInactive = <S extends object>(player: BaseHlsPlayer<S>) => {
  useEffect(() => {
    const subscription = AppState.addEventListener('change', (next) => {
      if (next === 'active') {
        player.resumeAfterInactive();
      } else {
        player.markInactive();
      }
    });
    return () => subscription.remove();
  }, [player]);
};

type HlsViewProps = Omit<HlsVideoProps, 'preferredVideoPlayer'>;

const ReactNativeVideoHlsView = ({
  player,
  style,
  resizeMode = 'contain',
  paused = false,
  muted = false,
}: HlsViewProps & { player: ReactNativeVideoPlayer }) => {
  const Video = getReactNativeVideoLib()?.default;
  const { reloadKey, volume } = useSyncExternalStore(
    player.subscribe,
    player.getSnapshot,
  );

  useEffect(() => {
    player.setPaused(paused);
  }, [player, paused]);

  useResumeAfterInactive(player);

  if (!Video) return null;

  const videoProps: ReactVideoProps = {
    source: {
      uri: player.playlistUrl,
      ...(Platform.OS === 'android' && {
        minLoadRetryCount: ANDROID_MIN_LOAD_RETRY_COUNT,
      }),
    },
    onLoadStart: player.handleLoadStart,
    onLoad: player.handleLoad,
    onReadyForDisplay: player.handleReadyForDisplay,
    onPlaybackStateChanged: player.handlePlaybackStateChanged,
    onBuffer: player.handleBuffer,
    onProgress: player.handleProgress,
    onBandwidthUpdate: player.handleBandwidthUpdate,
    onEnd: player.handleEnd,
    onError: player.handleError,
  };

  return (
    <Video
      key={reloadKey}
      ref={player.setView}
      style={[styles.video, style]}
      resizeMode={resizeMode}
      paused={paused}
      muted={muted}
      volume={volume}
      ignoreSilentSwitch="ignore"
      playInBackground={false}
      playWhenInactive={true}
      reportBandwidth={true}
      progressUpdateInterval={1000}
      {...videoProps}
    />
  );
};

const CONTENT_FIT: Record<
  NonNullable<HlsVideoProps['resizeMode']>,
  VideoContentFit
> = {
  none: 'contain',
  contain: 'contain',
  cover: 'cover',
  stretch: 'fill',
};

const ExpoVideoHlsView = ({
  player,
  style,
  resizeMode = 'contain',
  paused = false,
  muted = false,
}: HlsViewProps & { player: ExpoVideoPlayer }) => {
  const VideoView = getExpoVideoLib()?.VideoView;
  const { videoPlayer } = useSyncExternalStore(
    player.subscribe,
    player.getSnapshot,
  );

  useEffect(() => {
    player.setPaused(paused);
  }, [player, paused]);

  useEffect(() => {
    player.setMuted(muted);
  }, [player, muted]);

  useResumeAfterInactive(player);

  if (!VideoView || !videoPlayer) return null;

  return (
    <VideoView
      player={videoPlayer}
      style={[styles.video, style]}
      contentFit={CONTENT_FIT[resizeMode]}
      nativeControls={false}
      allowsPictureInPicture={false}
      onFirstFrameRender={player.handleFirstFrameRender}
    />
  );
};

const styles = StyleSheet.create({
  video: {
    flex: 1,
    backgroundColor: 'black',
  },
});
