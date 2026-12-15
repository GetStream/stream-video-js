export const defaultTimeout = 15000;

export const seconds = (value: number) => value * 1000;

type Selector = Detox.NativeMatcher;

type WaitOptions = {
  /** Picks one match when the selector matches several elements. */
  index?: number;
  timeout?: number;
};

const findElement = (selector: Selector, index?: number) =>
  index === undefined ? element(selector) : element(selector).atIndex(index);

export const waitToAppear = async (
  selector: Selector,
  { index, timeout = defaultTimeout }: WaitOptions = {},
) => {
  const target = findElement(selector, index);
  await waitFor(target).toBeVisible().withTimeout(timeout);
  return target;
};

/**
 * Retries `action` while Detox reports the element as not hittable (e.g. covered by the keyboard
 * while it animates in). The suite runs without Detox's idle synchronization, which would absorb that.
 */
const retryWhileNotHittable = async (
  action: () => Promise<void>,
  timeout = defaultTimeout,
) => {
  const deadline = Date.now() + timeout;
  for (;;) {
    try {
      return await action();
    } catch (error) {
      if (Date.now() > deadline || !/not hittable/i.test(String(error))) {
        throw error;
      }
      await new Promise((resolve) => setTimeout(resolve, 300));
    }
  }
};

export const waitToAppearAndClick = async (
  selector: Selector,
  options?: WaitOptions,
) => {
  const target = await waitToAppear(selector, options);
  await retryWhileNotHittable(() => target.tap(), options?.timeout);
  return target;
};

export const sleep = (ms: number) =>
  new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Taps an element of a screen that has only just come up. The suite runs without Detox's idle
 * synchronization, so a tap that lands while the screen is still coming in is reported done but
 * never fires. Lets the screen settle first.
 */
export const waitToSettleAndClick = async (
  selector: Selector,
  { settle = seconds(1), ...options }: WaitOptions & { settle?: number } = {},
) => {
  await waitToAppear(selector, options);
  await sleep(settle);
  return waitToAppearAndClick(selector, options);
};

/** Polls until `predicate` holds, then returns `true`; returns `false` once `timeout` elapses. */
export const waitUntil = async (
  predicate: () => Promise<boolean>,
  timeout = defaultTimeout,
  interval = 500,
) => {
  const deadline = Date.now() + timeout;
  while (Date.now() < deadline) {
    if (await predicate()) {
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, interval));
  }
  return predicate();
};

export const exists = async (selector: Detox.NativeMatcher) => {
  try {
    await expect(element(selector)).toExist();
    return true;
  } catch {
    return false;
  }
};
