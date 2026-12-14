import { execFile } from 'child_process';
import { promisify } from 'util';

/** Runs ADB against the device selected by Detox, with a bounded command timeout. */
export const adb = async (...args: string[]) => {
  const sdkRoot = process.env.ANDROID_HOME ?? process.env.ANDROID_SDK_ROOT;
  const executable = sdkRoot ? `${sdkRoot}/platform-tools/adb` : 'adb';
  const { stdout } = await promisify(execFile)(
    executable,
    ['-s', device.id, ...args],
    {
      timeout: 10_000,
      // OEM notification dumps can exceed Node's default 1 MiB output limit.
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  return stdout;
};

const HEADS_UP_SETTING = 'heads_up_notifications_enabled';

/**
 * Turns Android's heads-up notifications off and returns a function that restores the setting.
 *
 * A heads-up slides in over the top of the screen, where the call screen has its hang-up button,
 * and a tap on anything under it lands on the notification instead. The calls in these tests post
 * several (incoming, ongoing, missed) at moments the tests can neither see nor predict. With the
 * setting off they still reach the status bar and the notification shade.
 */
export const disableHeadsUpNotifications = async () => {
  const previous = (
    await adb('shell', 'settings', 'get', 'global', HEADS_UP_SETTING)
  ).trim();
  await adb('shell', 'settings', 'put', 'global', HEADS_UP_SETTING, '0');
  return async () => {
    if (previous === 'null') {
      await adb('shell', 'settings', 'delete', 'global', HEADS_UP_SETTING);
    } else {
      await adb(
        'shell',
        'settings',
        'put',
        'global',
        HEADS_UP_SETTING,
        previous,
      );
    }
  };
};
