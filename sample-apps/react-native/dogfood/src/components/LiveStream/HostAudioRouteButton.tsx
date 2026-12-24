import React, { useState } from 'react';
import {
  CallControlsButton,
  CallingState,
  useCallCallingState,
  useTheme,
} from '@stream-io/video-react-native-sdk';
import { IconWrapper } from '@stream-io/video-react-native-sdk/src/icons';
import { VolumeOn } from '@stream-io/video-react-native-sdk/src/icons/LivestreamControls';
import { AudioRoutePickerDrawer } from '../CallControls/MoreActionsButton/AudioRoutePickerDrawer';

/** Lets the livestream host pick the speaker, the earpiece or a headset. */
export const HostAudioRouteButton = () => {
  const {
    theme: { components, semantics },
  } = useTheme();
  // The join picks the audio device itself, so a device picked before the join
  // would be lost.
  const isJoined = useCallCallingState() === CallingState.JOINED;
  const [isPickerVisible, setIsPickerVisible] = useState(false);

  if (!isJoined) return null;

  return (
    <CallControlsButton
      onPress={() => setIsPickerVisible(true)}
      testID="host-audio-route-button"
    >
      <AudioRoutePickerDrawer
        isVisible={isPickerVisible}
        bottomControlsHeight={0}
        onClose={() => setIsPickerVisible(false)}
      />
      <IconWrapper>
        <VolumeOn color={semantics.textPrimary} size={components.iconSizeMd} />
      </IconWrapper>
    </CallControlsButton>
  );
};
