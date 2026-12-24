import { afterEach, describe, it } from '@jest/globals';

import { UserControls } from '../robots/UserRobot';
import { assertAndroidCallServiceRunning } from '../support/AndroidLockScreen';
import { generateCallId, setUpStreamTestCase } from '../support/StreamTestCase';
import { step } from '../support/step';

type CallStateAtReload = 'idle' | 'incoming' | 'outgoing' | 'active';

describe('ReactNativeInvalidationTests', () => {
  const testCase = setUpStreamTestCase();

  afterEach(async () => {
    // Process relaunch is only fixture cleanup, never the invalidation being tested.
    await device.launchApp({
      newInstance: true,
      launchArgs: { detoxEnableSynchronization: 0 },
    });
    await device.disableSynchronization();
    await testCase.userRobot.logout();
  });

  const checkRecoveryAfterReload = async (state: CallStateAtReload) => {
    const { userRobot, participantRobot } = testCase;
    const userId = `e2e_reload_${Math.random().toString(36).slice(2, 10)}`;
    await userRobot.logout().login(userId);

    await step(
      `GIVEN the SDK is ${state} before React Native reload`,
      async () => {
        await participantRobot.ringUserAndDisappear(userId);
        await userRobot.assertIncomingCall(true);

        if (state === 'active' || state === 'idle') {
          await userRobot.acceptIncomingCall();
          await participantRobot.assertLastRingingCallAccepted(userId);
          await assertAndroidCallServiceRunning(true);
          if (state === 'idle') {
            // End a real Telecom call first, so idle reload also retires an existing native client.
            await userRobot.endCall().assertThatCallIsEnded();
            await participantRobot.assertLastRingingCallNotificationRemoved();
            await assertAndroidCallServiceRunning(false);
            await userRobot.waitForRingingCallSetup();
          }
        } else if (state === 'outgoing') {
          await userRobot.declineIncomingCall().assertIncomingCall(false);
          await participantRobot.assertLastRingingCallRejected(userId);
          await userRobot.startOutgoingCall(
            participantRobot.getLastRingingCallerId(),
          );
          await assertAndroidCallServiceRunning(true);
        }
      },
    );

    await step(
      'WHEN React Native is reloaded within the same Android process',
      () => userRobot.reloadReactNative(),
    );
    await step(
      'THEN native calls end and the same user reconnects without logging in again',
      async () => {
        await assertAndroidCallServiceRunning(false);
        if (state !== 'outgoing') {
          await participantRobot.assertLastRingingCallNotificationRemoved();
        }
        await userRobot.waitForRingingCallSetup();
      },
    );

    await step(
      'AND the SDK can receive and accept a fresh incoming call',
      async () => {
        await participantRobot.ringUserAndDisappear(userId);
        await userRobot.assertIncomingCall(true).acceptIncomingCall();
        await participantRobot.assertLastRingingCallAccepted(userId);
        await assertAndroidCallServiceRunning(true);
        await userRobot.endCall().assertThatCallIsEnded();
        await participantRobot.assertLastRingingCallNotificationRemoved();
        await assertAndroidCallServiceRunning(false);
      },
    );

    await step('AND the SDK can make a fresh outgoing call', async () => {
      await userRobot.startOutgoingCall(
        participantRobot.getLastRingingCallerId(),
      );
      await assertAndroidCallServiceRunning(true);
      await userRobot.cancelOutgoingCall();
      await assertAndroidCallServiceRunning(false);
    });

    await step('AND the SDK can join and leave a meeting', async () => {
      await userRobot
        .openMeetingFromLink(generateCallId())
        .camera(UserControls.DISABLE)
        .joinCallFromLobby()
        .assertParticipantsCountOnCall(0)
        .endCall()
        .assertThatCallIsEnded();
    });
  };

  it('testSdkCanAcceptMakeAndJoinCallsAfterReloadWhileIdle', async () => {
    await checkRecoveryAfterReload('idle');
  });

  it('testSdkCanAcceptMakeAndJoinCallsAfterReloadWhileIncoming', async () => {
    await checkRecoveryAfterReload('incoming');
  });

  it('testSdkCanAcceptMakeAndJoinCallsAfterReloadWhileOutgoing', async () => {
    await checkRecoveryAfterReload('outgoing');
  });

  it('testSdkCanAcceptMakeAndJoinCallsAfterReloadWhileActive', async () => {
    await checkRecoveryAfterReload('active');
  });
});
