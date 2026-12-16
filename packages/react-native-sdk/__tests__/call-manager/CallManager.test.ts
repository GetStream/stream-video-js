/**
 * Tests for the Android Telecom (callingx) audio-routing branch in CallManager.
 * The SDK delegates routing to callingx when a call is Telecom-managed, adapting callingx's
 * generic endpoint primitives to the cross-platform AudioDevicesState shape.
 */

type Snapshot = {
  endpoints: { id: string; name: string; type: string }[];
  currentEndpoint: { id: string; name: string; type: string } | null;
};

const makeNativeManager = () => ({
  setTelecomManagedMode: jest.fn(),
  setAudioRole: jest.fn(),
  setDefaultAudioDeviceEndpointType: jest.fn(),
  setEnableStereoAudioOutput: jest.fn(),
  start: jest.fn(),
  stop: jest.fn(),
  stopSound: jest.fn(),
  setRecordingAlwaysPreparedMode: jest.fn(),
  chooseAudioDeviceEndpoint: jest.fn(),
  getAudioDeviceStatus: jest.fn(),
  setForceSpeakerphoneOn: jest.fn(),
  reapplyAudioRoute: jest.fn(),
  onAudioDeviceChanged: jest.fn().mockReturnValue({ remove: jest.fn() }),
  onAudioInterruption: jest.fn().mockReturnValue({ remove: jest.fn() }),
});

const makeCallingx = (overrides: Partial<any> = {}) => ({
  isSetup: true,
  isTelecomBacked: true,
  isOngoingCallsEnabled: false,
  hasRegisteredCall: jest.fn().mockReturnValue(true),
  isCallTracked: jest.fn().mockReturnValue(true),
  displayIncomingCall: jest.fn().mockResolvedValue(undefined),
  answerIncomingCall: jest.fn(),
  endCallWithReason: jest.fn(),
  getRegisteredCallIds: jest.fn().mockReturnValue(['type:id']),
  getAvailableAudioEndpoints: jest.fn(),
  requestAudioEndpointChange: jest.fn(),
  setDefaultAudioDeviceEndpointType: jest.fn(),
  addEventListener: jest.fn().mockReturnValue({ remove: jest.fn() }),
  ...overrides,
});

/** Load CallManager with the given platform + mocked native/callingx modules. */
const loadCallManager = ({
  os,
  nativeManager,
  callingx,
}: {
  os: 'android' | 'ios';
  nativeManager: ReturnType<typeof makeNativeManager>;
  callingx: ReturnType<typeof makeCallingx> | undefined;
}) => {
  let mod!: typeof import('../../src/modules/call-manager/CallManager');
  let StreamVideoClient!: typeof import('@stream-io/video-client').StreamVideoClient;
  let processCallFromPushInBackground!: typeof import('../../src/utils/push/internal/utils').processCallFromPushInBackground;
  let publicCallManager!: import('../../src/modules/call-manager/CallManager').CallManager;
  let internalCallManager!: NonNullable<
    typeof globalThis.streamRNVideoSDK
  >['callManager'];
  jest.isolateModules(() => {
    jest.doMock('react-native', () => ({
      Platform: { OS: os, select: (o: any) => o[os] },
      AppState: {
        currentState: 'active',
        addEventListener: jest.fn().mockReturnValue({ remove: jest.fn() }),
      },
    }));
    jest.doMock('../../src/native/NativeStreamInCallManager', () => ({
      __esModule: true,
      default: nativeManager,
    }));
    jest.doMock('../../src/utils/push/libs/callingx', () => ({
      getCallingxLibIfAvailable: () => callingx,
    }));
    jest.doMock('../../src/utils/internal/registerMediaEngine', () => ({
      registerCallMediaEngine: jest.fn(),
    }));
    mod = require('../../src/modules/call-manager/CallManager');
    ({ StreamVideoClient } = require('@stream-io/video-client'));
    ({
      processCallFromPushInBackground,
    } = require('../../src/utils/push/internal/utils'));
    publicCallManager = require('../../src/modules/call-manager').callManager;
    const {
      registerSDKGlobals,
    } = require('../../src/utils/internal/registerSDKGlobals');
    // registerSDKGlobals() is a no-op once globalThis.streamRNVideoSDK is set, and that
    // global outlives jest.resetModules(). Clear it so each test binds the internal call
    // manager to its own mocked native module instead of the first test's.
    delete (globalThis as { streamRNVideoSDK?: unknown }).streamRNVideoSDK;
    registerSDKGlobals();
    internalCallManager = globalThis.streamRNVideoSDK!.callManager;
  });
  return {
    ...mod,
    publicCallManager,
    internalCallManager,
    StreamVideoClient,
    processCallFromPushInBackground,
  };
};

