import { adb } from './AndroidDevice';
import { defaultTimeout, waitUntil } from './Element';

const appPackage = 'io.getstream.rnvideosample';

/** Same value as `E2E_END_CAMERA_TRACK_URL` in the app's `src/utils/endCameraTrackForE2E.ts`. */
const endCameraTrackUrl = 'stream-dogfood-e2e://end-camera-track';

/**
 * Ends the user's camera track during a call, the way `@stream-io/react-native-webrtc` ends it when
 * Android gives the camera to another app for good: its native `onCapturerEnded()` sends
 * `mediaStreamTrackEnded` to JavaScript.
 *
 * Android can't be made to do that on demand, so the test sends a link to the running app, and the
 * app sends that same event (`useEndCameraTrackFromE2ELink`). The intent names the activity, so it
 * reaches the app without an intent filter for the link: the app gets it as a `Linking` `url`
 * event.
 */
export const endCameraTrack = async () => {
  await adb(
    'shell',
    'am',
    'start',
    '-n',
    `${appPackage}/.MainActivity`,
    '-a',
    'android.intent.action.VIEW',
    '-d',
    endCameraTrackUrl,
  );
};

/** Whether the device has a camera. CI's emulator has none. */
export const deviceHasCamera = async () => {
  const match = (await adb('shell', 'dumpsys', 'media.camera')).match(
    /Number of camera devices: (\d+)/,
  );
  return !!match && Number(match[1]) > 0;
};

/**
 * The log tags of the native WebRTC module (its class name, `WebRTCModule.TAG`) and of libwebrtc
 * (`org.webrtc.Logging`).
 */
const webRTCLogTags = [
  'com.oney.WebRTCModule.WebRTCModule:D',
  'org.webrtc.Logging:I',
].join(' ');

/** The device's current time, as logcat's `-T` takes it. */
export const deviceLogTime = async () =>
  (await adb('shell', "date '+%m-%d %H:%M:%S.000'")).trim();

/**
 * Waits until the native WebRTC module or libwebrtc logs a line containing `text` after `since`
 * (from {@link deviceLogTime}), and returns whether it did. They log what the camera does, for
 * example `CameraEventsHandler.onFirstFrameAvailable` when frames arrive, and
 * `CameraCapturer: Stop capture done` when the camera is stopped.
 */
export const waitForWebRTCLog = (
  text: string,
  since: string,
  timeout = defaultTimeout,
) =>
  waitUntil(async () => {
    const lines = await adb(
      'shell',
      `logcat -d -v time -T '${since}' -s ${webRTCLogTags}`,
    );
    return lines.includes(text);
  }, timeout);
