import { afterAll, beforeAll, beforeEach } from '@jest/globals';
import { disableHeadsUpNotifications } from './AndroidDevice';
import { dismissAnrDialog } from './AndroidSystemDialogs';
import { ParticipantRobot } from '../robots/ParticipantRobot';
import { UserRobot } from '../robots/UserRobot';

export const generateCallId = () =>
  `e2e-${Math.random().toString(36).slice(2, 10)}`;

export const setUpStreamTestCase = () => {
  const testCase = {
    userRobot: new UserRobot(),
    participantRobot: new ParticipantRobot(),
  };
  let restoreHeadsUpNotifications: (() => Promise<void>) | undefined;
  beforeAll(async () => {
    restoreHeadsUpNotifications = await disableHeadsUpNotifications();
  });
  afterAll(async () => {
    await restoreHeadsUpNotifications?.();
  });
  beforeEach(async () => {
    testCase.participantRobot = new ParticipantRobot();
    dismissAnrDialog();
    // A call's timers and WebRTC keep the app busy. The robots explicitly wait for each transition.
    await device.launchApp({
      newInstance: true,
      launchArgs: { detoxEnableSynchronization: 0 },
    });
    await device.disableSynchronization();
    await testCase.userRobot.loginIfNeeded();
  });
  return testCase;
};
