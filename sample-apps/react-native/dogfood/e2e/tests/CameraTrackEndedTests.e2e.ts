import { describe, expect as jestExpect, it } from '@jest/globals';

import { Options, UserControls } from '../robots';
import {
  deviceHasCamera,
  deviceLogTime,
  endCameraTrack,
  waitForWebRTCLog,
} from '../support/CameraTrack';
import { seconds } from '../support/Element';
import { step } from '../support/step';
import { setUpStreamTestCase } from '../support/StreamTestCase';

const { DISABLE, ENABLE } = UserControls;

// These tests need a camera, and CI's emulator has none (see the README). Run them on a device or
// emulator with a camera, with E2E_CAMERA=1.
const describeWithCamera =
  process.env.E2E_CAMERA === '1' ? describe : describe.skip;

describeWithCamera('CameraTrackEndedTests', () => {
  const testCase = setUpStreamTestCase();

  it('testCameraTurnsOffWhenItsTrackEndsAndComesBackWhenTurnedOnAgain', async () => {
    const { userRobot, participantRobot, callId } = testCase;
    let since = '';

    jestExpect(await deviceHasCamera()).toBe(true);

    // Camera off in the lobby: turning it on there and joining quickly can hang the join (RN-474).
    await step('GIVEN user joins a call with the camera off', () =>
      userRobot.joinCall(callId, { camera: DISABLE }),
    );
    await step(
      'AND participant joins the call with their camera on',
      async () => {
        await participantRobot.joinCall(callId, {
          options: [Options.WITH_CAMERA],
        });
        await userRobot.waitForParticipantsOnCall();
      },
    );
    await step('AND user turns the camera on', async () => {
      since = await deviceLogTime();
      await userRobot.camera(ENABLE);
    });
    await step("AND user's camera sends video", async () => {
      jestExpect(
        await waitForWebRTCLog(
          'CameraEventsHandler.onFirstFrameAvailable',
          since,
          seconds(20),
        ),
      ).toBe(true);
      await userRobot.assertUserCamera(true).assertUserVideo(true);
    });

    await step(
      'WHEN the camera track ends, as when Android gives the camera to another app for good',
      async () => {
        since = await deviceLogTime();
        await endCameraTrack();
      },
    );
    await step('THEN the camera is turned off for user', () =>
      userRobot.assertUserCamera(false).assertUserVideo(false),
    );
    await step('AND the app stops the camera', async () => {
      jestExpect(
        await waitForWebRTCLog('CameraCapturer: Stop capture done', since),
      ).toBe(true);
    });

    await step('WHEN user turns the camera on again', async () => {
      since = await deviceLogTime();
      await userRobot.camera(ENABLE);
    });
    await step('THEN the camera sends video again', async () => {
      jestExpect(
        await waitForWebRTCLog(
          'CameraEventsHandler.onFirstFrameAvailable',
          since,
          seconds(20),
        ),
      ).toBe(true);
      await userRobot.assertUserCamera(true).assertUserVideo(true);
    });
  });
});
