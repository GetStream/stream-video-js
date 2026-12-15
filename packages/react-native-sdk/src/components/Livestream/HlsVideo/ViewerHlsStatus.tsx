import React from 'react';
import { ActivityIndicator, StyleSheet, Text, View } from 'react-native';
import { useCallStateHooks, useI18n } from '@stream-io/video-react-bindings';
import { useTheme } from '../../../contexts';

/**
 * Shows the HLS player's progress over the stream: a spinner while it loads
 * or buffers, and a message when playback failed.
 */
export const ViewerHlsStatus = () => {
  const { useHlsPlaybackState } = useCallStateHooks();
  const { state, error } = useHlsPlaybackState();
  const {
    theme: { colors, variants },
  } = useTheme();
  const { t } = useI18n();

  if (error) {
    return (
      <View style={styles.container} pointerEvents="none">
        <Text
          style={[
            styles.text,
            {
              color: colors.textPrimary,
              fontSize: variants.fontSizes.md,
              margin: variants.spacingSizes.md,
            },
          ]}
        >
          {t('The livestream could not be played')}
        </Text>
      </View>
    );
  }

  if (state === 'loading' || state === 'buffering' || state === 'seeking') {
    return (
      <View style={styles.container} pointerEvents="none">
        <ActivityIndicator size="large" color={colors.textPrimary} />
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
