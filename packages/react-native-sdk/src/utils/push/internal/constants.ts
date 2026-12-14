type UnsubscribeCallback = () => void;

/**
 * This map is used to store the unsubscribe callbacks (if any) of the push notification processing
 * Note: it should be used to clear it when app processes push notification from foreground
 */
export const pushUnsubscriptionCallbacks = new Map<
  string,
  UnsubscribeCallback[]
>();

/**
 * The ring id (`ring_id`) of the latest ring push per call cid. The accept and decline actions
 * from the system call UI carry only the call cid, so they read the ring id from here to send it
 * back with the accept, reject or join.
 */
export const pushRingIds = new Map<string, string>();
