// JS contract tests; native registration and call behavior require device tests.
const emptySnapshot = { endpoints: [], currentEndpoint: null };
const snapshot = {
  endpoints: [{ id: 'e1', name: 'Speaker', type: 'speaker' }],
  currentEndpoint: 'e1',
};
const subscription = { remove: jest.fn() };
const nativeModule = {
  setCurrentCallActive: jest.fn(() => true),
  answerIncomingCall: jest.fn(() => true),
  updateDisplay: jest.fn(() => true),
  endCallWithReason: jest.fn(() => true),
  setMutedCall: jest.fn(() => true),
  setOnHoldCall: jest.fn(() => true),
  requestAudioEndpointChange: jest.fn(() => true),
  stopService: jest.fn(() => true),
  terminateClient: jest.fn<Promise<void>, []>(() => Promise.resolve()),
  startCall: jest.fn(() => Promise.resolve()),
  displayIncomingCall: jest.fn(() => Promise.resolve()),
  startBackgroundTask: jest.fn(() => true),
  getAvailableAudioEndpoints: jest.fn(() => JSON.stringify(snapshot)),
  onNewEvent: jest.fn<typeof subscription, [(event: unknown) => void]>(
    () => subscription,
  ),
  onNewVoipEvent: jest.fn(() => subscription),
  setShouldRejectCallWhenBusy: jest.fn(() => true),
  setupAndroid: jest.fn(() => true),
};
const getEnforcing = jest.fn(() => nativeModule);
const platform = { OS: 'android' };
const load = () =>
  (require('../src') as typeof import('../src')).CallingxModule;

beforeEach(() => {
  jest.resetModules();
  jest.clearAllMocks();
  platform.OS = 'android';
  getEnforcing.mockReturnValue(nativeModule);
  jest.doMock('react-native', () => ({
    TurboModuleRegistry: { getEnforcing },
    Platform: platform,
  }));
});

test('looks the native module up by its registered name on import', () => {
  load();
  expect(getEnforcing).toHaveBeenCalledWith('Callingx');
});

describe('terminateClient', () => {
  test('blocks registrations while terminating and permits calls after cleanup', async () => {
    let finish!: () => void;
    nativeModule.terminateClient.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const module = load();
    const termination = module.terminateClient();
    await expect(
      module.startCall('call-1', '+1', 'Alice', true),
    ).rejects.toThrow('terminating');
    await expect(
      module.displayIncomingCall('call-2', '+2', 'Bob', true),
    ).rejects.toThrow('terminating');
    expect(nativeModule.terminateClient).toHaveBeenCalledTimes(1);
    expect(nativeModule.startCall).not.toHaveBeenCalled();
    expect(nativeModule.displayIncomingCall).not.toHaveBeenCalled();
    finish();
    await termination;
    await expect(
      module.startCall('call-3', '+3', 'Carol', true),
    ).resolves.toBeUndefined();
    expect(nativeModule.startCall).toHaveBeenCalledTimes(1);
  });

  test('permits registrations and retry after native failure', async () => {
    const module = load();
    nativeModule.terminateClient.mockRejectedValueOnce(
      new Error('shutdown failed'),
    );
    await expect(module.terminateClient()).rejects.toThrow('shutdown failed');
    await expect(
      module.displayIncomingCall('call-1', '+1', 'Alice', true),
    ).resolves.toBeUndefined();
    await expect(module.terminateClient()).resolves.toBeUndefined();
    expect(nativeModule.terminateClient).toHaveBeenCalledTimes(2);
  });

  test('does not terminate the iOS backend', async () => {
    platform.OS = 'ios';
    await load().terminateClient();
    expect(nativeModule.terminateClient).not.toHaveBeenCalled();
  });
});

test.each([
  ['setCurrentCallActive', ['call-1'], ['call-1']],
  ['answerIncomingCall', ['call-1'], ['call-1']],
  [
    'updateDisplay',
    ['call-1', '+1', 'Alice', true],
    ['call-1', '+1', 'Alice', { displayTitle: 'Alice' }],
  ],
  // Android maps 'remote' to DisconnectCause.REMOTE (3).
  ['endCallWithReason', ['call-1', 'remote'], ['call-1', 3]],
  ['setMutedCall', ['call-1', true], ['call-1', true]],
  ['setOnHoldCall', ['call-1', true], ['call-1', true]],
  ['requestAudioEndpointChange', ['call-1', 'e1'], ['call-1', 'e1']],
  ['stopService', [], []],
  ['startBackgroundTask', [], []],
] as const)(
  '%s runs synchronously and rethrows native errors',
  (method, args, nativeArgs) => {
    const module = load() as any;
    const native = nativeModule[method] as jest.Mock;

    expect(module[method](...args)).toBeUndefined();
    expect(native).toHaveBeenCalledWith(...nativeArgs);

    const error = new Error('native failure');
    native.mockImplementationOnce(() => {
      throw error;
    });
    expect(() => module[method](...args)).toThrow(error);
  },
);

