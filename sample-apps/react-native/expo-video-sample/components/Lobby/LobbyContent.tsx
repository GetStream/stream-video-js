import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import {
  Avatar,
  CameraPreviewView,
  StatusLabel,
  useCallSettings,
  useCameraState,
  useConnectedUser,
  useMicrophoneState,
  useTheme,
} from '@stream-io/video-react-native-sdk';

export type LobbyContentProps = {
  landscape?: boolean;
};

/**
 * The local preview: the camera when it is meant to be on, the user's avatar
 * otherwise, with the name and mute state on top.
 *
 * `CameraPreviewView` drives the native camera directly, so the preview runs
 * before the call is joined, without any WebRTC track. For the same reason the
 * mute state comes from the *intended* device state (`optimisticIsMute`),
 * which the preview toggle buttons update.
 */
export const LobbyContent = ({ landscape = false }: LobbyContentProps) => {
  const connectedUser = useConnectedUser();
  const callSettings = useCallSettings();
  const { optimisticIsMute: cameraIsMuted } = useCameraState();
  const { optimisticIsMute: microphoneIsMuted } = useMicrophoneState();
  const styles = useStyles();

  if (!connectedUser || !callSettings?.video.enabled) return null;

  return (
    <View
      style={[
        styles.videoContainer,
        landscape
          ? styles.landscapeVideoContainer
          : styles.portraitVideoContainer,
      ]}
    >
      {!cameraIsMuted ? (
        <CameraPreviewView objectFit="cover" />
      ) : (
        <View style={styles.avatarContainer}>
          <Avatar user={connectedUser} size="2xl" />
        </View>
      )}
      <View style={styles.statusContainer}>
        <StatusLabel
          label={connectedUser.name ?? connectedUser.id}
          isAudioMuted={microphoneIsMuted}
          isVideoMuted={cameraIsMuted}
          showSpeechIndicator
        />
      </View>
    </View>
  );
};

const useStyles = () => {
  const {
    theme: { foundations, semantics, primitives },
  } = useTheme();
  return useMemo(
    () =>
      StyleSheet.create({
        videoContainer: {
          aspectRatio: 178 / 127,
          alignItems: 'center',
          overflow: 'hidden',
          borderRadius: primitives.radius2xl,
          backgroundColor: semantics.backgroundCoreSurfaceSubtle,
          borderColor: semantics.borderCoreDefault,
          borderWidth: foundations.stroke.w100,
        },
        portraitVideoContainer: {
          width: '100%',
        },
        landscapeVideoContainer: {
          height: '100%',
        },
        avatarContainer: {
          flex: 1,
          justifyContent: 'center',
          alignItems: 'center',
        },
        statusContainer: {
          position: 'absolute',
          bottom: 0,
          left: 0,
          right: 0,
          flexDirection: 'row',
          alignItems: 'center',
          justifyContent: 'space-between',
          padding: primitives.spacingXs,
          gap: primitives.spacingXxs,
        },
      }),
    [foundations, semantics, primitives],
  );
};
