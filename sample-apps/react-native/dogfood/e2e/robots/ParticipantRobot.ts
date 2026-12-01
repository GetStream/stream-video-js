import { execFile } from 'child_process';
import { join } from 'path';
import { promisify } from 'util';

import { Robot } from './Robot';
import { assertAndroidCallNotificationRemoved } from '../support/AndroidLockScreen';

export class ParticipantRobot extends Robot {
  private lastRungCallId?: string;
  private lastRungCallerId?: string;

  /**
   * Rings the user, then disappears without hanging up, as if the caller's app was killed. Only
   * the user's own ring timeout can end that call.
   *
   * @param byPush waits until the user's app has registered for push before ringing, for a ring
   * that must arrive by push.
   */
  ringUserAndDisappear = (userId: string, { byPush = false } = {}): this => {
    return this.perform(async () => {
      const script = join(__dirname, '../support/ringAndDisappear.mjs');
      const args = byPush ? [userId, '--wait-for-push-device'] : [userId];
      try {
        const { stdout } = await promisify(execFile)(
          process.execPath,
          [script, ...args, '--print-metadata'],
          {
            timeout: 90_000,
          },
        );
        const { callId, callerId } = JSON.parse(stdout.trim()) as {
          callId: string;
          callerId: string;
        };
        if (!callId || !callerId)
          throw new Error('The caller did not return call metadata');
        this.lastRungCallId = callId;
        this.lastRungCallerId = callerId;
      } catch (error) {
        const { stderr } = error as { stderr?: string };
        throw new Error(
          `Could not ring ${userId}: ${stderr?.trim() || String(error)}`,
        );
      }
    });
  };

  assertLastRingingCallRejected = (userId: string): this => {
    return this.perform(async () => {
      if (!this.lastRungCallId)
        throw new Error('Ring a call before asserting its rejection');
      const script = join(__dirname, '../support/ringAndDisappear.mjs');
      await promisify(execFile)(
        process.execPath,
        [script, userId, `--assert-rejected=${this.lastRungCallId}`],
        { timeout: 45_000 },
      );
    });
  };

  /** An existing backend user that the app can ring back through its outgoing-call UI. */
  getLastRingingCallerId = (): string => {
    if (!this.lastRungCallerId)
      throw new Error('Ring a call before reading its caller');
    return this.lastRungCallerId;
  };

  assertLastRingingCallAccepted = (userId: string): this => {
    return this.perform(async () => {
      if (!this.lastRungCallId)
        throw new Error('Ring a call before asserting its acceptance');
      const script = join(__dirname, '../support/ringAndDisappear.mjs');
      await promisify(execFile)(
        process.execPath,
        [script, userId, `--assert-accepted=${this.lastRungCallId}`],
        { timeout: 45_000 },
      );
    });
  };

  assertLastRingingCallNotificationRemoved = (): this => {
    return this.perform(async () => {
      if (!this.lastRungCallId)
        throw new Error('Ring a call before checking its notification');
      await assertAndroidCallNotificationRemoved(this.lastRungCallId);
    });
  };
}