describe('getAvailableAudioEndpoints', () => {
  test('parses the native JSON snapshot', () => {
    expect(load().getAvailableAudioEndpoints('call-1')).toEqual(snapshot);
    expect(nativeModule.getAvailableAudioEndpoints).toHaveBeenCalledWith(
      'call-1',
    );
  });

  test('returns the empty snapshot when native throws', () => {
    nativeModule.getAvailableAudioEndpoints.mockImplementationOnce(() => {
      throw new Error('native failure');
    });
    expect(load().getAvailableAudioEndpoints('call-1')).toEqual(emptySnapshot);
  });

  test('returns the empty snapshot on iOS without calling native', () => {
    platform.OS = 'ios';
    expect(load().getAvailableAudioEndpoints('call-1')).toEqual(emptySnapshot);
    expect(nativeModule.getAvailableAudioEndpoints).not.toHaveBeenCalled();
  });
});

describe('answerIncomingCallWithResult', () => {
  test('uses the iOS request result without changing the synchronous answer', async () => {
    platform.OS = 'ios';
    const answer = jest.fn().mockResolvedValue(false);
    getEnforcing.mockReturnValue({
      ...nativeModule,
      answerIncomingCallWithResult: answer,
    } as typeof nativeModule);
    const module = load();

    expect(module.answerIncomingCall('call-1')).toBeUndefined();
    await expect(module.answerIncomingCallWithResult('call-1')).resolves.toBe(
      false,
    );
    expect(nativeModule.answerIncomingCall).toHaveBeenCalledTimes(1);
    expect(answer).toHaveBeenCalledWith('call-1');

    const error = new Error('request rejected');
    answer.mockRejectedValueOnce(error);
    await expect(module.answerIncomingCallWithResult('call-1')).rejects.toThrow(
      error,
    );
  });

  test('forwards false and leaves other legacy outcomes unspecified', async () => {
    platform.OS = 'ios';
    const module = load();
    const answer = nativeModule.answerIncomingCall as jest.Mock<boolean | void>;
    answer.mockReturnValueOnce(false).mockReturnValueOnce(undefined);

    await expect(module.answerIncomingCallWithResult('call-1')).resolves.toBe(
      false,
    );
    await expect(
      module.answerIncomingCallWithResult('call-1'),
    ).resolves.toBeUndefined();
    await expect(
      module.answerIncomingCallWithResult('call-1'),
    ).resolves.toBeUndefined();
    expect(answer).toHaveBeenCalledTimes(3);
  });
});

describe('startCallWithResult', () => {
  const args = ['call-1', '+1', 'Alice', true] as const;

  test('reports the iOS request outcome and preserves the public dispatch method', async () => {
    platform.OS = 'ios';
    const start = jest
      .fn()
      .mockResolvedValueOnce(true)
      .mockResolvedValueOnce(false);
    getEnforcing.mockReturnValue({
      ...nativeModule,
      startCallWithResult: start,
    } as typeof nativeModule);
    const module = load();

    await expect(module.startCall(...args)).resolves.toBeUndefined();
    expect(start).not.toHaveBeenCalled();
    await expect(module.startCallWithResult(...args)).resolves.toBe(true);
    await expect(module.startCallWithResult(...args)).resolves.toBe(false);
    expect(start).toHaveBeenCalledWith(...args);
    expect(nativeModule.startCall).toHaveBeenCalledTimes(1);

    const error = new Error('request rejected');
    start.mockRejectedValueOnce(error);
    await expect(module.startCallWithResult(...args)).rejects.toThrow(error);
  });

  test('accepts legacy iOS dispatch acknowledgments without an ownership result', async () => {
    platform.OS = 'ios';
    const module = load();
    const start = nativeModule.startCall as jest.Mock<Promise<boolean | void>>;
    start.mockResolvedValueOnce(true).mockResolvedValueOnce(false);

    await expect(module.startCallWithResult(...args)).resolves.toBeUndefined();
    await expect(module.startCallWithResult(...args)).resolves.toBe(false);
    await expect(module.startCallWithResult(...args)).resolves.toBeUndefined();
    expect(start).toHaveBeenCalledWith(...args, { displayTitle: 'Alice' });
  });
});

