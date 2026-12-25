/**
 * Accepting a ringing call from the system UI. A reported failure ends the call natively on
 * Android, so a call that JS still owns (joining, joined or reconnecting) must not be reported as
 * failed there. iOS keeps reporting the failure, which settles its pending answer action.
 */

const CALL_CID = 'default:accepted';
const endCallingxCall = jest.fn().mockResolvedValue(undefined);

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
    jest.doMock('../../src/utils/internal/callingx/callingx', () => ({
      endCallingxCall,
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

it.each([
  { outcome: 'succeeds', fails: false },
  { outcome: 'fails', fails: true },
])(
  'rejects an Android notification from its call ID and closes it when the POST $outcome',
  async ({ fails }) => {
    const steps: string[] = [];
    endCallingxCall.mockImplementationOnce(async () => {
      steps.push('native call ended');
    });
    const call = {
      state: { callingState: CallingState.IDLE },
      reject: jest.fn().mockImplementation(async () => {
        await Promise.resolve();
        steps.push('reject POST settled');
        if (fails) throw new Error('offline');
      }),
      leave: jest.fn().mockResolvedValue(undefined),
    };
    const client = {
      call: jest.fn().mockReturnValue(call),
      onRingingCall: jest.fn(),
      state: { calls: [] },
    };

    await setup('android')(
      { createStreamVideoClient: async () => client },
      'default:incoming',
      'decline',
      jest.fn(),
      true,
    );

    expect(client.onRingingCall).not.toHaveBeenCalled();
    expect(client.call).toHaveBeenCalledWith('default', 'incoming');
    expect(call.reject).toHaveBeenCalledTimes(1);
    expect(call.reject).toHaveBeenCalledWith('decline');
    expect(endCallingxCall).toHaveBeenCalledWith(call, 'rejected');
    expect(steps).toEqual(['reject POST settled', 'native call ended']);
  },
);

it.each([
  { callingState: CallingState.IDLE, leaveFails: false },
  { callingState: CallingState.RINGING, leaveFails: false },
  { callingState: CallingState.JOINING, leaveFails: false },
  { callingState: CallingState.JOINED, leaveFails: false },
  { callingState: CallingState.RINGING, leaveFails: true },
])(
  'handles an initialized $callingState call while the reject request is in flight (leaveFails: $leaveFails)',
  async ({ callingState, leaveFails }) => {
    endCallingxCall.mockClear();
    const initializedCall = {
      cid: 'default:incoming',
      ringing: true,
      state: { callingState },
      leave: jest.fn().mockImplementation(async () => {
        if (leaveFails) throw new Error('cleanup failed');
      }),
    };
    const client = {
      call: jest.fn(),
      state: { calls: [] as (typeof initializedCall)[] },
    };
    const temporaryCall = {
      reject: jest.fn().mockImplementation(async () => {
        client.state.calls.push(initializedCall);
      }),
      leave: jest.fn(),
    };
    client.call.mockReturnValue(temporaryCall);
    const onFulfill = jest.fn();

    await setup('android')(
      { createStreamVideoClient: async () => client },
      initializedCall.cid,
      'decline',
      onFulfill,
    );

    expect(endCallingxCall).toHaveBeenCalledWith(temporaryCall, 'rejected');
    expect(initializedCall.leave).toHaveBeenCalledWith({ reject: false });
    expect(temporaryCall.leave).not.toHaveBeenCalled();
    expect(onFulfill).toHaveBeenCalledWith(leaveFails);
  },
);

it('rejects an existing ringing call', async () => {
  endCallingxCall.mockClear();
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
    call: jest.fn(),
    state: { calls: [call] },
  };
  const onFulfill = jest.fn();

  await setup('android')(
    { createStreamVideoClient: async () => client },
    call.cid,
    'decline',
    onFulfill,
  );

  expect(client.call).not.toHaveBeenCalled();
  expect(call.leave).toHaveBeenCalledWith({
    reject: true,
    reason: 'decline',
  });
  expect(endCallingxCall).not.toHaveBeenCalled();
  expect(onFulfill).toHaveBeenCalledWith(false);
});

it('on Android, leaves a joined call that did not ring when the user hangs up from the notification', async () => {
  endCallingxCall.mockClear();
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
    call: jest.fn(),
    state: { calls: [call] },
  };
  const onFulfill = jest.fn();

  await setup('android')(
    { createStreamVideoClient: async () => client },
    call.cid,
    'decline',
    onFulfill,
  );

  expect(client.call).not.toHaveBeenCalled();
  expect(call.leave).toHaveBeenCalledWith({
    reject: false,
    reason: 'decline',
  });
  expect(endCallingxCall).not.toHaveBeenCalled();
  expect(onFulfill).toHaveBeenCalledWith(false);
});

it('on iOS, does not leave a joined call that did not ring when the system ends a call', async () => {
  endCallingxCall.mockClear();
  const joinedCall = {
    cid: 'default:livestream',
    ringing: false,
    state: { callingState: CallingState.JOINED },
    leave: jest.fn().mockResolvedValue(undefined),
  };
  const temporaryCall = {
    reject: jest.fn().mockResolvedValue(undefined),
    leave: jest.fn(),
  };
  const client = {
    call: jest.fn().mockReturnValue(temporaryCall),
    state: { calls: [joinedCall] },
  };

  await setup('ios')(
    { createStreamVideoClient: async () => client },
    joinedCall.cid,
    'decline',
    jest.fn(),
  );

  expect(joinedCall.leave).not.toHaveBeenCalled();
  expect(client.call).toHaveBeenCalledWith('default', 'livestream');
  expect(endCallingxCall).toHaveBeenCalledWith(temporaryCall, 'rejected');
});