const speakerSnapshot: Snapshot = {
  endpoints: [
    { id: 'ear', name: 'Earpiece', type: 'earpiece' },
    { id: 'spk', name: 'Speaker', type: 'speaker' },
    { id: 'bt1', name: 'Sony WH', type: 'bluetooth' },
  ],
  currentEndpoint: { id: 'spk', name: 'Speaker', type: 'speaker' },
};

describe('CallManager Android Telecom branch', () => {
  afterEach(() => {
    jest.resetModules();
    delete (globalThis as any).streamRNVideoSDK;
  });

  it('adapts a callingx snapshot to AudioDevicesState', async () => {
    const nativeManager = makeNativeManager();
    const callingx = makeCallingx({
      getAvailableAudioEndpoints: jest.fn().mockReturnValue(speakerSnapshot),
    });
    const { CallManager } = loadCallManager({
      os: 'android',
      nativeManager,
      callingx,
    });
    const status = await new CallManager().audioDevices.getStatus();

    expect(callingx.getAvailableAudioEndpoints).toHaveBeenCalledWith('type:id');
    expect(nativeManager.getAudioDeviceStatus).not.toHaveBeenCalled();
    expect(status).toEqual({
      devices: [
        { id: 'ear', name: 'Earpiece', type: 'Earpiece' },
        { id: 'spk', name: 'Speaker', type: 'Speaker' },
        { id: 'bt1', name: 'Sony WH', type: 'Bluetooth Device' },
      ],
      selectedDeviceId: 'spk',
      currentEndpointType: 'Speaker',
    });
  });

  it('select routes via Telecom directly by endpoint id', async () => {
    const nativeManager = makeNativeManager();
    const callingx = makeCallingx({
      getAvailableAudioEndpoints: jest.fn().mockReturnValue(speakerSnapshot),
    });
    const { CallManager } = loadCallManager({
      os: 'android',
      nativeManager,
      callingx,
    });
    new CallManager().audioDevices.select('bt1');
    await new Promise((r) => setImmediate(r));

    expect(callingx.requestAudioEndpointChange).toHaveBeenCalledWith(
      'type:id',
      'bt1',
    );
    expect(nativeManager.chooseAudioDeviceEndpoint).not.toHaveBeenCalled();
  });

  it('setForceSpeakerphoneOn(true) routes to the speaker endpoint', async () => {
    const nativeManager = makeNativeManager();
    const callingx = makeCallingx({
      getAvailableAudioEndpoints: jest.fn().mockReturnValue(speakerSnapshot),
    });
    const { CallManager } = loadCallManager({
      os: 'android',
      nativeManager,
      callingx,
    });
    new CallManager().speaker.setForceSpeakerphoneOn(true);
    await new Promise((r) => setImmediate(r));

    expect(callingx.requestAudioEndpointChange).toHaveBeenCalledWith(
      'type:id',
      'spk',
    );
    expect(nativeManager.setForceSpeakerphoneOn).not.toHaveBeenCalled();
  });

  it('setForceSpeakerphoneOn(false) prefers wired > bluetooth > earpiece', async () => {
    const nativeManager = makeNativeManager();
    // No wired device present -> should pick bluetooth over earpiece.
    const callingx = makeCallingx({
      getAvailableAudioEndpoints: jest.fn().mockReturnValue(speakerSnapshot),
    });
    const { CallManager } = loadCallManager({
      os: 'android',
      nativeManager,
      callingx,
    });
    new CallManager().speaker.setForceSpeakerphoneOn(false);
    await new Promise((r) => setImmediate(r));

    expect(callingx.requestAudioEndpointChange).toHaveBeenCalledWith(
      'type:id',
      'bt1',
    );
  });

  it('start() enters telecom-managed mode and forwards the default endpoint', () => {
    const nativeManager = makeNativeManager();
    const callingx = makeCallingx();
    const { publicCallManager, internalCallManager } = loadCallManager({
      os: 'android',
      nativeManager,
      callingx,
    });
    publicCallManager.start({
      audioRole: 'communicator',
      deviceEndpointType: 'earpiece',
    });
    internalCallManager.start({
      isRingingTypeCall: false,
      cid: 'type:id',
      defaultDevice: 'speaker',
    });

    // the stored override wins over the settings-derived default, sent once, to callingx only
    expect(callingx.setDefaultAudioDeviceEndpointType).toHaveBeenCalledTimes(1);
    expect(callingx.setDefaultAudioDeviceEndpointType).toHaveBeenCalledWith(
      'earpiece',
    );
    expect(
      nativeManager.setDefaultAudioDeviceEndpointType,
    ).not.toHaveBeenCalled();
    expect(nativeManager.setTelecomManagedMode).toHaveBeenCalledWith(true);
    expect(nativeManager.setAudioRole).toHaveBeenCalledWith('communicator');
    expect(nativeManager.start).toHaveBeenCalled();
  });

  it('start() disables telecom-managed mode for non-telecom (classic) calls', () => {
    const nativeManager = makeNativeManager();
    // callingx present but no registered call and ongoing disabled -> classic path.
    const callingx = makeCallingx({
      hasRegisteredCall: jest.fn().mockReturnValue(false),
      isCallTracked: jest.fn().mockReturnValue(false),
      isOngoingCallsEnabled: false,
    });
    const { publicCallManager, internalCallManager } = loadCallManager({
      os: 'android',
      nativeManager,
      callingx,
    });
    publicCallManager.start({ audioRole: 'communicator' });
    internalCallManager.start({
      isRingingTypeCall: false,
      cid: 'type:id',
      defaultDevice: 'earpiece',
    });

    expect(nativeManager.setTelecomManagedMode).toHaveBeenCalledWith(false);
    // no override stored: the settings-derived default goes to the native manager, before start
    expect(
      nativeManager.setDefaultAudioDeviceEndpointType,
    ).toHaveBeenCalledTimes(1);
    expect(
      nativeManager.setDefaultAudioDeviceEndpointType,
    ).toHaveBeenCalledWith('earpiece');
    expect(callingx.setDefaultAudioDeviceEndpointType).not.toHaveBeenCalled();
    const [deviceOrder] =
      nativeManager.setDefaultAudioDeviceEndpointType.mock.invocationCallOrder;
    const [startOrder] = nativeManager.start.mock.invocationCallOrder;
    expect(deviceOrder).toBeLessThan(startOrder!);
    expect(nativeManager.start).toHaveBeenCalled();
  });

  it('start() sends the settings default to the native manager for a listener call (override ignored)', () => {
    const nativeManager = makeNativeManager();
    const callingx = makeCallingx({
      hasRegisteredCall: jest.fn().mockReturnValue(false),
      isCallTracked: jest.fn().mockReturnValue(false),
    });
    const { publicCallManager, internalCallManager } = loadCallManager({
      os: 'android',
      nativeManager,
      callingx,
    });
    publicCallManager.start({ audioRole: 'listener' });
    internalCallManager.start({
      isRingingTypeCall: false,
      cid: 'type:id',
      defaultDevice: 'speaker',
    });

    expect(nativeManager.setAudioRole).toHaveBeenCalledWith('listener');
    expect(
      nativeManager.setDefaultAudioDeviceEndpointType,
    ).toHaveBeenCalledWith('speaker');
    expect(nativeManager.setEnableStereoAudioOutput).toHaveBeenCalledWith(true);
    expect(nativeManager.start).toHaveBeenCalled();
  });

  it('addChangeListener subscribes to the signal-only route event and re-fetches state', async () => {
    const nativeManager = makeNativeManager();
    const callingx = makeCallingx({
      getAvailableAudioEndpoints: jest.fn().mockReturnValue(speakerSnapshot),
    });
    const { CallManager } = loadCallManager({
      os: 'android',
      nativeManager,
      callingx,
    });
    const onChange = jest.fn();
    new CallManager().audioDevices.addChangeListener(onChange);

    expect(callingx.addEventListener).toHaveBeenCalledWith(
      'didChangeAudioRoute',
      expect.any(Function),
    );
    // The event is signal-only: firing it re-reads the current snapshot via getStatus().
    const cb = callingx.addEventListener.mock.calls[0][1];
    cb();
    await new Promise((r) => setImmediate(r));

    expect(callingx.getAvailableAudioEndpoints).toHaveBeenCalledWith('type:id');
    expect(onChange).toHaveBeenCalledWith({
      devices: [
        { id: 'ear', name: 'Earpiece', type: 'Earpiece' },
        { id: 'spk', name: 'Speaker', type: 'Speaker' },
        { id: 'bt1', name: 'Sony WH', type: 'Bluetooth Device' },
      ],
      selectedDeviceId: 'spk',
      currentEndpointType: 'Speaker',
    });
  });
});

