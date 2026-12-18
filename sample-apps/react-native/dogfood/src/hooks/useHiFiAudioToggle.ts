import { useState } from 'react';
import { Alert } from 'react-native';
import {
  SfuModels,
  useMicrophoneState,
} from '@stream-io/video-react-native-sdk';
import { useAppI18n } from './useAppI18n';

const { MUSIC_HIGH_QUALITY, VOICE_STANDARD_UNSPECIFIED } =
  SfuModels.AudioBitrateProfile;

/**
 * Switches the microphone between voice and HiFi (music), the way the mic
 * button handles mute: the UI shows the profile asked for while the switch
 * runs, and shows the SDK's profile again once it ends.
 *
 * - `hifiOn`: whether HiFi is shown as on (the asked-for profile while switching).
 * - `isTogglePending`: true while a switch runs; a second press is ignored.
 * - `toggle`: switches to the other profile, and shows an alert if it fails.
 */
export const useHiFiAudioToggle = () => {
  const { t } = useAppI18n();
  const { microphone, audioBitrateProfile } = useMicrophoneState();
  // The profile asked for while a switch runs; undefined when none runs.
  const [pendingProfile, setPendingProfile] =
    useState<SfuModels.AudioBitrateProfile>();

  const hifiOn = (pendingProfile ?? audioBitrateProfile) === MUSIC_HIGH_QUALITY;
  const isTogglePending = pendingProfile !== undefined;

  const toggle = async () => {
    if (isTogglePending) return;
    const next = hifiOn ? VOICE_STANDARD_UNSPECIFIED : MUSIC_HIGH_QUALITY;
    setPendingProfile(next);
    try {
      await microphone.setAudioBitrateProfile(next);
    } catch (error) {
      Alert.alert(
        t(
          'meeting.microphoneProfileError.title',
          'Microphone profile change failed',
        ),
        (error as Error).message,
      );
    } finally {
      // back to the SDK's profile: the new one, or the old one after a failure
      setPendingProfile(undefined);
    }
  };

  return { hifiOn, isTogglePending, toggle };
};
