import React, { useMemo } from 'react';
import { Alert, Pressable, StyleSheet, Switch, Text, View } from 'react-native';
import {
  OwnCapability,
  SfuModels,
  useCall,
  useCallStateHooks,
  useTheme,
} from '@stream-io/video-react-native-sdk';
import { useAppI18n } from '../hooks/useAppI18n';

const { MUSIC_HIGH_QUALITY, VOICE_STANDARD_UNSPECIFIED } =
  SfuModels.AudioBitrateProfile;

/**
 * Lobby switch for HiFi audio: on sends the microphone as music (high bitrate,
 * stereo, no echo or noise filters), off sends it as voice.
 *
 * Shown only when the call type allows HiFi audio and the user may send audio.
 */
export const LobbyHiFiAudio = () => {
  const call = useCall();
  const { t } = useAppI18n();
  const styles = useStyles();
  const { useCallSettings, useHasPermissions, useMicrophoneState } =
    useCallStateHooks();
  const settings = useCallSettings();
  const canPublishAudio = useHasPermissions(OwnCapability.SEND_AUDIO);
  const { audioBitrateProfile } = useMicrophoneState();

  if (!call || !settings?.audio.hifi_audio_enabled || !canPublishAudio) {
    return null;
  }

  // true when the microphone is set to music (HiFi)
  const hifiOn = audioBitrateProfile === MUSIC_HIGH_QUALITY;

  const onToggle = (on: boolean) => {
    call.microphone
      .setAudioBitrateProfile(
        on ? MUSIC_HIGH_QUALITY : VOICE_STANDARD_UNSPECIFIED,
      )
      .catch((error: Error) =>
        Alert.alert(
          t(
            'meeting.microphoneProfileError.title',
            'Microphone profile change failed',
          ),
          error.message,
        ),
      );
  };

  return (
    <Pressable
      style={[styles.container, hifiOn && styles.containerOn]}
      onPress={() => onToggle(!hifiOn)}
      accessibilityRole="switch"
      accessibilityState={{ checked: hifiOn }}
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
                'Microphone set to music: high quality, stereo, no noise filters',
              )
            : t('lobby.hifiAudio.off.description', 'Microphone set to voice')}
        </Text>
      </View>
      <Switch
        value={hifiOn}
        onValueChange={onToggle}
        accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants"
      />
    </Pressable>
  );
};

const useStyles = () => {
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