describe('CallManager native events (StreamInCallManager TurboModule)', () => {
  afterEach(() => {
    jest.resetModules();
    delete (globalThis as any).streamRNVideoSDK;
  });

  it('addChangeListener subscribes to onAudioDeviceChanged and removes it on cleanup', () => {
    const nativeManager = makeNativeManager();
    const remove = jest.fn();
    nativeManager.onAudioDeviceChanged.mockReturnValue({ remove });
    const { CallManager } = loadCallManager({
      os: 'android',
      nativeManager,
      callingx: undefined,
    });
    const onChange = jest.fn();
    const unsubscribe = new CallManager().audioDevices.addChangeListener(
      onChange,
    );

    expect(nativeManager.onAudioDeviceChanged).toHaveBeenCalledTimes(1);
    const state = { devices: [], currentEndpointType: 'Speaker' };
    nativeManager.onAudioDeviceChanged.mock.calls[0][0](state);
    expect(onChange).toHaveBeenCalledWith(state);

    expect(remove).not.toHaveBeenCalled();
    unsubscribe();
    expect(remove).toHaveBeenCalledTimes(1);
  });

  it('addAudioInterruptionListener subscribes to onAudioInterruption and removes it on cleanup (iOS)', () => {
    const nativeManager = makeNativeManager();
    const remove = jest.fn();
    nativeManager.onAudioInterruption.mockReturnValue({ remove });
    const { CallManager } = loadCallManager({
      os: 'ios',
      nativeManager,
      callingx: undefined,
    });
    const onInterruption = jest.fn();
    const unsubscribe = new CallManager().ios.addAudioInterruptionListener(
      onInterruption,
    );

    const event = { source: 'callmanager', phase: 'began' };
    nativeManager.onAudioInterruption.mock.calls[0][0](event);
    expect(onInterruption).toHaveBeenCalledWith(event);

    unsubscribe();
    expect(remove).toHaveBeenCalledTimes(1);
  });
});

