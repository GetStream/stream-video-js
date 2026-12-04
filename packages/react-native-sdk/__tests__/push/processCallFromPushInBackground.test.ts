/**
 * Accepting a ringing call from the system UI. A reported failure ends the call natively on
 * Android, so a call that JS still owns (joining, joined or reconnecting) must not be reported as
 * failed there. iOS keeps reporting the failure, which settles its pending answer action.
 */

const CALL_CID = 'default:accepted';
const mockEndCallingxCall = jest.fn();
jest.mock('../../src/utils/internal/callingx/callingx', () => ({
  endCallingxCall: mockEndCallingxCall,
}));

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

it.each([false, true])(
  'Android notification decline skips the lookup and closes the call after reject (failure: %s)',
  async (fail) => {
    const order: string[] = [];
    const call = {
      state: { callingState: CallingState.IDLE },
      reject: jest.fn(async () => {
        await Promise.resolve();
        order.push('reject settled');
        if (fail) throw new Error('offline');
      }),
      leave: jest.fn().mockResolvedValue(undefined),
    };
    const client = {
      call: jest.fn(() => call),
      state: { calls: [] },
      onRingingCall: jest.fn(),
    };
    mockEndCallingxCall.mockImplementationOnce(() =>
      order.push('end native call'),
    );
    await setup('android')(
      { createStreamVideoClient: async () => client },
      CALL_CID,
      'declineFromNotification',
      jest.fn(),
    );
    expect(client.call).toHaveBeenCalledWith('default', 'accepted', {
      reuseInstance: true,
    });
    expect(client.onRingingCall).not.toHaveBeenCalled();
    expect(call.reject).toHaveBeenCalledWith('decline');
    expect(mockEndCallingxCall).toHaveBeenCalledWith(call, 'rejected');
    expect(call.leave).toHaveBeenCalledWith({ reject: false });
    expect(order).toEqual(['reject settled', 'end native call']);
  },
);
