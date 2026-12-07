import {
  Call,
  CallingState,
  StreamVideoClient,
  videoLoggerSystem,
} from '@stream-io/video-client';
import type { StreamVideoConfig } from '../../StreamVideoRN/types';
import { pushUnsubscriptionCallbacks } from './constants';
import { AppState, Platform } from 'react-native';
import type { EndCallReason } from '@stream-io/react-native-callingx';
import { endCallingxCall } from '../../internal/callingx/callingx';

type PushConfig = NonNullable<StreamVideoConfig['push']>;

const logger = videoLoggerSystem.getLogger('callingx');
type CanAddPushWSSubscriptionsRef = { current: boolean };

/**
 * This function is used to check if the call should be ended based on the push notification
 * Useful for callkeep management to end the call if necessary (with reportEndCallWithUUID)
 */
export const shouldCallBeEnded = (
  callFromPush: Call,
  created_by_id: string | undefined,
  receiver_id: string | undefined,
) => {
  const callSession = callFromPush.state.session;
  const rejected_by = callSession?.rejected_by;
  const accepted_by = callSession?.accepted_by;
  let mustEndCall = false;
  let endCallReason: EndCallReason = 'unknown';

  if (callFromPush.state.endedAt) {
    mustEndCall = true;
    endCallReason = 'remote';
  } else if (created_by_id && rejected_by) {
    if (rejected_by[created_by_id]) {
      // call was cancelled by the caller before the receiver could answer
      mustEndCall = true;
      endCallReason = 'canceled';
    }
  } else if (receiver_id && rejected_by) {
    if (rejected_by[receiver_id]) {
      // call was rejected by the receiver in some other device
      mustEndCall = true;
      endCallReason = 'rejected';
    }
  } else if (receiver_id && accepted_by) {
    if (accepted_by[receiver_id]) {
      // call was accepted by the receiver in some other device
      mustEndCall = true;
      endCallReason = 'answeredElsewhere';
    }
  }
  videoLoggerSystem
    .getLogger('shouldCallBeEnded')
    .debug(
      `callCid: ${callFromPush.cid} mustEndCall: ${mustEndCall} endCallReason: ${endCallReason}`,
    );
  return { mustEndCall, endCallReason };
};

