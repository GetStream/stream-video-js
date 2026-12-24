import { CallingState } from '@stream-io/video-client';
import { useCall, useCallCallingState } from '@stream-io/video-react-bindings';
import { useEffect } from 'react';
import { Platform } from 'react-native';
import NativeStreamVideoReactNative from '../native/NativeStreamVideoReactNative';
import { getCallingxLibIfAvailable } from '../utils/push/libs/callingx';

/**
 * Ends the call when the user closes the Android PiP window (X).
 *
 * The native side sends the same broadcast as the Hang up button of the
 * ongoing call notification. `@stream-io/react-native-callingx` receives it,
 * so without that package the call keeps running after the window is closed.
 */
export const useEndCallOnPiPCloseEffect = () => {
  const callCid = useCall()?.cid;
  const hasLeft = useCallCallingState() === CallingState.LEFT;

  useEffect(() => {
    if (Platform.OS !== 'android' || !callCid || hasLeft) return;
    if (!getCallingxLibIfAvailable()?.isSetup) return;
    NativeStreamVideoReactNative.setCallToEndOnPipClose(callCid);
    return () => NativeStreamVideoReactNative.setCallToEndOnPipClose(null);
  }, [callCid, hasLeft]);
};
