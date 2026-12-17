import React, { useState } from 'react';
import { Alert, Platform, StyleSheet, View } from 'react-native';
import {
  CallControlsButton,
  LivestreamMediaControls,
  type LivestreamMediaControlsProps,
  OwnCapability,
  SfuModels,
  useCallSettings,
  useHasPermissions,
  useMicrophoneState,
  useTheme,
} from '@stream-io/video-react-native-sdk';
import { IconWrapper } from '@stream-io/video-react-native-sdk/src/icons';
import MusicNote from '../../assets/MusicNote';
import { useAppI18n } from '../../hooks/useAppI18n';

const { MUSIC_HIGH_QUALITY, VOICE_STANDARD_UNSPECIFIED } =
  SfuModels.AudioBitrateProfile;

/**
 * Lets the livestream host switch the microphone between voice and HiFi
 * (music) during the stream.
 *
 * Android only: the host joins as soon as the screen opens, and only Android
 * can change the microphone profile after joining. Shown only when the call
 * type allows HiFi audio and the host may send audio.
 */
export const HostHiFiAudioButton = () => {
  const {
    theme: { components, semantics },
  } = useTheme();
  const { t } = useAppI18n();
  const settings = useCallSettings();
  const canPublishAudio = useHasPermissions(OwnCapability.SEND_AUDIO);
  const { microphone, audioBitrateProfile } = useMicrophoneState();
  const [switching, setSwitching] = useState(false);

  if (
    Platform.OS !== 'android' ||
    !settings?.audio.hifi_audio_enabled ||
    !canPublishAudio
  ) {
    return null;
  }

  // true when the microphone is sent as music (HiFi)
  const hifiOn = audioBitrateProfile === MUSIC_HIGH_QUALITY;

  const onPress = async () => {
    setSwitching(true);
    try {
      await microphone.setAudioBitrateProfile(
        hifiOn ? VOICE_STANDARD_UNSPECIFIED : MUSIC_HIGH_QUALITY,
      );
    } catch (error) {
      Alert.alert(
        t(
          'meeting.microphoneProfileError.title',
          'Microphone profile change failed',
        ),
        (error as Error).message,
      );
    } finally {
      setSwitching(false);
    }
  };

  return (
    <CallControlsButton
      onPress={onPress}
      disabled={switching}
      color={hifiOn ? semantics.accentPrimary : undefined}
      testID="host-hifi-audio-toggle"
    >
      <IconWrapper>
        <MusicNote
          color={hifiOn ? semantics.textOnAccent : semantics.textPrimary}
          size={components.iconSizeMd}
        />
      </IconWrapper>
    </CallControlsButton>
  );
};

/** The SDK's host media controls with the HiFi button added after them. */
export const HostLivestreamMediaControlsWithHiFi = (
  props: LivestreamMediaControlsProps,
) => (
  <View style={styles.container}>
    <LivestreamMediaControls {...props} />
    <HostHiFiAudioButton />
  </View>
);

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    alignItems: 'center',
  },
});