describe('internal callManager.start on iOS', () => {
  afterEach(() => {
    jest.resetModules();
    delete (globalThis as any).streamRNVideoSDK;
  });

  it('starts the native manager with the settings default (no callingx)', () => {
    const nativeManager = makeNativeManager();
    const { internalCallManager } = loadCallManager({
      os: 'ios',
      nativeManager,
      callingx: undefined,
    });

    internalCallManager.start({
      isRingingTypeCall: false,
      cid: 'type:id',
      defaultDevice: 'earpiece',
    });

    expect(nativeManager.stopSound).toHaveBeenCalledTimes(1);
    expect(
      nativeManager.setDefaultAudioDeviceEndpointType,
    ).toHaveBeenCalledWith('earpiece');
    expect(nativeManager.setTelecomManagedMode).not.toHaveBeenCalled();
    expect(nativeManager.setEnableStereoAudioOutput).toHaveBeenCalledWith(
      false,
    );
    expect(nativeManager.start).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['the settings default', undefined, 'earpiece'],
    ['the stored override', 'speaker', 'speaker'],
  ] as const)(
    'forwards %s to callingx only when callingx owns the session',
    (_, override, expected) => {
      const nativeManager = makeNativeManager();
      const callingx = makeCallingx({ isOngoingCallsEnabled: true });
      const { publicCallManager, internalCallManager } = loadCallManager({
        os: 'ios',
        nativeManager,
        callingx,
      });
      if (override) {
        publicCallManager.start({
          audioRole: 'communicator',
          deviceEndpointType: override,
        });
      }

      internalCallManager.start({
        isRingingTypeCall: false,
        cid: 'type:id',
        defaultDevice: 'earpiece',
      });

      expect(callingx.setDefaultAudioDeviceEndpointType).toHaveBeenCalledTimes(
        1,
      );
      expect(callingx.setDefaultAudioDeviceEndpointType).toHaveBeenCalledWith(
        expected,
      );
      expect(
        nativeManager.setDefaultAudioDeviceEndpointType,
      ).not.toHaveBeenCalled();
      expect(nativeManager.setAudioRole).not.toHaveBeenCalled();
      expect(nativeManager.setEnableStereoAudioOutput).not.toHaveBeenCalled();
      expect(nativeManager.start).not.toHaveBeenCalled();
    },
  );
});

