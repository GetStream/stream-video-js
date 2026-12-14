/**
 * Accepting a ringing call from the system UI. A reported failure ends the call natively on
 * Android, so a call that JS still owns (joining, joined or reconnecting) must not be reported as
 * failed there. iOS keeps reporting the failure, which settles its pending answer action.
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
const setup = (os: string, ringId?: string) => {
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
    if (ringId) {
      require('../../src/utils/push/internal/constants').pushRingIds.set(
        CALL_CID,
        ringId,
      );
    }
  });
  return processCallFromPushInBackground;
};

const accept = async (os: string, callingState: string, ringId?: string) => {
  const call = {
    cid: CALL_CID,
    state: { callingState },
    join: jest.fn().mockResolvedValue(undefined),
    setRingId: jest.fn(),
    updatePublishOptions: jest.fn(),
  };
  const client = { onRingingCall: jest.fn().mockResolvedValue(call) };
  const pushConfig = { createStreamVideoClient: async () => client };
  const onFulfill = jest.fn();

  await setup(os, ringId)(pushConfig, CALL_CID, 'accept', onFulfill);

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

describe('processCallFromPushInBackground — ring id', () => {
  afterEach(() => {
    jest.resetModules();
  });

  it('hands the push ring id to the call before joining it', async () => {
    const { call } = await accept('ios', CallingState.RINGING, 'ring-1');

    expect(call.setRingId).toHaveBeenCalledWith('ring-1');
    expect(call.setRingId.mock.invocationCallOrder[0]).toBeLessThan(
      call.join.mock.invocationCallOrder[0]!,
    );
  });

  it('hands the push ring id to the call before declining it', async () => {
    const call = {
      cid: CALL_CID,
      currentUserId: 'me',
      state: {
        callingState: CallingState.RINGING,
        members: [{ user_id: 'me' }],
      },
      leave: jest.fn().mockResolvedValue(undefined),
      setRingId: jest.fn(),
    };
    const client = {
      state: { calls: [] },
      onRingingCall: jest.fn().mockResolvedValue(call),
    };
    const pushConfig = { createStreamVideoClient: async () => client };

    await setup('ios', 'ring-1')(pushConfig, CALL_CID, 'decline', jest.fn());

    expect(call.setRingId).toHaveBeenCalledWith('ring-1');
    expect(call.setRingId.mock.invocationCallOrder[0]).toBeLessThan(
      call.leave.mock.invocationCallOrder[0]!,
    );
    expect(call.leave).toHaveBeenCalledWith({
      reject: true,
      reason: 'decline',
    });
  });

  it('sends nothing when the push had no ring id', async () => {
    const { call } = await accept('android', CallingState.RINGING);

    expect(call.setRingId).toHaveBeenCalledWith(undefined);
  });
});