test('addEventListener subscribes once and removes after the last listener', () => {
  const module = load();
  const first = module.addEventListener('answerCall', jest.fn());
  const second = module.addEventListener('endCall', jest.fn());
  expect(nativeModule.onNewEvent).toHaveBeenCalledTimes(1);
  expect(nativeModule.onNewVoipEvent).not.toHaveBeenCalled();

  first.remove();
  expect(subscription.remove).not.toHaveBeenCalled();
  second.remove();
  expect(subscription.remove).toHaveBeenCalledTimes(1);

  const voip = module.addEventListener('voipNotificationReceived', jest.fn());
  expect(nativeModule.onNewVoipEvent).toHaveBeenCalledTimes(1);
  voip.remove();
  expect(subscription.remove).toHaveBeenCalledTimes(2);
});

describe('setup (Android) callsHistory', () => {
  test('defaults to false', () => {
    load().setup({});
    expect(nativeModule.setupAndroid).toHaveBeenCalledWith(
      expect.objectContaining({ callsHistory: false }),
    );
  });

  test('forwards the configured value', () => {
    load().setup({ android: { callsHistory: true } });
    expect(nativeModule.setupAndroid).toHaveBeenCalledWith(
      expect.objectContaining({ callsHistory: true }),
    );
  });
});

describe('callBackRequested (sticky)', () => {
  const callBack = { callId: 'default:abc', isVideo: true };
  let emit: (event: unknown) => void;

  beforeEach(() => {
    nativeModule.onNewEvent.mockImplementation((handler) => {
      emit = handler;
      return subscription;
    });
  });

  test('holds a call back from the initial events for the first listener', () => {
    const getInitialEvents = jest.fn(() => [
      { eventName: 'answerCall', params: { callId: 'c', source: 'sys' } },
      { eventName: 'callBackRequested', params: callBack },
    ]);
    Object.assign(nativeModule, { getInitialEvents });
    const module = load();

    expect(module.getInitialEvents()).toEqual([
      { eventName: 'answerCall', params: { callId: 'c', source: 'sys' } },
    ]);

    const first = jest.fn();
    const second = jest.fn();
    module.addEventListener('callBackRequested', first);
    module.addEventListener('callBackRequested', second);
    expect(first).toHaveBeenCalledWith(callBack);
    expect(second).not.toHaveBeenCalled();
  });

  test('holds a live call back until a listener subscribes', () => {
    const module = load();
    module.setup({});
    emit({ eventName: 'callBackRequested', params: callBack });

    const listener = jest.fn();
    module.addEventListener('callBackRequested', listener);
    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(callBack);
  });

  test('delivers live call backs to current listeners without holding them', () => {
    const module = load();
    const listener = jest.fn();
    const subscriptionHandle = module.addEventListener(
      'callBackRequested',
      listener,
    );
    emit({ eventName: 'callBackRequested', params: callBack });
    expect(listener).toHaveBeenCalledWith(callBack);

    subscriptionHandle.remove();
    const late = jest.fn();
    module.addEventListener('callBackRequested', late);
    expect(late).not.toHaveBeenCalled();
  });
});

describe('setup (iOS)', () => {
  const setupiOS = jest.fn(() => true);

  beforeEach(() => {
    platform.OS = 'ios';
    Object.assign(nativeModule, {
      setupiOS,
      setShouldRejectCallWhenBusy: jest.fn(() => true),
      setDefaultAudioDeviceEndpointType: jest.fn(() => true),
    });
  });

  test('defaults useLiveCommunicationKit to false', () => {
    load().setup({});
    expect(setupiOS).toHaveBeenCalledWith(
      expect.objectContaining({ useLiveCommunicationKit: false }),
    );
  });

  test('forwards useLiveCommunicationKit to the native module', () => {
    load().setup({ ios: { useLiveCommunicationKit: true } });
    expect(setupiOS).toHaveBeenCalledWith(
      expect.objectContaining({ useLiveCommunicationKit: true }),
    );
  });
});
