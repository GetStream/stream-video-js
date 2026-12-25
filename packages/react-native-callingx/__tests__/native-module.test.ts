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
  getRingId: jest.fn<string, [string]>(() => ''),
  clearRingId: jest.fn<boolean, [string, string]>(() => true),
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

describe('registerIOSCall', () => {
  const args = ['call-1', '+1', 'Alice', true] as const;

  test('binds answer and cleanup to each registration, even with the same cid', async () => {
    platform.OS = 'ios';
    const registerIOSCall = jest
      .fn()
      .mockResolvedValueOnce('first')
      .mockResolvedValueOnce('second')
      .mockResolvedValueOnce(null);
    const answerRegistration = jest.fn().mockResolvedValue(true);
    const endRegistration = jest.fn();
    const bridge = {
      ...nativeModule,
      registerIOSCall,
      answerRegistration,
      endRegistration,
    };
    getEnforcing.mockReturnValue(bridge);
    const module = load();
    const first = await module.registerIOSCall!(...args, true);
    const second = await module.registerIOSCall!(...args, false);
    expect(registerIOSCall).toHaveBeenNthCalledWith(1, ...args, true);
    expect(registerIOSCall).toHaveBeenNthCalledWith(2, ...args, false);
    await expect(first!.answer()).resolves.toBe(true);
    expect(answerRegistration).toHaveBeenCalledWith('first');
    first!.end('canceled');
    second!.end('local');
    expect(endRegistration.mock.calls).toEqual([
      ['first', 2],
      ['second', -1],
    ]);
    expect(nativeModule.endCallWithReason).not.toHaveBeenCalled();
    await expect(module.registerIOSCall!(...args, false)).resolves.toBeNull();
    expect(module.answerIncomingCall('call-1')).toBeUndefined();
    await expect(module.startCall(...args)).resolves.toBeUndefined();
    expect(nativeModule.answerIncomingCall).toHaveBeenCalledWith('call-1');
    expect(nativeModule.startCall).toHaveBeenCalledWith(...args, {
      displayTitle: 'Alice',
    });
  });

  test('keeps the standard path for modules without iOS registration support', () => {
    platform.OS = 'ios';
    expect(load().registerIOSCall).toBeUndefined();
  });

  test('never selects the iOS path on Android', () => {
    const bridge = { ...nativeModule, registerIOSCall: jest.fn() };
    getEnforcing.mockReturnValue(bridge);
    expect(load().registerIOSCall).toBeUndefined();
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

describe('ring id', () => {
  test('returns the stored ring id', () => {
    nativeModule.getRingId.mockReturnValueOnce('ring-1');
    expect(load().getRingId('default:call')).toBe('ring-1');
    expect(nativeModule.getRingId).toHaveBeenCalledWith('default:call');
  });

  test('maps the native empty string to undefined', () => {
    expect(load().getRingId('default:call')).toBeUndefined();
  });

  test('clears the ring id the call used', () => {
    load().clearRingId('default:call', 'ring-1');
    expect(nativeModule.clearRingId).toHaveBeenCalledWith(
      'default:call',
      'ring-1',
    );
  });
});
