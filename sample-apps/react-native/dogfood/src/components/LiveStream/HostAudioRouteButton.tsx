import React, { useState } from 'react';
import {
  CallControlsButton,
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
  const [isPickerVisible, setIsPickerVisible] = useState(false);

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
