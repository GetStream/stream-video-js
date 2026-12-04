import { beforeEach } from '@jest/globals';
import { ParticipantRobot } from '../robots/ParticipantRobot';
import { UserRobot } from '../robots/UserRobot';

export const generateCallId = () =>
  `e2e-${Math.random().toString(36).slice(2, 10)}`;

export const setUpStreamTestCase = () => {
  const testCase = {
    userRobot: new UserRobot(),
    participantRobot: new ParticipantRobot(),
  };
  beforeEach(async () => {
    testCase.participantRobot = new ParticipantRobot();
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
