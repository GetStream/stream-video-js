import React from 'react';
import { Platform, Pressable, Switch, Text, View } from 'react-native';
import { useAppI18n } from '../hooks/useAppI18n';
import { useStereoPlaybackToggle } from '../hooks/useStereoPlaybackToggle';
import { useStyles } from './LobbyHiFiAudio';

/**
 * Lobby switch for stereo playback: whether this phone plays the call in stereo.
 * The SDK keeps the choice and applies it when the call is joined.
 *
 * Android only: iOS always plays a call you can speak in as mono.
 */
export const LobbyStereoPlayback = () => {
  const { t } = useAppI18n();
  const styles = useStyles();
  const { stereoOn, toggle } = useStereoPlaybackToggle();

  if (Platform.OS !== 'android') return null;

  return (
    <Pressable
      style={[styles.container, stereoOn && styles.containerOn]}
      onPress={toggle}
      accessibilityRole="switch"
      accessibilityState={{ checked: stereoOn }}
      testID="lobby-stereo-playback-toggle"
    >
      <View style={styles.text}>
        <Text style={styles.title}>
          {t('lobby.stereoPlayback.title', 'Stereo playback')}
        </Text>
        <Text style={styles.subtitle}>
          {stereoOn
            ? t(
                'lobby.stereoPlayback.on.description',
                'Plays the call like music',
              )
            : t(
                'lobby.stereoPlayback.off.description',
                'Plays the call like a phone call',
              )}
        </Text>
      </View>
      <Switch
        value={stereoOn}
        onValueChange={toggle}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      />
    </Pressable>
  );
};
