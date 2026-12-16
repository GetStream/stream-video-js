/***
 * Internal utils for callingx library usage from video-client.
 * See @./registerSDKGlobals.ts for more usage details.
 */
import { Platform } from 'react-native';
import type { EndCallReason } from '@stream-io/react-native-callingx';
import { getCallingxLibIfAvailable } from '../../push/libs/callingx';
import type {
  Call,
  MemberResponse,
  StreamVideoParticipant,
} from '@stream-io/video-client';
import { CallingState, videoLoggerSystem } from '@stream-io/video-client';

const CallingxModule = getCallingxLibIfAvailable();

// Reserve a slot before dispatch. A leave during registration or after a
// rejection must never fall back to ending whatever now occupies this cid.
type IOSJoin = {
  ownsAudio?: boolean;
  end?: (reason: EndCallReason) => void;
  endReason?: EndCallReason;
};
export const iosJoins = new WeakMap<Call, IOSJoin>();

/**
 * Gets the call display name. To be used for display in native call screen.
 */
export function getCallDisplayName(
  callMembers: MemberResponse[] | undefined,
  participants: StreamVideoParticipant[] | undefined,
  currentUserId: string | undefined,
): string {
  if (!callMembers || !participants || !currentUserId) {
    return 'Call';
  }

  let names: string[] = [];

  if (callMembers.length > 0) {
    // for ringing calls, members array contains all call members from the very early state and participants array is empty in the beginning
    names = callMembers.flatMap((member) =>
      member.user.id !== currentUserId && member.user.name
        ? [member.user.name]
        : [],
    );
  } else if (participants.length > 0) {
    // for non-ringing calls, members array is empty and we rely on participants array there
    names = participants.flatMap((participant) =>
      participant.userId !== currentUserId && participant.name
        ? [participant.name]
        : [],
    );
  }

  // if no names are found, we use the name of the current user
  if (names.length === 0) {
    names = [
      participants.find((participant) => participant.userId === currentUserId)
        ?.name || 'Call',
    ];
  }

  return names.sort().join(', ');
}

/**
 * Args shared by the callingx call registration APIs:
 * `(callId, phoneNumber, callerName, hasVideo)`.
 */
function getCallingxCallArgs(call: Call): [string, string, string, boolean] {
  const callDisplayName =
    call.state.custom?.display_name ||
    getCallDisplayName(
      call.state.members,
      call.state.participants,
      call.currentUserId,
    );
  return [
    call.cid, // unique id for call
    // handle for the system call history (iOS Recents, Android call log). iOS gives it back on a
    // call-back, so the app can fetch the call and ring its members again. On Android it is
    // wrapped as an opaque `<packageName>:<cid>` Telecom address (call-backs are resolved by
    // Telecom's call id instead).
    call.cid,
    callDisplayName, // display name for display in call screen
    call.state.settings?.video?.enabled ?? false, // is video call?
  ];
}

export async function registerOutgoingCall(call: Call) {
  if (
    !CallingxModule ||
    !CallingxModule.isSetup ||
    call.isOwnTracksLoopbackAllowed
  ) {
    return;
  }

  // setup() can run after join has already registered this call.
  if (!call.ringing || !call.isCreatedByMe || iosJoins.has(call)) {
    return;
  }

  const logger = videoLoggerSystem.getLogger('callingx');

  try {
    logger.debug(`registerOutgoingCall: Registering outgoing call ${call.cid}`);
    await CallingxModule.startCall(...getCallingxCallArgs(call));
  } catch (error) {
    logger.error(
      `registerOutgoingCall: Error registering outgoing call in callingx: ${call.cid}`,
      error,
    );
  }
}

/**
 * Starts the call in the callingx library.
 * It is done by client on every join
 * Does either of the following:
 * 1. Sets the state for outgoing calls in the callingx library
 * 2. Displays the incoming call in the callingx library
 * 3. Optionally for non-ringing calls also when ongoing calls are enabled.
 */
