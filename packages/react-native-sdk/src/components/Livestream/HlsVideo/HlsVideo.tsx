import React, { useEffect, useState, useSyncExternalStore } from 'react';
import {
  AppState,
  Platform,
  type StyleProp,
  StyleSheet,
  type ViewStyle,
} from 'react-native';
import { videoLoggerSystem } from '@stream-io/video-client';
import { useCall, usePlaybackType } from '@stream-io/video-react-bindings';
import type { ReactVideoProps } from 'react-native-video';
import { getReactNativeVideoLib } from '../../../utils/internal/optionallibs';
import { ReactNativeVideoPlayer } from '../../../modules/hls';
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
  style?: StyleProp<ViewStyle>;
};

const logger = videoLoggerSystem.getLogger('HlsVideo');

/**
 * Renders the call's HLS stream, when the backend sent this viewer to HLS at
 * join time (`usePlaybackType().type === 'hls'`). The playlist comes from the
 * call, not from props. Read the playback state with `useHlsPlaybackState()`.
 *
 * Needs `react-native-video` (v6) installed; renders nothing without it.
 *
 * Render one `<HlsVideo />` per call: one view plays the stream at a time, so
 * rendering another restarts playback in it and stops the previous one.
 */
export const HlsVideo = (props: HlsVideoProps) => {
  const call = useCall();
  const isHls = usePlaybackType().type === 'hls';
  const [player, setPlayer] = useState<ReactNativeVideoPlayer>();

  useEffect(() => {
    if (!call || !isHls) return;
    if (!getReactNativeVideoLib()?.default) {
      logger.error(
        'HLS playback failed: no Video component found in react-native-video. Make sure react-native-video v6 is installed.',
      );
      return;
    }

    let unbind: (() => void) | undefined;
    try {
      // called again with the new URL when the broadcast restarts
      unbind = call.bindHlsPlayer((playlistUrl, callbacks) => {
        const next = new ReactNativeVideoPlayer(playlistUrl, callbacks);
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
  }, [call, isHls]);

  if (!player) return null;

  return (
    <>
      <HlsPlayerComponent key={player.id} player={player} {...props} />
      <ViewerHlsStatus />
    </>
  );
};

const HlsPlayerComponent = ({
  player,
  style,
  resizeMode = 'contain',
  paused = false,
  muted = false,
}: HlsVideoProps & { player: ReactNativeVideoPlayer }) => {
  const Video = getReactNativeVideoLib()?.default;
  const { reloadKey, volume } = useSyncExternalStore(
    player.subscribe,
    player.getSnapshot,
  );

  useEffect(() => {
    player.setPaused(paused);
  }, [player, paused]);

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

const styles = StyleSheet.create({
  video: {
    flex: 1,
    backgroundColor: 'black',
  },
});
