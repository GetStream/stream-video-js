type Callback = () => Promise<void>;

type PushLogoutCallbacks = {
  current?: Callback[];
};

const pushLogoutCallbacks: PushLogoutCallbacks = {};
// Key -> index of its callback in pushLogoutCallbacks.current.
const queuedKeys = new Map<string, number>();
// Lets token registration detect a logout that happened after it started, so it does not
// register the device again. Counted in onPushLogout(), even when no callback was queued yet.
let pushLogoutCount = 0;

/**
 * Queues a callback for the next onPushLogout(). With a key, the latest callback for that key
 * replaces the earlier one, so it runs once and with the latest client.
 */
export const setPushLogoutCallback = (callback: Callback, key?: string) => {
  if (!pushLogoutCallbacks.current) {
    pushLogoutCallbacks.current = [];
  }
  const callbacks = pushLogoutCallbacks.current;
  const index = key !== undefined ? queuedKeys.get(key) : undefined;
  if (index !== undefined) {
    callbacks[index] = callback;
    return;
  }
  callbacks.push(callback);
  if (key !== undefined) {
    queuedKeys.set(key, callbacks.length - 1);
  }
};

export const resetPushLogoutCallbacks = () => {
  pushLogoutCallbacks.current = [];
  queuedKeys.clear();
};

/** Number of onPushLogout() calls, counted even when no callback was queued. */
export const getPushLogoutCount = () => pushLogoutCount;

export const markPushLogout = () => {
  pushLogoutCount++;
};

export default pushLogoutCallbacks;
