import {
  CallControlProps,
  CallControlsButton,
  HangUpCallButton,
  ReactionsButton,
  ScreenShareToggleButton,
  ToggleAudioPublishingButton,
  ToggleCameraFaceButton,
  ToggleVideoPublishingButton,
  useNoiseCancellation,
} from '@stream-io/video-react-native-sdk';
import React from 'react';
import { StyleSheet, View, ViewStyle } from 'react-native';
import Hearing from '../assets/Hearing';
import AutoAwesome from '../assets/AutoAwesome';
import { useCustomVideoFilters } from './hooks/useCustomVideoFilters';
import { useTheme } from '@stream-io/video-react-native-sdk';

const NoiseCancellationButton = () => {
  const {
    isEnabled,
    setEnabled,
    isSupported,
    deviceSupportsAdvancedAudioProcessing,
  } = useNoiseCancellation();

  const {
    theme: { components, semantics },
  } = useTheme();

  if (!isSupported || !deviceSupportsAdvancedAudioProcessing) {
    return null;
  }

  return (
    <CallControlsButton onPress={() => setEnabled(!isEnabled)}>
      <View style={styles.iconWrapper}>
        <Hearing
          color={semantics.buttonSecondaryText}
          size={components.iconSizeMd}
          enabled={isEnabled}
        />
      </View>
    </CallControlsButton>
  );
};

const BackgroundFiltersButton = () => {
  const { applyGrayScaleFilter, disableCustomFilter, currentCustomFilter } =
    useCustomVideoFilters();

  const {
    theme: { components, semantics },
  } = useTheme();

  return (
    <CallControlsButton
      onPress={() =>
        currentCustomFilter === 'GrayScale'
          ? disableCustomFilter()
          : applyGrayScaleFilter()
      }
    >
      <View style={styles.iconWrapper}>
        <AutoAwesome
          color={semantics.buttonSecondaryText}
          size={components.iconSizeMd}
        />
      </View>
    </CallControlsButton>
  );
};

export const CallControlsComponent = ({ landscape }: CallControlProps) => {
  const landscapeStyles: ViewStyle = {
    flexDirection: landscape ? 'column-reverse' : 'row',
    paddingHorizontal: landscape ? 12 : 0,
    paddingVertical: landscape ? 0 : 12,
  };

  return (
    <View style={[styles.callControlsWrapper, landscapeStyles]}>
      <ReactionsButton />
      <ScreenShareToggleButton />
      <ToggleVideoPublishingButton />
      <ToggleAudioPublishingButton />
      <ToggleCameraFaceButton />
      <HangUpCallButton />
      <NoiseCancellationButton />
      <BackgroundFiltersButton />
    </View>
  );
};

const styles = StyleSheet.create({
  callControlsWrapper: {
    justifyContent: 'space-evenly',
    zIndex: 1,
    backgroundColor: 'transparent',
  },
  iconWrapper: {
    justifyContent: 'center',
    alignItems: 'center',
    flex: 1,
  },
});
