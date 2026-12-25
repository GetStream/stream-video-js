import React, { useEffect, useRef, useState } from 'react';
import {
  CallControlsButton,
  OwnCapability,
  useCall,
  useCallSettings,
  useNoiseCancellation,
  useScreenshot,
  useTheme,
  useIsCallCaptioningInProgress,
  useHasPermissions,
  useParticipants,
  useDominantSpeaker,
} from '@stream-io/video-react-native-sdk';
import {
  Alert,
  Image,
  Modal,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from 'react-native';
import {
  ControlButtonIcon,
  IconWrapper,
  MoreVert,
} from '@stream-io/video-react-native-sdk/src/icons';
import { BottomControlsDrawer, DrawerOption } from './BottomControlsDrawer';
import Feedback from '../../../assets/Feedback';
import FeedbackModal from '../../FeedbackModal';
import Stats from '../../../assets/Stats';
import ClosedCaptions from '../../../assets/ClosedCaptions';
import Screenshot from '../../../assets/Screenshot';
import Hearing from '../../../assets/Hearing';
import MusicNote from '../../../assets/MusicNote';
import Headphones from '../../../assets/Headphones';
import { AudioOutput } from '../../../assets/AudioOutput';
import { AudioRoutePickerDrawer } from './AudioRoutePickerDrawer';
import { useAppI18n } from '../../../hooks/useAppI18n';
import {
  canSwitchHiFiDuringCall,
  useHiFiAudioToggle,
} from '../../../hooks/useHiFiAudioToggle';
import { useStereoPlaybackToggle } from '../../../hooks/useStereoPlaybackToggle';

/**
 * The props for the More Actions Button in the Call Controls.
 */
type MoreActionsButtonProps = {
  /**
   * Handler to be called when the more actions button is pressed.
   */
  onPressHandler?: () => void;
  /**
   * The height of the bottom controls container, undefined until measured.
   */
  controlsContainerHeight: number | undefined;
};

/**
 * A button that can be used to toggle the visibility
 * of a menu or bottom sheet with more actions.
 *
 */
export const MoreActionsButton = ({
  onPressHandler,
  controlsContainerHeight,
}: MoreActionsButtonProps) => {
  const {
    theme: { components, semantics },
  } = useTheme();
  const {
    isSupported,
    deviceSupportsAdvancedAudioProcessing,
    isEnabled: isNoiseCancellationEnabled,
    setEnabled: setNoiseCancellationEnabled,
  } = useNoiseCancellation();
  const [isDrawerVisible, setIsDrawerVisible] = useState(false);
  const [isAudioRoutePickerDrawerVisible, setIsAudioRoutePickerDrawerVisible] =
    useState(false);
  const [showCallStats, setShowCallStats] = useState(false);
  const [feedbackModalVisible, setFeedbackModalVisible] = useState(false);
  const [screenshotModalVisible, setScreenshotModalVisible] = useState(false);
  const [screenshotImage, setScreenshotImage] = useState<string | null>(null);
  const call = useCall();
  const { t } = useAppI18n();
  const settings = useCallSettings();
  const canPublishAudio = useHasPermissions(OwnCapability.SEND_AUDIO);
  const { hifiOn, toggle: toggleHiFiAudio } = useHiFiAudioToggle();
  const { stereoOn, toggle: toggleStereoPlayback } = useStereoPlaybackToggle();
  const timeoutRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const isCaptioningInProgress = useIsCallCaptioningInProgress();
  const canToggle = useHasPermissions(
    OwnCapability.START_CLOSED_CAPTIONS_CALL,
    OwnCapability.STOP_CLOSED_CAPTIONS_CALL,
  );
  const dominantSpeaker = useDominantSpeaker();
  const { takeScreenshot } = useScreenshot();
  const participants = useParticipants();

  useEffect(() => {
    return () => {
      if (timeoutRef.current) {
        clearTimeout(timeoutRef.current);
      }
    };
  }, []);

  const handleRating = async (rating: number) => {
    await call
      ?.submitFeedback({
        rating: Math.min(Math.max(1, rating), 5),
        reason: '<no-message-provided>',
      })
      .catch((err) => console.warn('Failed to submit call feedback', err));

    setFeedbackModalVisible(false);
  };

  const getCaptionsLabel = () =>
    isCaptioningInProgress
      ? 'Disable closed captions'
      : 'Enable closed captions';

  const toggleNoiseCancellation = async () => {
    setNoiseCancellationEnabled((prev) => {
      setNoiseCancellationEnabled(!prev);
      return !prev;
    });
  };

  const showAudioRoutePicker = async () => {
    setIsAudioRoutePickerDrawerVisible(true);
    setIsDrawerVisible(false);
  };

  const getScreenshotOfDominantSpeaker = async () => {
    let speaker = dominantSpeaker;
    if (!speaker) {
      speaker = participants[0];
    }
    // Use dominant speaker or fallback to first participant
    if (!speaker) {
      Alert.alert('Error', 'No active participant to screenshot');
      return;
    }

    // Take the snapshot
    const base64Image = await takeScreenshot(speaker, 'videoTrack');

    if (!base64Image) {
      Alert.alert('Error', 'Failed to capture screenshot');
      return;
    }

    // Store the screenshot and show the modal
    setScreenshotImage(base64Image);
    setScreenshotModalVisible(true);
    setIsDrawerVisible(false);

    return base64Image;
  };

  const options: DrawerOption[] = [
    {
      id: '1',
      label: 'Feedback',
      icon: (
        <IconWrapper>
          <Feedback
            color={semantics.accentNeutral}
            size={components.iconSizeMd}
          />
        </IconWrapper>
      ),
      onPress: () => {
        setIsDrawerVisible(false);
        // delay the modal to show after the drawer closes
        timeoutRef.current = setTimeout(() => {
          setFeedbackModalVisible(true);
        }, 500);
      },
    },
    {
      id: '2',
      label: 'Call stats',
      icon: (
        <IconWrapper>
          <Stats color={semantics.accentNeutral} size={components.iconSizeMd} />
        </IconWrapper>
      ),
      onPress: () => {
        setShowCallStats(true);
        setIsDrawerVisible(true);
      },
    },
    {
      id: '4',
      label: 'Take Screenshot',
      icon: (
        <IconWrapper>
          <Screenshot
            color={semantics.accentNeutral}
            size={components.iconSizeMd}
          />
        </IconWrapper>
      ),
      onPress: getScreenshotOfDominantSpeaker,
    },
    {
      id: '5',
      label: 'Show Audio Route Picker',
      icon: (
        <IconWrapper>
          <AudioOutput
            color={semantics.accentNeutral}
            size={components.iconSizeMd}
          />
        </IconWrapper>
      ),
      onPress: () => {
        showAudioRoutePicker();
      },
    },
    ...(isSupported && deviceSupportsAdvancedAudioProcessing
      ? [
          {
            id: '6',
            label: isNoiseCancellationEnabled
              ? 'Disable noise cancellation'
              : 'Enable noise cancellation',
            icon: (
              <IconWrapper>
                <Hearing
                  color={
                    isNoiseCancellationEnabled
                      ? semantics.accentPrimary
                      : semantics.accentNeutral
                  }
                  size={components.iconSizeMd}
                />
              </IconWrapper>
            ),
            onPress: toggleNoiseCancellation,
          },
        ]
      : []),
    ...(settings?.audio.hifi_audio_enabled &&
    canPublishAudio &&
    call &&
    canSwitchHiFiDuringCall(call.cid)
      ? [
          {
            id: 'hifi-audio',
            // on = microphone sent as music (high quality, no voice filters)
            label: hifiOn
              ? t('meeting.disableHiFiAudio.label', 'Disable HiFi audio')
              : t('meeting.enableHiFiAudio.label', 'Enable HiFi audio'),
            icon: (
              <IconWrapper>
                <MusicNote
                  color={
                    hifiOn ? semantics.accentPrimary : semantics.accentNeutral
                  }
                  size={components.iconSizeMd}
                />
              </IconWrapper>
            ),
            // a press while a switch runs is ignored by the hook
            onPress: toggleHiFiAudio,
          },
        ]
      : []),
    // Same limits as HiFi: Android only, and not when Telecom handles the call
    ...(call && canSwitchHiFiDuringCall(call.cid)
      ? [
          {
            id: 'stereo-playback',
            label: stereoOn
              ? t(
                  'meeting.disableStereoPlayback.label',
                  'Disable stereo playback',
                )
              : t(
                  'meeting.enableStereoPlayback.label',
                  'Enable stereo playback',
                ),
            icon: (
              <IconWrapper>
                <Headphones
                  color={
                    stereoOn ? semantics.accentPrimary : semantics.accentNeutral
                  }
                  size={components.iconSizeMd}
                />
              </IconWrapper>
            ),
            onPress: toggleStereoPlayback,
          },
        ]
      : []),
    ...(canToggle
      ? [
          {
            id: '7',
            label: getCaptionsLabel(),
            icon: (
              <IconWrapper>
                <ClosedCaptions
                  color={semantics.accentNeutral}
                  size={components.iconSizeMd}
                />
              </IconWrapper>
            ),
            onPress: () => {
              if (isCaptioningInProgress) {
                call?.stopClosedCaptions();
              } else {
                call?.startClosedCaptions();
              }
              setIsDrawerVisible(false);
            },
          },
        ]
      : []),
  ];

  return (
    <CallControlsButton
      onPress={() => {
        if (onPressHandler) {
          onPressHandler();
        }
        setIsDrawerVisible(!isDrawerVisible);
      }}
    >
      {controlsContainerHeight !== undefined && (
        <AudioRoutePickerDrawer
          isVisible={isAudioRoutePickerDrawerVisible}
          bottomControlsHeight={controlsContainerHeight}
          onClose={() => {
            setIsAudioRoutePickerDrawerVisible(false);
          }}
        />
      )}
      {controlsContainerHeight !== undefined && (
        <BottomControlsDrawer
          isVisible={isDrawerVisible}
          bottomControlsHeight={controlsContainerHeight}
          onClose={() => {
            setShowCallStats(false);
            setIsDrawerVisible(false);
          }}
          options={options}
          showCallStats={showCallStats}
        />
      )}
      <FeedbackModal
        visible={feedbackModalVisible}
        onClose={() => setFeedbackModalVisible(false)}
        onRating={handleRating}
      />

      {/* Screenshot Preview Modal */}
      <Modal
        animationType="fade"
        transparent={true}
        visible={screenshotModalVisible}
        onRequestClose={() => setScreenshotModalVisible(false)}
      >
        <View style={styles.modalOverlay}>
          <View style={styles.modalContent}>
            <TouchableOpacity
              style={styles.closeButton}
              onPress={() => setScreenshotModalVisible(false)}
            >
              <Text style={styles.closeButtonText}>✕</Text>
            </TouchableOpacity>

            {screenshotImage && (
              <Image
                source={{ uri: `data:image/png;base64,${screenshotImage}` }}
                style={styles.screenshotImage}
                resizeMode="contain"
              />
            )}
          </View>
        </View>
      </Modal>
      <ControlButtonIcon icon={MoreVert} />
    </CallControlsButton>
  );
};

const styles = StyleSheet.create({
  modalOverlay: {
    flex: 1,
    justifyContent: 'center',
    alignItems: 'center',
    backgroundColor: 'rgba(0, 0, 0, 0.7)',
  },
  modalContent: {
    width: '80%',
    height: '60%',
    backgroundColor: '#fff',
    borderRadius: 10,
    padding: 10,
    alignItems: 'center',
    justifyContent: 'center',
    position: 'relative',
  },
  closeButton: {
    position: 'absolute',
    top: 10,
    right: 10,
    width: 30,
    height: 30,
    borderRadius: 15,
    backgroundColor: '#444',
    justifyContent: 'center',
    alignItems: 'center',
    zIndex: 1,
  },
  closeButtonText: {
    color: '#fff',
    fontSize: 16,
    fontWeight: 'bold',
  },
  screenshotImage: {
    width: '100%',
    height: '100%',
    borderRadius: 5,
  },
});
