import React, { useEffect, useState } from 'react';
import { Platform, StyleSheet, Text, View } from 'react-native';
import {
  callManager,
  useAudioDeviceStatus,
  useTheme,
} from '@stream-io/video-react-native-sdk';
import { useAppI18n } from '../../../hooks/useAppI18n';
import { useHiFiAudioToggle } from '../../../hooks/useHiFiAudioToggle';
import { useStereoPlaysOnBluetooth } from '../../../hooks/useStereoPlaysOnBluetooth';

// The phone can change the mode at any time and sends no event for it.
const REFRESH_INTERVAL_MS = 1000;

// The SDK has no API for the audio mode, so it is read from the debug log, for example
// "Audio State: audio mode: MODE_IN_COMMUNICATION, has mic: true, ...".
const getAudioMode = () =>
  callManager.getAudioStateLog().match(/audio mode: (\w+)/)?.[1];

/**
 * Shows the phone's audio mode in the in-call menu. It only shows the mode, it can't change it.
 * Also says when the speaker and earpiece choice has no effect, and when HiFi can't send full
 * quality because the call uses a Bluetooth headset's microphone.
 * Android only.
 */
export const AudioModeStatus = () => {
  const {
    theme: { primitives, semantics },
  } = useTheme();
  const { t } = useAppI18n();
  const [mode, setMode] = useState<string>();
  const stereoPlaysOnBluetooth = useStereoPlaysOnBluetooth();
  const { hifiOn } = useHiFiAudioToggle();
  const bluetoothSelected =
    useAudioDeviceStatus()?.currentEndpointType === 'Bluetooth Device';

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const refresh = () => setMode(getAudioMode());
    refresh();
    const interval = setInterval(refresh, REFRESH_INTERVAL_MS);
    return () => clearInterval(interval);
  }, []);

  if (!mode) return null;

  let label = mode;
  let helperText: string | undefined;
  if (mode === 'MODE_IN_COMMUNICATION') {
    label = t('meeting.audioMode.call.label', 'Phone call mode');
    helperText = t(
      'meeting.audioMode.call.helperText',
      'Stereo may not play in this mode. Some phones play mono once the mic is on.',
    );
  } else if (mode === 'MODE_NORMAL') {
    label = t('meeting.audioMode.media.label', 'Music mode');
    helperText = t(
      'meeting.audioMode.media.helperText',
      'Stereo can play in this mode.',
    );
  }

  return (
    <View
      style={[
        styles.container,
        {
          backgroundColor: semantics.backgroundCoreSurfaceDefault,
          borderRadius: primitives.radiusMd,
          padding: primitives.spacingSm,
          marginBottom: primitives.spacingXs,
        },
      ]}
    >
      <Text
        style={{
          fontSize: primitives.typographyFontSizeMd,
          color: semantics.textPrimary,
        }}
      >
        {t('meeting.audioMode.title', 'Audio mode')}: {label}
      </Text>
      {helperText && (
        <Text
          style={{
            fontSize: primitives.typographyFontSizeSm,
            color: semantics.textSecondary,
          }}
        >
          {helperText}
        </Text>
      )}
      {stereoPlaysOnBluetooth && (
        <Text
          style={{
            fontSize: primitives.typographyFontSizeSm,
            color: semantics.textPrimary,
          }}
        >
          {t(
            'meeting.audioMode.stereoOnBluetooth.helperText',
            'Stereo is on and Bluetooth is connected: the call always plays on Bluetooth, even if you choose speaker or earpiece.',
          )}
        </Text>
      )}
      {hifiOn && bluetoothSelected && (
        <Text
          style={{
            fontSize: primitives.typographyFontSizeSm,
            color: semantics.textPrimary,
          }}
        >
          {t(
            'meeting.audioMode.hifiOnBluetooth.helperText',
            "HiFi is on, but a Bluetooth headset's microphone sends voice quality only. For music, choose Speaker to use the phone's microphone.",
          )}
        </Text>
      )}
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    gap: 4,
  },
});
