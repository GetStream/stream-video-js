import { Robot } from './Robot';
import { RingingPage } from '../pages/RingingPage';
import { adb } from '../support/AndroidDevice';
import {
  exists,
  seconds,
  waitToAppear,
  waitToAppearAndClick,
  waitToSettleAndClick,
  waitUntil,
} from '../support/Element';

const randomUserId = () => `e2e_${Math.random().toString(36).slice(2, 10)}`;

const signIn = async (userId: string) => {
  const inputField = await waitToAppear(by.id('login-user-name-input'));
  await inputField.replaceText(userId);
  await waitToAppearAndClick(by.id('login-button'));
  await waitToAppear(by.id('call-id-input'), { timeout: seconds(30) });
  await waitToAppear(by.id('connected-user-name'), { timeout: seconds(30) });
};

export class UserRobot extends Robot {
  login = (userId: string): this => {
    return this.perform(() => signIn(userId));
  };

  /**
   * The app keeps the signed-in user across launches, so only a fresh install shows the login
   * screen. Signs in as a random user there, like the native demo app does on every launch.
   */
  loginIfNeeded = (): this => {
    return this.perform(async () => {
      let loginScreen = false;
      const settled = await waitUntil(async () => {
        loginScreen = await exists(by.id('login-user-name-input'));
        return loginScreen || (await exists(by.id('log-out')));
      }, seconds(30));
      if (!settled) {
        throw new Error('The app showed neither the login nor the call screen');
      }
      if (loginScreen) {
        await signIn(randomUserId());
      }
    });
  };

  logout = (): this => {
    return this.perform(async () => {
      await waitToAppearAndClick(by.id('log-out'), {
        timeout: seconds(20),
      });
      await waitToAppearAndClick(by.text('OK'));
      await waitToAppear(by.id('login-user-name-input'));
    });
  };

  joinCallFromLobby = (): this => {
    return this.perform(() =>
      waitToAppearAndClick(by.id('stream-join-call-button')),
    ).waitForCallToStart();
  };

  private waitForLobbyToOpen = (): this => {
    return this.perform(() =>
      waitToAppear(by.id('stream-join-call-button'), { timeout: seconds(30) }),
    );
  };

  // The call screen has only just replaced the lobby or the ringing screen when this runs.
  endCall = (): this => {
    return this.perform(() => waitToSettleAndClick(by.id('hang-up-call')));
  };

  acceptIncomingCall = (): this =>
    this.perform(() =>
      waitToAppearAndClick(RingingPage.acceptCallButton),
    ).waitForCallToStart();

  declineIncomingCall = (): this =>
    this.perform(() => waitToAppearAndClick(RingingPage.rejectCallButton));

  /** Recreates React Native in the current process, exercising native module invalidate(). */
  reloadReactNative = (): this =>
    this.perform(async () => {
      const previousPid = (
        await adb('shell', 'pidof', 'io.getstream.rnvideosample')
      ).trim();
      if (!/^\d+$/.test(previousPid)) {
        throw new Error(
          'The app must be running before reloading React Native',
        );
      }
      await device.reloadReactNative();
      await device.disableSynchronization();
      const currentPid = (
        await adb('shell', 'pidof', 'io.getstream.rnvideosample')
      ).trim();
      if (currentPid !== previousPid) {
        throw new Error(
          'React Native reload must keep the Android app process alive',
        );
      }
    });

  /** Waits for the persisted user to reconnect and the ringing-call form to become available. */
  waitForRingingCallSetup = (): this =>
    this.perform(async () => {
      // Wait for the persisted user to finish reconnecting.
      await waitToAppear(by.id('connected-user-name'), {
        timeout: seconds(30),
      });
      const form = await waitToAppear(RingingPage.callForm, {
        timeout: seconds(30),
      });
      await form.scrollTo('bottom');
      await waitToAppear(RingingPage.recipientIdsInputField, {
        timeout: seconds(30),
      });
    });

  startOutgoingCall = (userId: string): this =>
    this.perform(async () => {
      const form = await waitToAppear(RingingPage.callForm);
      await form.scrollTo('bottom');
      const input = await waitToAppear(RingingPage.recipientIdsInputField);
      await input.replaceText(userId);
      await waitToAppearAndClick(RingingPage.startCallButton);
      await waitToAppear(RingingPage.outgoingCallTitle);
      await waitToAppear(by.id('stream-reject-call'));
    });

  cancelOutgoingCall = (): this =>
    this.perform(async () => {
      await waitToAppearAndClick(by.id('stream-reject-call'));
      await waitFor(element(RingingPage.outgoingCallTitle))
        .not.toBeVisible()
        .withTimeout(seconds(15));
    });

  /** Uses the app's normal meeting link to leave Call mode without logout or a process restart. */
  openMeetingFromLink = (callId: string): this =>
    this.perform(() =>
      device.openURL({
        url: `https://getstream.io/video/demos/join/${callId}`,
      }),
    ).waitForLobbyToOpen();

  // The first join of a launch also builds the call's media engine, which takes a while on a
  // software-rendered CI emulator.
  private waitForCallToStart = (): this => {
    return this.perform(() =>
      waitToAppear(by.id('hang-up-call'), { timeout: seconds(60) }),
    );
  };

  disableCamera = (): this =>
    this.perform(async () => {
      const enabled = by.id('stream-camera-toggle-enabled');
      const disabled = by.id('stream-camera-toggle-disabled');
      const settled = await waitUntil(async () => {
        if (await exists(disabled)) return true;
        if (await exists(enabled)) await waitToAppearAndClick(enabled);
        return false;
      }, seconds(20));
      if (!settled) throw new Error('The camera did not turn off');
    });

  assertIncomingCall = (visible: boolean, timeout = seconds(15)): this =>
    this.perform(async () => {
      const incoming = waitFor(element(RingingPage.incomingCallTitle));
      if (visible) await incoming.toBeVisible().withTimeout(timeout);
      else await incoming.not.toBeVisible().withTimeout(timeout);
    });

  assertThatCallIsEnded = (): this =>
    this.perform(() =>
      waitFor(element(by.id('hang-up-call')))
        .not.toBeVisible()
        .withTimeout(seconds(15)),
    );

  assertParticipantsCountOnCall = (otherParticipants: number): this =>
    this.perform(() =>
      waitFor(element(by.id('participants-count-badge')))
        .toHaveText(String(otherParticipants + 1))
        .withTimeout(seconds(15)),
    );
}
