import React, { useEffect } from 'react';
import { Pressable, StyleSheet, Text, View } from 'react-native';
import { router, useLocalSearchParams } from 'expo-router';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import {
  callManager,
  LivestreamPlayer,
  useCallStateHooks,
  videoLoggerSystem,
} from '@stream-io/video-react-native-sdk';

const logger = videoLoggerSystem.getLogger('LivestreamScreen');

export default function LivestreamScreen() {
  const { callId, hls } = useLocalSearchParams<{
    callId: string;
    hls?: string;
  }>();
  const insets = useSafeAreaInsets();

  useEffect(() => {
    callManager.start({ audioRole: 'listener' });
    return () => {
      callManager.stop();
    };
  }, []);

  if (!callId) return null;

  return (
    <View style={styles.container}>
      <LivestreamPlayer
        callType="livestream"
        callId={callId}
        enableHlsPlayback={hls === 'true'}
      >
        <PlaybackStatus top={insets.top} />
      </LivestreamPlayer>
    </View>
  );
}

/** Shows how the viewer watches: over WebRTC, or over HLS (expo-video). */
const PlaybackStatus = ({ top }: { top: number }) => {
  const { usePlaybackType, useHlsPlaybackState } = useCallStateHooks();
  const playbackType = usePlaybackType();
  const { state, error } = useHlsPlaybackState();

  useEffect(() => {
    if (playbackType.type === 'hls') {
      logger.info(`Playback: hls (${playbackType.playlistUrl})`);
    } else {
      logger.info(`Playback: ${playbackType.type}`);
    }
  }, [playbackType]);

  useEffect(() => {
    if (state) logger.info(`HLS playback state: ${state}`);
  }, [state]);

  useEffect(() => {
    if (error) logger.warn(`HLS playback failed: ${error.code}`, error);
  }, [error]);

  return (
    <View style={[styles.status, { top: top + 8 }]} pointerEvents="box-none">
      <Pressable style={styles.closeButton} onPress={() => router.back()}>
        <Text style={styles.statusText}>{'Close'}</Text>
      </Pressable>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: 'black',
  },
  status: {
    position: 'absolute',
    left: 8,
    right: 8,
    flexDirection: 'row',
    alignItems: 'center',
    gap: 8,
  },
  closeButton: {
    paddingHorizontal: 10,
    paddingVertical: 6,
    borderRadius: 6,
    backgroundColor: 'rgba(0, 0, 0, 0.6)',
  },
  statusText: {
    flexShrink: 1,
    color: 'white',
    fontSize: 12,
    paddingHorizontal: 8,
    paddingVertical: 6,
    overflow: 'hidden',
  },
});
