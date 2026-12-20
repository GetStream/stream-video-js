import React from 'react';
import { StyleSheet, View } from 'react-native';
import {
  CallControlsButton,
  LivestreamMediaControls,
  type LivestreamMediaControlsProps,
  OwnCapability,
  useCall,
  useCallSettings,
  useHasPermissions,
  useTheme,
} from '@stream-io/video-react-native-sdk';
import { IconWrapper } from '@stream-io/video-react-native-sdk/src/icons';
import MusicNote from '../../assets/MusicNote';
import {
  canSwitchHiFiDuringCall,
  useHiFiAudioToggle,
} from '../../hooks/useHiFiAudioToggle';

/**
 * Lets the livestream host switch the microphone between voice and HiFi
 * (music) during the stream.
 *
 * The host joins as soon as the screen opens, so this is shown only when the
 * profile can change after joining (see canSwitchHiFiDuringCall), the call
 * type allows HiFi audio and the host may send audio.
 */
export const HostHiFiAudioButton = () => {
  const {
    theme: { components, semantics },
  } = useTheme();
  const call = useCall();
  const settings = useCallSettings();
  const canPublishAudio = useHasPermissions(OwnCapability.SEND_AUDIO);
  const { hifiOn, isTogglePending, toggle } = useHiFiAudioToggle();

  if (
    !call ||
    !canSwitchHiFiDuringCall(call.cid) ||
    !settings?.audio.hifi_audio_enabled ||
    !canPublishAudio
  ) {
    return null;
  }

  return (
    <CallControlsButton
      onPress={toggle}
      disabled={isTogglePending}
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