export async function joinCallingxCall(
  call: Call,
  activeCalls: Call[],
  isCancelled?: () => boolean,
): Promise<void> {
  if (
    !CallingxModule ||
    !CallingxModule.isSetup ||
    call.isOwnTracksLoopbackAllowed
  ) {
    return;
  }

  const logger = videoLoggerSystem.getLogger('callingx');

  const isNonRingingCallingxRegisteredCall = (c: Call) =>
    !c.ringing &&
    !c.isOwnTracksLoopbackAllowed &&
    CallingxModule.isOngoingCallsEnabled;

  // should we not register this call in callingx?
  if (!call.ringing && !CallingxModule.isOngoingCallsEnabled) {
    return;
  }

  const register = Platform.OS === 'ios' && CallingxModule.registerIOSCall;
  const join: IOSJoin = {};
  try {
    logger.debug('joinCallingxCall: checking active calls');
    const activeCallsToLeave = activeCalls.filter(
      (c) =>
        c.cid !== call.cid &&
        (c.ringing || isNonRingingCallingxRegisteredCall(c)) &&
        c.state.callingState !== CallingState.LEFT,
    );
    for (const activeCall of activeCallsToLeave) {
      logger.debug(
        `joinCallingxCall: leaving currently-active-call:${activeCall.cid} before joining the call:${call.cid}`,
      );
      await activeCall.leave({ reason: 'cancel' }).catch((e) => {
        logger.error(
          `joinCallingxCall: failed to leave active call ${activeCall.cid}`,
          e,
        );
      });
    }
    // Leaving the other calls above can take arbitrarily long, and this join may
    // have been cancelled meanwhile. Registering now would create a native call
    // nobody owns. The caller decides, not the call's state: a `Call` reused for
    // a fresh ring is still `LEFT` here, because `setup()` runs after this.
    if (isCancelled?.()) {
      logger.debug(
        `joinCallingxCall: skipping registration for ${call.cid}: join cancelled while waiting for other calls`,
      );
      return;
    }
    logger.debug(
      `joinCallingxCall: Joining call ${call.cid} ringingType:${call.ringing} isCreatedByMe: ${call.isCreatedByMe}`,
    );
    const callArgs = getCallingxCallArgs(call);
    const incoming = call.ringing && !call.isCreatedByMe;
    if (Platform.OS === 'ios') iosJoins.set(call, join);
    if (register) {
      join.ownsAudio = false;
      const registration = await register(...callArgs, incoming);
      if (!registration) return;
      join.end = registration.end;
      if (isCancelled?.()) return;
      if (join.endReason) return endIOSJoin(join, join.endReason);
      join.ownsAudio = !incoming || (await registration.answer());
    } else if (incoming) {
      await CallingxModule.displayIncomingCall(...callArgs);
      if (isCancelled?.()) return;
      CallingxModule.answerIncomingCall(call.cid);
    } else {
      await CallingxModule.startCall(...callArgs);
      // Legacy iOS acknowledges dispatch before its observer catches up.
      join.ownsAudio = true;
    }
  } catch (error) {
    logger.error('joinCallingxCall: system registration failed', error);
  } finally {
    // Keep the captured registration even if leave already cleared this
    // join or another join replaced it while the native promise was pending.
    if (isCancelled?.()) {
      if (register) {
        endIOSJoin(join, 'canceled');
      } else {
        await endCallingxCall(call, 'canceled');
      }
    }
  }
}

const endIOSJoin = (join: IOSJoin, reason: EndCallReason) => {
  join.endReason = reason;
  const end = join.end;
  join.end = undefined;
  try {
    end?.(reason);
  } catch (error) {
    videoLoggerSystem
      .getLogger('callingx')
      .error('Failed to end iOS registration', error);
  }
};

export async function endCallingxCall(call: Call, reason?: EndCallReason) {
  const join = iosJoins.get(call);
  if (join && CallingxModule?.registerIOSCall) {
    endIOSJoin(join, reason ?? 'local');
    return;
  }
  if (!CallingxModule || !CallingxModule.isSetup) {
    return;
  }

  const logger = videoLoggerSystem.getLogger('callingx');
  try {
    if (!CallingxModule.isCallTracked?.(call.cid)) return;
    logger.debug(`endCallingxCall: Ending call ${call.cid}`);
    CallingxModule.endCallWithReason(call.cid, reason ?? 'local');
  } catch (error) {
    logger.error(
      `endCallingxCall: Error ending call in callingx: ${call.cid}`,
      error,
    );
  }
}