describe('iOS incoming call audio ownership', () => {
  afterEach(() => {
    jest.resetModules();
    globalThis.streamRNVideoSDK = undefined;
  });

  const setupIncomingCall = (callingx: ReturnType<typeof makeCallingx>) => {
    const nativeManager = makeNativeManager();
    const {
      publicCallManager,
      StreamVideoClient,
      processCallFromPushInBackground,
    } = loadCallManager({
      os: 'ios',
      nativeManager,
      callingx,
    });
    const client = new StreamVideoClient({
      apiKey: 'abc',
      options: {
        clientEventsReportingEnabled: false,
        logOptions: { default: { level: 'error', sink: jest.fn() } },
      },
    });
    const call = client.call('type', 'id');
    const dispose = jest.fn();
    // Run join and leave with an existing healthy SFU connection and fake media.
    Object.assign(call, {
      credentials: { ice_servers: [] },
      lastStatsOptions: { reporting_interval_ms: 0 },
      sfuClient: {
        isHealthy: true,
        sessionId: 'test-session',
        leaveAndClose: jest.fn().mockResolvedValue(undefined),
      },
      mediaEnginePromise: Promise.resolve({ dispose }),
    });
    jest.spyOn(call, 'setup').mockResolvedValue(undefined);
    jest
      .spyOn(
        call as unknown as { initPublisherAndSubscriber: () => Promise<void> },
        'initPublisherAndSubscriber',
      )
      .mockResolvedValue(undefined);

    return {
      call,
      client,
      nativeManager,
      publicCallManager,
      dispose,
      processCallFromPushInBackground,
    };
  };

  it.each([false, true])(
    'starts and stops SDK audio after display rejection (ongoing calls: %s)',
    async (isOngoingCallsEnabled) => {
      const callingx = makeCallingx({ isOngoingCallsEnabled });
      const { call, nativeManager, publicCallManager, dispose } =
        setupIncomingCall(callingx);
      callingx.isCallTracked.mockImplementation(
        (cid: string) => cid === 'type:other',
      );
      callingx.displayIncomingCall.mockRejectedValueOnce(new Error('rejected'));
      publicCallManager.start({
        audioRole: 'communicator',
        deviceEndpointType: 'earpiece',
      });

      await call.join({ ring: true });

      expect(callingx.displayIncomingCall).toHaveBeenCalledTimes(1);
      expect(callingx.answerIncomingCall).not.toHaveBeenCalled();
      expect(nativeManager.stopSound).toHaveBeenCalledTimes(1);
      expect(nativeManager.start).toHaveBeenCalledTimes(1);
      expect(callingx.isCallTracked).toHaveBeenCalledWith(call.cid);
      expect(nativeManager.setAudioRole).toHaveBeenCalledWith('communicator');
      expect(
        nativeManager.setDefaultAudioDeviceEndpointType,
      ).toHaveBeenCalledWith('earpiece');
      expect(nativeManager.setEnableStereoAudioOutput).toHaveBeenCalledWith(
        false,
      );
      expect(callingx.setDefaultAudioDeviceEndpointType).not.toHaveBeenCalled();

      callingx.isCallTracked.mockReturnValue(true);
      await call.leave();

      expect(nativeManager.stop).toHaveBeenCalledTimes(1);
      expect(publicCallManager.getStoredConfig()).toBeUndefined();
      expect(nativeManager.setRecordingAlwaysPreparedMode).toHaveBeenCalledWith(
        false,
      );
      expect(
        nativeManager.setRecordingAlwaysPreparedMode.mock
          .invocationCallOrder[0],
      ).toBeLessThan(dispose.mock.invocationCallOrder[0]!);
    },
  );

  it.each(['resolved', 'rejected', 'legacy'] as const)(
    'keeps system audio through leave for the %s display case',
    async (scenario) => {
      const tracking =
        scenario === 'legacy' ? undefined : jest.fn().mockReturnValue(true);
      const callingx = makeCallingx({ isCallTracked: tracking });
      const { call, nativeManager, publicCallManager, dispose } =
        setupIncomingCall(callingx);
      if (scenario === 'rejected') {
        callingx.displayIncomingCall.mockRejectedValueOnce(
          new Error('rejected'),
        );
      }
      publicCallManager.start({
        audioRole: 'communicator',
        deviceEndpointType: 'earpiece',
      });

      await call.join({ ring: true });

      expect(callingx.displayIncomingCall).toHaveBeenCalledTimes(1);
      expect(callingx.setDefaultAudioDeviceEndpointType).toHaveBeenCalledTimes(
        1,
      );
      expect(callingx.setDefaultAudioDeviceEndpointType).toHaveBeenCalledWith(
        'earpiece',
      );
      expect(nativeManager.stopSound).toHaveBeenCalledTimes(1);
      expect(nativeManager.start).not.toHaveBeenCalled();
      expect(
        nativeManager.setDefaultAudioDeviceEndpointType,
      ).not.toHaveBeenCalled();

      tracking?.mockReturnValue(false);
      await call.leave();

      expect(nativeManager.stop).not.toHaveBeenCalled();
      expect(publicCallManager.getStoredConfig()).toBeUndefined();
      expect(nativeManager.setRecordingAlwaysPreparedMode).toHaveBeenCalledWith(
        false,
      );
      expect(
        nativeManager.setRecordingAlwaysPreparedMode.mock
          .invocationCallOrder[0],
      ).toBeLessThan(dispose.mock.invocationCallOrder[0]!);
    },
  );

  it.each(['false', 'throw', 'reject'] as const)(
    'starts and stops SDK audio after an incoming answer returns %s',
    async (failure) => {
      const answer = jest.fn(() => {
        if (failure === 'throw') throw new Error('answer failed');
        if (failure === 'reject')
          return Promise.reject(new Error('answer rejected'));
        return false;
      });
      const callingx = makeCallingx(
        failure === 'reject'
          ? { answerIncomingCallWithResult: answer }
          : { answerIncomingCall: answer },
      );
      const { call, nativeManager } = setupIncomingCall(callingx);

      await call.join({ ring: true });

      expect(callingx.displayIncomingCall).toHaveBeenCalledTimes(1);
      expect(answer).toHaveBeenCalledWith(call.cid);
      expect(nativeManager.start).toHaveBeenCalledTimes(1);
      expect(callingx.setDefaultAudioDeviceEndpointType).not.toHaveBeenCalled();

      await call.leave();

      expect(nativeManager.stop).toHaveBeenCalledTimes(1);
    },
  );

  it('waits for the app answer request and keeps system audio while tracking catches up', async () => {
    let acceptRequest!: (accepted: boolean) => void;
    let requestStarted!: () => void;
    const requested = new Promise<void>((resolve) => {
      requestStarted = resolve;
    });
    const answer = jest.fn(() => {
      requestStarted();
      return new Promise<boolean>((resolve) => {
        acceptRequest = resolve;
      });
    });
    const callingx = makeCallingx({ answerIncomingCallWithResult: answer });
    callingx.isCallTracked.mockReturnValue(false);
    const { call, nativeManager } = setupIncomingCall(callingx);

    const joining = call.join({ ring: true });
    await Promise.race([requested, joining]);
    expect(answer).toHaveBeenCalledWith(call.cid);
    expect(callingx.setDefaultAudioDeviceEndpointType).not.toHaveBeenCalled();
    expect(nativeManager.start).not.toHaveBeenCalled();
    acceptRequest(true);
    await joining;

    expect(callingx.setDefaultAudioDeviceEndpointType).toHaveBeenCalledTimes(1);
    expect(nativeManager.start).not.toHaveBeenCalled();
    callingx.isCallTracked.mockReturnValue(true);
    await call.leave();
    expect(nativeManager.stop).not.toHaveBeenCalled();
  });

  it('joins a system push answer while the observer is still empty', async () => {
    const fulfilled = jest.fn();
    const answer = jest.fn(async () => {
      expect(fulfilled).toHaveBeenCalledWith(false);
      return true;
    });
    const callingx = makeCallingx({ answerIncomingCallWithResult: answer });
    callingx.isCallTracked.mockReturnValue(false);
    const { call, client, nativeManager, processCallFromPushInBackground } =
      setupIncomingCall(callingx);
    jest.spyOn(client, 'onRingingCall').mockResolvedValue(call);
    const join = call.join;
    jest.spyOn(call, 'join').mockImplementation(() => join({ ring: true }));

    await processCallFromPushInBackground(
      { createStreamVideoClient: async () => client },
      call.cid,
      'accept',
      fulfilled,
    );

    expect(fulfilled).toHaveBeenCalledTimes(1);
    expect(answer).toHaveBeenCalledWith(call.cid);
    expect(callingx.setDefaultAudioDeviceEndpointType).toHaveBeenCalledTimes(1);
    expect(nativeManager.start).not.toHaveBeenCalled();
    await call.leave();
    expect(nativeManager.stop).not.toHaveBeenCalled();
  });
});