/* An action for the notification or callkeep and app does not have JS context setup yet, so we need to do two steps:
  1. we need to create a new client and connect the user to decline the call
  2. this is because the app is in background state and we don't have a client to get the call and do an action
*/
export const processCallFromPushInBackground = async (
  pushConfig: PushConfig,
  call_cid: string,
  action: 'accept' | 'decline' | 'pressed' | 'backgroundDelivered',
  /**
   * Callback to inform iOS CallKit that the action can be fulfilled
   * Needed for iOS CallKit fullfillment of action
   * as per ios docs "Instead, wait until you establish a connection and then fulfill the object."
   * This means we wait until call.get() is done and call.join() or call.leave() is invoked (not completed) to fulfill the action
   */
  onIOSActionCanBeFulfilled: (didFail: boolean) => void,
) => {
  let videoClient: StreamVideoClient | undefined;

  try {
    videoClient = await pushConfig.createStreamVideoClient();
    if (!videoClient) {
      throw new Error('createStreamVideoClient returned null');
    }
  } catch (e) {
    logger.error(
      'processCallFromPushInBackground: failed to create video client',
      e,
    );
    onIOSActionCanBeFulfilled(true);
    return;
  }

  if (action === 'accept') {
    let callFromPush: Call;
    try {
      callFromPush = await videoClient.onRingingCall(call_cid);
    } catch (e) {
      logger.error(
        'processCallFromPushInBackground: failed to fetch call from push notification',
        e,
      );
      onIOSActionCanBeFulfilled(true);
      return;
    }
    if (pushConfig.publishOptions) {
      callFromPush.updatePublishOptions(pushConfig.publishOptions);
    }
    logger.debug(
      `joining call from push notification with callCid: ${callFromPush.cid}`,
    );
    const callingState = callFromPush.state.callingState;
    if (
      callingState !== CallingState.RINGING &&
      callingState !== CallingState.IDLE
    ) {
      logger.debug(
        `skipping join call as it is not in ringing or idle state from push notification. callCid: ${callFromPush.cid}`,
      );
      // Android: a call that isn't LEFT is still owned by JS (joining, joined or reconnecting),
      // so don't report a failure that would end it in Telecom.
      if (Platform.OS === 'android' && callingState !== CallingState.LEFT) {
        return;
      }
      onIOSActionCanBeFulfilled(true);
      return;
    }
    // Don't await anything before join(): the state could change and the failure path would end a live call.
    try {
      onIOSActionCanBeFulfilled(false);
      await callFromPush.join();
    } catch (e) {
      logger.warn(
        'processCallFromPushInBackground: failed to join call from push notification',
        e,
      );
      // Cleanup is not repeated here: `join()`'s own failure boundary already
      // released whatever the pre-join hook installed, and a second call would
      // invoke a release-only registration twice.
      onIOSActionCanBeFulfilled(true);
    }
  } else if (action === 'decline') {
    /**
     * Callingx uses this action for both incoming declines and ongoing-call notification ends.
     * Only match ringing calls; non-ringing Telecom events after RN runtime recreation are intentionally out of scope.
     */
    const findCallForPushDecline = () =>
      videoClient.state.calls.find(
        (c) =>
          c.cid === call_cid &&
          c.state.callingState !== CallingState.LEFT &&
          c.ringing,
      );
    let existingCall = findCallForPushDecline();
    logger.debug(
      `processCallFromPushInBackground existingCall: cid=${existingCall?.cid ?? 'not found'}, ringing=${existingCall?.ringing ?? false}`,
    );
    if (!existingCall) {
      const [callType, callId] = call_cid.split(':');
      if (!callType || !callId) {
        logger.error(
          `processCallFromPushInBackground: invalid call_cid: ${call_cid}`,
        );
        onIOSActionCanBeFulfilled(true);
        return;
      }

      existingCall = videoClient.call(callType, callId);

      let didFail = false;
      try {
        await existingCall.reject('decline');
      } catch (e) {
        didFail = true;
        logger.warn(
          'processCallFromPushInBackground: failed to reject call from push notification',
          e,
        );
      }

      await endCallingxCall(existingCall, 'rejected');

      // The WebSocket event may initialize the call while the reject request is in flight,
      // but its delivery is not guaranteed if the connection drops or Android terminates it.
      const initializedCall = findCallForPushDecline();
      if (initializedCall) {
        try {
          await initializedCall.leave({ reject: false });
        } catch (e) {
          didFail = true;
          logger.warn(
            'processCallFromPushInBackground: failed to clean up initialized call',
            e,
          );
        }
      }
      onIOSActionCanBeFulfilled(didFail);
      return;
    }
    let callFromPush: Call;
    try {
      await existingCall.get();
      callFromPush = existingCall;
    } catch (e) {
      logger.error(
        'processCallFromPushInBackground: failed to fetch call from push notification',
        e,
      );
      onIOSActionCanBeFulfilled(true);
      return;
    }

    const alreadyLeft = callFromPush.state.callingState === CallingState.LEFT;
    if (alreadyLeft) {
      onIOSActionCanBeFulfilled(false);
      return;
    }
    const canReject =
      callFromPush.state.callingState === CallingState.RINGING ||
      callFromPush.state.callingState === CallingState.IDLE;
    const isCurrentUserMember = callFromPush.state.members.some(
      (member) => member.user_id === callFromPush.currentUserId,
    );
    const reject = canReject && isCurrentUserMember;
    logger.debug(
      `declining call from push notification with callCid: ${callFromPush.cid} reject: ${reject}`,
    );
    try {
      await callFromPush.leave({ reject, reason: 'decline' });
      onIOSActionCanBeFulfilled(false);
    } catch (e) {
      logger.warn(
        'processCallFromPushInBackground: failed to decline call from push notification',
        e,
      );
      onIOSActionCanBeFulfilled(true);
    }
  }
};

/**
 * This function is used to clear all the push related WS subscriptions
 * note: events are subscribed in push for accept/decline through WS
 */
export const clearPushWSEventSubscriptions = (call_cid: string) => {
  const unsubscriptionCallbacks = pushUnsubscriptionCallbacks.get(call_cid);
  if (unsubscriptionCallbacks) {
    unsubscriptionCallbacks.forEach((cb) => cb());
    pushUnsubscriptionCallbacks.delete(call_cid);
  }
};

/**
 * This ref is used to check if the push WS subscriptions can be added
 * It is used to avoid adding the push WS subscriptions when the client is connected to WS in the foreground
 */
export const canAddPushWSSubscriptionsRef: CanAddPushWSSubscriptionsRef = {
  current: true,
};

export const canListenToWS = () =>
  canAddPushWSSubscriptionsRef.current && AppState.currentState !== 'active';

export const shouldCallBeClosed = (
  call: Call,
  pushData: { [key: string]: string | object },
) => {
  const created_by_id = pushData?.created_by_id as string;
  const receiver_id = pushData?.receiver_id as string;

  const { mustEndCall, endCallReason } = shouldCallBeEnded(
    call,
    created_by_id,
    receiver_id,
  );
  return { mustEndCall, endCallReason };
};
