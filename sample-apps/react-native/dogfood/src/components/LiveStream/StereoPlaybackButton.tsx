import React from 'react';
import { Platform } from 'react-native';
import {
  type AudioRole,
  CallControlsButton,
  CallingState,
  useCall,
  useCallCallingState,
  useTheme,
} from '@stream-io/video-react-native-sdk';
import { IconWrapper } from '@stream-io/video-react-native-sdk/src/icons';
import Headphones from '../../assets/Headphones';
import { canSwitchHiFiDuringCall } from '../../hooks/useHiFiAudioToggle';
import { useStereoPlaybackToggle } from '../../hooks/useStereoPlaybackToggle';

type StereoPlaybackButtonProps = {
  /** `communicator` for the host, `listener` for a viewer. */
  audioRole: AudioRole;
  style?: React.ComponentProps<typeof CallControlsButton>['style'];
};

/**
 * Turns stereo playback on or off during a livestream.
 *
 * Hidden where the SDK ignores the choice: when Android Telecom handles the
 * call, and for a host on iOS.
 */
export const StereoPlaybackButton = ({
  audioRole,
  style,
}: StereoPlaybackButtonProps) => {
  const {
    theme: { components, semantics },
  } = useTheme();
  const call = useCall();
  // Telecom takes the call during the join, so the check is only right after it.
  const isJoined = useCallCallingState() === CallingState.JOINED;
  const { stereoOn, toggle } = useStereoPlaybackToggle();

  const isSupported =
    Platform.OS === 'ios'
      ? audioRole === 'listener'
      : isJoined && !!call && canSwitchHiFiDuringCall(call.cid);
  if (!isSupported) return null;

  return (
    <CallControlsButton
      onPress={toggle}
      color={stereoOn ? semantics.accentPrimary : undefined}
      style={style}
      testID="livestream-stereo-toggle"
    >
      <IconWrapper>
        <Headphones
          color={stereoOn ? semantics.textOnAccent : semantics.textPrimary}
          size={components.iconSizeMd}
        />
      </IconWrapper>
    </CallControlsButton>
  );
};
