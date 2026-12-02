import React, { useMemo } from 'react';
import { StyleSheet, View } from 'react-native';
import {
  ToggleAudioPreviewButton,
  ToggleVideoPreviewButton,
  useTheme,
} from '@stream-io/video-react-native-sdk';

/**
 * Microphone and camera toggles for the lobby.
 *
 * The preview buttons only record the intended state (`optimisticStatus`)
 * before the call is joined; the SDK applies it when the call is joined.
 */
export const LobbyControls = () => {
  const styles = useStyles();
  return (
    <View style={styles.container}>
      <ToggleAudioPreviewButton />
      <ToggleVideoPreviewButton />
    </View>
  );
};

const useStyles = () => {
  const {
    theme: { foundations },
  } = useTheme();
  return useMemo(
    () =>
      StyleSheet.create({
        container: {
          flexDirection: 'row',
          justifyContent: 'center',
          paddingTop: foundations.spacing.space12,
        },
      }),
    [foundations],
  );
};
