/**
 * Accepting a ringing call from the system UI. A reported failure ends the call natively on
 * Android, so a call that JS still owns (joining, joined or reconnecting) must not be reported as
 * failed there. iOS keeps reporting the failure, which settles its pending answer action.
 *
 * Hanging up from the system UI must leave the call the user is in, whether or not it rang.
 */

const CALL_CID = 'default:accepted';

const CallingState = {
  IDLE: 'idle',
  RINGING: 'ringing',
  JOINING: 'joining',
  JOINED: 'joined',
  LEFT: 'left',
  RECONNECTING: 'reconnecting',
  MIGRATING: 'migrating',
  RECONNECTING_FAILED: 'reconnecting-failed',
};

/** Loads `processCallFromPushInBackground` for the given platform. */
const setup = (os: string) => {
  let processCallFromPushInBackground!: (...args: unknown[]) => Promise<void>;
  jest.isolateModules(() => {
    jest.doMock('react-native', () => ({
      Platform: { OS: os },
      AppState: { currentState: 'background' },
    }));
    // mocked to keep the video-client / react-native-webrtc runtime out of the test
    jest.doMock('@stream-io/video-client', () => ({
      CallingState,
      videoLoggerSystem: {
        getLogger: () => ({
          debug: jest.fn(),
          error: jest.fn(),
          warn: jest.fn(),
        }),
      },
    }));
    ({
      processCallFromPushInBackground,
    } = require('../../src/utils/push/internal/utils'));
  });
  return processCallFromPushInBackground;
};

const accept = async (os: string, callingState: string) => {
  const call = {
    cid: CALL_CID,
    state: { callingState },
    join: jest.fn().mockResolvedValue(undefined),
    updatePublishOptions: jest.fn(),
  };
  const client = { onRingingCall: jest.fn().mockResolvedValue(call) };
  const pushConfig = { createStreamVideoClient: async () => client };
  const onFulfill = jest.fn();

  await setup(os)(pushConfig, CALL_CID, 'accept', onFulfill);

  return { call, onFulfill };
};

describe('processCallFromPushInBackground — accept', () => {
  afterEach(() => {
    jest.resetModules();
  });

  it.each([
    CallingState.JOINING,
    CallingState.JOINED,
    CallingState.RECONNECTING,
    CallingState.MIGRATING,
    CallingState.RECONNECTING_FAILED,
  ])(
    'reports nothing on Android for a %s call that JS still owns',
    async (state) => {
      const { call, onFulfill } = await accept('android', state);

      expect(onFulfill).not.toHaveBeenCalled();
      expect(call.join).not.toHaveBeenCalled();
    },
  );

  it('reports a failure on Android for a call that has already left', async () => {
    const { call, onFulfill } = await accept('android', CallingState.LEFT);

    expect(onFulfill).toHaveBeenCalledWith(true);
    expect(call.join).not.toHaveBeenCalled();
  });

  it.each([CallingState.JOINED, CallingState.LEFT])(
    'keeps reporting a failure on iOS for a %s call',
    async (state) => {
      const { onFulfill } = await accept('ios', state);

      expect(onFulfill).toHaveBeenCalledWith(true);
    },
  );

  it('fulfills and joins a ringing call', async () => {
    const { call, onFulfill } = await accept('android', CallingState.RINGING);

    expect(onFulfill).toHaveBeenCalledWith(false);
    expect(call.join).toHaveBeenCalled();
  });
});

describe('processCallFromPushInBackground — decline', () => {
  afterEach(() => {
    jest.resetModules();
  });

  it.each(['android', 'ios'])(
    'on %s, leaves a joined call that did not ring when the user hangs up from the system call UI',
    async (os) => {
      const call = {
        cid: 'default:livestream',
        ringing: false,
        currentUserId: 'current-user',
        state: {
          callingState: CallingState.JOINED,
          members: [{ user_id: 'current-user' }],
        },
        leave: jest.fn().mockResolvedValue(undefined),
      };
      const client = {
        onRingingCall: jest.fn().mockResolvedValue(call),
        state: { calls: [call] },
      };
      const onFulfill = jest.fn();

      await setup(os)(
        { createStreamVideoClient: async () => client },
        call.cid,
        'decline',
        onFulfill,
      );

      expect(client.onRingingCall).not.toHaveBeenCalled();
      expect(call.leave).toHaveBeenCalledWith({
        reject: false,
        reason: 'decline',
      });
      expect(onFulfill).toHaveBeenCalledWith(false);
    },
  );

  it.each(['android', 'ios'])(
    'on %s, rejects a ringing call that the app has not loaded yet when the user declines it',
    async (os) => {
      const call = {
        cid: 'default:incoming',
        ringing: true,
        currentUserId: 'current-user',
        state: {
          callingState: CallingState.RINGING,
          members: [{ user_id: 'current-user' }],
        },
        leave: jest.fn().mockResolvedValue(undefined),
      };
      const client = {
        onRingingCall: jest.fn().mockResolvedValue(call),
        state: { calls: [] },
      };
      const onFulfill = jest.fn();

      await setup(os)(
        { createStreamVideoClient: async () => client },
        call.cid,
        'decline',
        onFulfill,
      );

      expect(client.onRingingCall).toHaveBeenCalledWith(call.cid);
      expect(call.leave).toHaveBeenCalledWith({
        reject: true,
        reason: 'decline',
      });
      expect(onFulfill).toHaveBeenCalledWith(false);
    },
  );
});
