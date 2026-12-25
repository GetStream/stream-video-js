import React, { useMemo } from 'react';
import { Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import {
  OwnCapability,
  useCall,
  useCallStateHooks,
  useTheme,
} from '@stream-io/video-react-native-sdk';
import { useAppI18n } from '../hooks/useAppI18n';
import { useHiFiAudioToggle } from '../hooks/useHiFiAudioToggle';

/**
 * Lobby switch for HiFi audio: on sends the microphone as music (high bitrate,
 * no echo or noise filters), off sends it as voice.
 *
 * Shown only when the call type allows HiFi audio and the user may send audio.
 */
export const LobbyHiFiAudio = () => {
  const call = useCall();
  const { t } = useAppI18n();
  const styles = useStyles();
  const { useCallSettings, useHasPermissions } = useCallStateHooks();
  const settings = useCallSettings();
  const canPublishAudio = useHasPermissions(OwnCapability.SEND_AUDIO);
  const { hifiOn, isTogglePending, toggle } = useHiFiAudioToggle();

  if (!call || !settings?.audio.hifi_audio_enabled || !canPublishAudio) {
    return null;
  }

  return (
    <Pressable
      style={[styles.container, hifiOn && styles.containerOn]}
      onPress={toggle}
      disabled={isTogglePending}
      accessibilityRole="switch"
      accessibilityState={{ checked: hifiOn, busy: isTogglePending }}
      testID="lobby-hifi-audio-toggle"
    >
      <View style={styles.text}>
        <Text style={styles.title}>
          {t('lobby.hifiAudio.title', 'HiFi audio')}
        </Text>
        <Text style={styles.subtitle}>
          {hifiOn
            ? t(
                'lobby.hifiAudio.on.description',
                'Microphone set to music: high quality, no noise filters',
              )
            : t('lobby.hifiAudio.off.description', 'Microphone set to voice')}
        </Text>
      </View>
      <Switch
        value={hifiOn}
        onValueChange={toggle}
        disabled={isTogglePending}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      />
    </Pressable>
  );
};

/** Shared with the other lobby switches. */
export const useStyles = () => {
  const {
    theme: { semantics, primitives },
  } = useTheme();
  return useMemo(
    () =>
      StyleSheet.create({
        container: {
          alignItems: 'center',
          alignSelf: 'stretch',
          backgroundColor: semantics.backgroundCoreApp,
          borderColor: semantics.borderCoreDefault,
          borderRadius: 12,
          borderWidth: 1,
          flexDirection: 'row',
          gap: primitives.spacingMd,
          marginTop: primitives.spacingMd,
          padding: primitives.spacingMd,
        },
        containerOn: {
          borderColor: semantics.accentPrimary,
        },
        text: {
          flex: 1,
        },
        title: {
          color: semantics.textPrimary,
          fontSize: 15,
          fontWeight: '600',
        },
        subtitle: {
          color: semantics.textSecondary,
          fontSize: 13,
          marginTop: 2,
        },
      }),
    [semantics, primitives],
  );
};
