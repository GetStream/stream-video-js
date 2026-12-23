import { useEffect, useState } from 'react';
import { Platform } from 'react-native';
import {
  callManager,
  useAudioDeviceStatus,
  useCall,
} from '@stream-io/video-react-native-sdk';
import { canSwitchHiFiDuringCall } from './useHiFiAudioToggle';

// The SDK sends no event when the stereo choice changes.
const REFRESH_INTERVAL_MS = 1000;

/**
 * True when the speaker and earpiece choice has no effect: with stereo playback on, Android plays
 * the call as music, and it sends music to a connected Bluetooth device.
 * Always false on iOS, and when Telecom handles the call, as stereo playback is ignored there.
 */
export const useStereoPlaysOnBluetooth = (): boolean => {
  const call = useCall();
  const [stereoOn, setStereoOn] = useState(false);
  const bluetoothConnected = useAudioDeviceStatus()?.devices.some(
    (device) => device.type === 'Bluetooth Device',
  );

  useEffect(() => {
    if (Platform.OS !== 'android') return;
    const refresh = () =>
      setStereoOn(
        callManager.getStoredConfig()?.enableStereoAudioOutput === true,
      );
    refresh();
    const interval = setInterval(refresh, REFRESH_INTERVAL_MS);
    return () => clearInterval(interval);
  }, []);

  return (
    stereoOn &&
    !!bluetoothConnected &&
    !!call &&
    canSwitchHiFiDuringCall(call.cid)
  );
};
