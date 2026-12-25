import { useEffect } from 'react';
import { DeviceEventEmitter, Linking } from 'react-native';
import { useCall } from '@stream-io/video-react-native-sdk';

/**
 * Test-only hook for the e2e suite (`e2e/tests/CameraTrackEndedTests.e2e.ts`). It ends the camera
 * track during a call, the way it ends when Android takes the camera and gives it to another app
 * for good.
 *
 * In that case `@stream-io/react-native-webrtc` gives up getting the camera back, and its native
 * `TrackCapturerEventsEmitter.onCapturerEnded()` sends the `mediaStreamTrackEnded` event with the
 * track's id. The JS `MediaStreamTrack` then ends and fires `ended`, and the SDK turns the camera
 * off. Making Android do that on demand isn't possible in a test, so the app sends the same event,
 * with the same payload, when it receives {@link E2E_END_CAMERA_TRACK_URL}. Everything from the
 * `MediaStreamTrack` on runs as in production.
 *
 * The test sends the link with `adb shell am start` (`e2e/support/CameraTrack.ts`). Only users
 * whose id starts with {@link E2E_USER_PREFIX} react to it.
 */
export const E2E_END_CAMERA_TRACK_URL = 'stream-dogfood-e2e://end-camera-track';

const E2E_USER_PREFIX = 'e2e_';

/** The event and payload of the native `TrackCapturerEventsEmitter.onCapturerEnded()`. */
const sendCapturerEnded = (trackId: string) => {
  DeviceEventEmitter.emit('mediaStreamTrackEnded', { trackId });
};

export const useEndCameraTrackFromE2ELink = () => {
  const call = useCall();

  useEffect(() => {
    if (!call?.currentUserId?.startsWith(E2E_USER_PREFIX)) {
      return;
    }
    const { remove } = Linking.addEventListener('url', ({ url }) => {
      if (url !== E2E_END_CAMERA_TRACK_URL) {
        return;
      }
      const track = call.camera.state.mediaStream?.getVideoTracks()[0];
      if (!track) {
        console.log('[e2e] no camera track to end');
        return;
      }
      console.log(`[e2e] ending the camera track ${track.id}`);
      sendCapturerEnded(track.id);
    });
    return remove;
  }, [call]);
};
