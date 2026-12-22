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
  result?:
    | 'registered'
    | 'displayRejected'
    | 'answerRejected'
    | 'startRejected'
    | 'untracked';
  end?: (reason: EndCallReason) => void;
  endReason?: EndCallReason;
};
export const iosJoins = new WeakMap<Call, IOSJoin>();
const pendingIOSRegistrations = new Map<string, Promise<void>>();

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

// iOS can return one UUID to concurrent requests for the same cid. Include
// cancellation cleanup in the queue so the next join gets a fresh registration.
const queueIOSRegistration = async (cid: string, run: () => Promise<void>) => {
  const previous = pendingIOSRegistrations.get(cid);
  const pending = previous ? previous.then(run, run) : run();
  pendingIOSRegistrations.set(cid, pending);
  try {
    await pending;
  } finally {
    if (pendingIOSRegistrations.get(cid) === pending) {
      pendingIOSRegistrations.delete(cid);
    }
  }
};

export async function joinCallingxCall(
  call: Call,
  activeCalls: Call[],
  isCancelled?: () => boolean,
): Promise<void> {
  if (
    !CallingxModule?.isSetup ||
    call.isOwnTracksLoopbackAllowed ||
    (!call.ringing && !CallingxModule.isOngoingCallsEnabled)
  ) {
    return;
  }

  const logger = videoLoggerSystem.getLogger('callingx');
  const register = Platform.OS === 'ios' && CallingxModule.registerIOSCall;
  const join: IOSJoin = {};
  if (Platform.OS === 'ios') iosJoins.set(call, join);

  for (const active of activeCalls) {
    if (
      active.cid === call.cid ||
      active.state.callingState === CallingState.LEFT
    ) {
      continue;
    }
    const ongoing =
      CallingxModule.isOngoingCallsEnabled &&
      !active.isOwnTracksLoopbackAllowed;
    if (!active.ringing && !ongoing) continue;
    await active.leave({ reason: 'cancel' }).catch((error) => {
      logger.error('joinCallingxCall: failed to leave active call', error);
    });
  }

  const registerCall = async () => {
    // A reused Call may still be LEFT until setup(). Only the caller knows
    // whether this join was cancelled while waiting.
    if (isCancelled?.() || join.endReason) {
      // Ended before registering, so endIOSJoin had no handle and ended
      // nothing. Inside the queue the previous registration for this cid has
      // finished its cleanup, so a call still tracked under the cid belongs
      // to this ring (e.g. reported by the VoIP push): end it by cid.
      if (register) {
        endCallingxCallByCid(call, join.endReason ?? 'canceled');
      }
      return;
    }
    try {
      const args = getCallingxCallArgs(call);
      const incoming = call.ringing && !call.isCreatedByMe;
      if (register) {
        join.result = incoming ? 'displayRejected' : 'startRejected';
        const registration = await register(...args, incoming);
        if (!registration) return;
        join.end = registration.end;
        if (isCancelled?.()) return;
        if (join.endReason) return endIOSJoin(join, join.endReason);
        if (incoming) {
          join.result = 'answerRejected';
          if (!(await registration.answer())) return;
        }
        join.result = 'registered';
      } else if (incoming) {
        await CallingxModule.displayIncomingCall(...args);
        if (!isCancelled?.()) CallingxModule.answerIncomingCall(call.cid);
      } else {
        await CallingxModule.startCall(...args);
        join.result = 'registered';
      }
    } catch (error) {
      logger.error('joinCallingxCall: system registration failed', error);
    } finally {
      if (isCancelled?.()) {
        if (register) endIOSJoin(join, 'canceled');
        else await endCallingxCall(call, 'canceled');
      }
    }
  };

  return register
    ? queueIOSRegistration(call.cid, registerCall)
    : registerCall();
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
  endCallingxCallByCid(call, reason);
}

const endCallingxCallByCid = (call: Call, reason?: EndCallReason) => {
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
};
