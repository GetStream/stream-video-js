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
