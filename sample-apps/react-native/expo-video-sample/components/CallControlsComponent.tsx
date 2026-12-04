import {
  CallControlsButton,
  HangUpCallButton,
  ReactionsButton,
  ScreenShareToggleButton,
  ToggleAudioPublishingButton,
  ToggleCameraFaceButton,
  ToggleVideoPublishingButton,
  useNoiseCancellation,
} from '@stream-io/video-react-native-sdk';
import { StyleSheet, View } from 'react-native';
import Hearing from '../assets/Hearing';
import AutoAwesome from '../assets/AutoAwesome';
import { useCustomVideoFilters } from './hooks/useCustomVideoFilters';

const NoiseCancellationButton = () => {
  const {
    isEnabled,
    setEnabled,
    isSupported,
    deviceSupportsAdvancedAudioProcessing,
  } = useNoiseCancellation();

  if (!isSupported || !deviceSupportsAdvancedAudioProcessing) {
    return null;
  }

  return (
    <CallControlsButton onPress={() => setEnabled(!isEnabled)}>
      <View style={styles.iconWrapper}>
        <Hearing color="#fff" enabled={isEnabled} />
      </View>
    </CallControlsButton>
  );
};

const BackgroundFiltersButton = () => {
  const { applyGrayScaleFilter, disableCustomFilter, currentCustomFilter } =
    useCustomVideoFilters();

  return (
    <CallControlsButton
      onPress={() =>
        currentCustomFilter === 'GrayScale'
          ? disableCustomFilter()
          : applyGrayScaleFilter()
      }
    >
      <View style={styles.iconWrapper}>
        <AutoAwesome color="#fff" />
      </View>
    </CallControlsButton>
  );
};

export const CallControlsComponent = () => {
  return (
    <View style={styles.callControlsWrapper}>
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
    flexDirection: 'row',
    paddingVertical: 12,
    justifyContent: 'space-evenly',
    zIndex: 1,
    backgroundColor: '#272A30',
  },
  iconWrapper: {
    justifyContent: 'center',
    alignItems: 'center',
    flex: 1,
  },
});
