import { useEffect, useState } from 'react';

type Listener = (message: string) => void;

const listeners = new Set<Listener>();
let lastResult = '';

/**
 * Logs `STREAM_QA <feature> ok|fail <detail>` (JS console.log: `[javascript]` lines in the device /
 * simulator log) and shows it as the last result on screen.
 */
export const qaLog = (feature: string, ok: boolean, detail = '') => {
  const message = `STREAM_QA ${feature} ${ok ? 'ok' : 'fail'} ${detail}`.trim();
  console.log(message);
  lastResult = message;
  listeners.forEach((listener) => listener(message));
};

/** Runs `fn` and logs `ok <result>` or `fail <error>` for `feature`. */
export const qaRun = async (
  feature: string,
  fn: () => unknown,
): Promise<void> => {
  try {
    const result = await fn();
    qaLog(feature, true, result === undefined ? '' : stringify(result));
  } catch (e) {
    qaLog(feature, false, e instanceof Error ? e.message : String(e));
  }
};

export const stringify = (value: unknown): string => {
  if (typeof value === 'string') return value;
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
};

export const useLastQaResult = () => {
  const [value, setValue] = useState(lastResult);
  useEffect(() => {
    listeners.add(setValue);
    return () => {
      listeners.delete(setValue);
    };
  }, []);
  return value;
};
