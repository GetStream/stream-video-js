import React from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useHlsPlaybackState } from '@stream-io/video-react-bindings';
import { useTheme } from '../../../contexts';
import { useI18n } from '../../../i18n';

/**
 * Shows the HLS player's progress over the stream: a spinner while it loads
 * or buffers, and a message when playback failed.
 */
export const ViewerHlsStatus = () => {
  const { state, error } = useHlsPlaybackState();
  const {
    theme: { semantics, primitives },
  } = useTheme();
  const { t } = useI18n();

  if (error) {
    return (
      <View style={styles.container} pointerEvents="none">
        <Text
          style={[
            styles.text,
            {
              color: semantics.textOnAccent,
              fontSize: primitives.typographyFontSizeMd,
              margin: primitives.spacingMd,
            },
          ]}
        >
          {t(
            'livestreamViewer.playbackFailed.text',
            'The livestream could not be played',
          )}
        </Text>
      </View>
    );
  }

  if (state === 'loading' || state === 'buffering' || state === 'seeking') {
    return (
      <View style={styles.container} pointerEvents="none">
        <ActivityIndicator size="large" color={semantics.textOnAccent} />
      </View>
    );
  }

  return null;
};

const styles = StyleSheet.create({
  container: {
    ...StyleSheet.absoluteFill,
    justifyContent: 'center',
    alignItems: 'center',
  },
  text: {
    textAlign: 'center',
  },
});
