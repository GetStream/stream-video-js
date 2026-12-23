import { useState } from 'react';
import { callManager } from '@stream-io/video-react-native-sdk';

/**
 * Turns stereo playback on or off, in the lobby or during the call.
 *
 * - `stereoOn`: whether stereo playback was asked for. It starts from the choice the SDK keeps
 *   for the call, so it stays right when the menu is closed and mounted again.
 * - `toggle`: switches to the other choice.
 */
export const useStereoPlaybackToggle = () => {
  const [stereoOn, setStereoOn] = useState(
    () => callManager.getStoredConfig()?.enableStereoAudioOutput === true,
  );

  const toggle = () => {
    const next = !stereoOn;
    const audioRole =
      callManager.getStoredConfig()?.audioRole ?? 'communicator';
    if (!callManager.getStoredConfig()) {
      // setStereoAudioOutput() is ignored without a config
      callManager.start({ audioRole, enableStereoAudioOutput: next });
    }
    callManager.setStereoAudioOutput(next);
    setStereoOn(next);
  };

  return { stereoOn, toggle };
};
