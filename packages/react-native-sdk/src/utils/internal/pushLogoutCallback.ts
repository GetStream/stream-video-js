type Callback = () => Promise<void>;

type PushLogoutCallbacks = {
  current?: Callback[];
};

const pushLogoutCallbacks: PushLogoutCallbacks = {};
const queuedKeys = new Set<string>();
// Lets token registration detect a logout that happened after it started, so it does not
// register the device again. Counted in onPushLogout(), even when no callback was queued yet.
let pushLogoutCount = 0;

/** Queues a callback for the next onPushLogout(). With a key, it is queued once per key. */
export const setPushLogoutCallback = (callback: Callback, key?: string) => {
  if (key !== undefined) {
    if (queuedKeys.has(key)) return;
    queuedKeys.add(key);
  }
  if (!pushLogoutCallbacks.current) {
    pushLogoutCallbacks.current = [callback];
  } else {
    pushLogoutCallbacks.current.push(callback);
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
