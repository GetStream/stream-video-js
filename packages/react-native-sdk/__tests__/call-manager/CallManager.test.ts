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
  startCall: jest.fn().mockResolvedValue(undefined),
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
    const traceFallback = jest.fn();
    publicCallManager.start({
      audioRole: 'communicator',
      deviceEndpointType: 'earpiece',
    });
    internalCallManager.start({
      isRingingTypeCall: false,
      cid: 'type:id',
      defaultDevice: 'speaker',
      call: {
        tracer: { trace: traceFallback },
      } as unknown as import('@stream-io/video-client').Call,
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
    expect(traceFallback).not.toHaveBeenCalled();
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

describe('iOS call audio ownership', () => {
  afterEach(() => {
    jest.resetModules();
    globalThis.streamRNVideoSDK = undefined;
  });

  const prepareMedia = (call: import('@stream-io/video-client').Call) => {
    const dispose = jest.fn();
    // Run join and leave with an existing healthy SFU connection and fake media.
    const setupMedia = () => {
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
    };
    setupMedia();
    jest.spyOn(call, 'setup').mockResolvedValue(undefined);
    jest
      .spyOn(
        call as unknown as { initPublisherAndSubscriber: () => Promise<void> },
        'initPublisherAndSubscriber',
      )
      .mockResolvedValue(undefined);
    return { dispose, setupMedia };
  };

  const setupCall = (callingx: ReturnType<typeof makeCallingx> | undefined) => {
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
    const { dispose, setupMedia } = prepareMedia(call);
    const fallbacks = () =>
      call.tracer
        .take()
        .snapshot.filter(([tag]) => tag === 'ios.audioSession.fallback')
        .map(([, , data]) => data);
    const asCaller = () => {
      jest.spyOn(call, 'currentUserId', 'get').mockReturnValue('caller');
      jest.spyOn(call.state, 'createdBy', 'get').mockReturnValue({
        id: 'caller',
      } as typeof call.state.createdBy);
      jest.mocked(call.setup).mockRestore();
    };
    return {
      call,
      client,
      nativeManager,
      publicCallManager,
      dispose,
      setupMedia,
      processCallFromPushInBackground,
      fallbacks,
      asCaller,
    };
  };

  // Pause a request at the bridge so the test controls when native replies.
  const pendingRequest = <T>() => {
    let release!: (result: T) => void;
    let notify!: () => void;
    const requested = new Promise<void>((resolve) => {
      notify = resolve;
    });
    const result = new Promise<T>((resolve) => {
      release = resolve;
    });
    const request = jest.fn(() => {
      notify();
      return result;
    });
    return { request, requested, release };
  };

  it.each([
    { scenario: 'DND', ongoing: false, fallback: true },
    { scenario: 'DND', ongoing: true, fallback: true },
    { scenario: 'accepted', ongoing: true, fallback: false },
    { scenario: 'legacy', ongoing: false, fallback: false },
  ])(
    'pairs audio start and stop for $scenario (ongoing=$ongoing)',
    async ({ scenario, ongoing, fallback }) => {
      const end = jest.fn();
      const answer = jest.fn().mockResolvedValue(true);
      const register = jest.fn().mockResolvedValue({ answer, end });
      if (fallback) register.mockRejectedValueOnce(new Error('rejected'));
      const legacy = scenario === 'legacy';
      const callingx = makeCallingx({
        isOngoingCallsEnabled: ongoing,
        registerIOSCall: legacy ? undefined : register,
        isCallTracked: legacy ? undefined : jest.fn().mockReturnValue(false),
      });
      const { call, nativeManager, publicCallManager, dispose, fallbacks } =
        setupCall(callingx);
      publicCallManager.start({
        audioRole: 'communicator',
        deviceEndpointType: 'earpiece',
      });
      await call.join({ ring: true });
      if (legacy) {
        expect(callingx.displayIncomingCall).toHaveBeenCalledTimes(1);
      } else {
        expect(register).toHaveBeenCalledWith(
          call.cid,
          call.cid,
          'Call',
          false,
          true,
        );
        expect(callingx.isCallTracked).not.toHaveBeenCalled();
      }
      expect(answer).toHaveBeenCalledTimes(fallback || legacy ? 0 : 1);
      expect(fallbacks()).toEqual(
        fallback ? [{ reason: 'displayRejected' }] : [],
      );
      expect(nativeManager.stopSound).toHaveBeenCalledTimes(1);
      expect(nativeManager.start).toHaveBeenCalledTimes(fallback ? 1 : 0);
      const owner = fallback ? nativeManager : callingx;
      const other = fallback ? callingx : nativeManager;
      expect(owner.setDefaultAudioDeviceEndpointType).toHaveBeenCalledWith(
        'earpiece',
      );
      expect(other.setDefaultAudioDeviceEndpointType).not.toHaveBeenCalled();
      if (fallback) {
        expect(nativeManager.setAudioRole).toHaveBeenCalledWith('communicator');
        expect(nativeManager.setEnableStereoAudioOutput).toHaveBeenCalledWith(
          false,
        );
      }

      callingx.isCallTracked?.mockReturnValue(true);
      await call.leave();
      expect(nativeManager.stop).toHaveBeenCalledTimes(fallback ? 1 : 0);
      expect(end.mock.calls).toEqual(fallback || legacy ? [] : [['local']]);
      expect(callingx.endCallWithReason).not.toHaveBeenCalled();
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
      const end = jest.fn();
      const callingx = makeCallingx({
        registerIOSCall: jest.fn().mockResolvedValue({ answer, end }),
      });
      const { call, nativeManager, fallbacks } = setupCall(callingx);

      await call.join({ ring: true });

      expect(fallbacks()).toEqual([{ reason: 'answerRejected' }]);
      expect(answer).toHaveBeenCalledTimes(1);
      expect(nativeManager.start).toHaveBeenCalledTimes(1);
      expect(callingx.setDefaultAudioDeviceEndpointType).not.toHaveBeenCalled();

      await call.leave();

      expect(nativeManager.stop).toHaveBeenCalledTimes(1);
    },
  );

  it('waits for the app answer request and keeps system audio while tracking catches up', async () => {
    const { request: answer, requested, release } = pendingRequest<boolean>();
    const end = jest.fn();
    const callingx = makeCallingx({
      registerIOSCall: jest.fn().mockResolvedValue({ answer, end }),
    });
    callingx.isCallTracked.mockReturnValue(false);
    const { call, nativeManager } = setupCall(callingx);

    const joining = call.join({ ring: true });
    await Promise.race([requested, joining]);
    expect(answer).toHaveBeenCalledTimes(1);
    expect(callingx.setDefaultAudioDeviceEndpointType).not.toHaveBeenCalled();
    expect(nativeManager.start).not.toHaveBeenCalled();
    release(true);
    await joining;

    expect(callingx.setDefaultAudioDeviceEndpointType).toHaveBeenCalledTimes(1);
    expect(nativeManager.start).not.toHaveBeenCalled();
    await call.leave();
    expect(end).toHaveBeenCalledTimes(1);
    expect(end).toHaveBeenCalledWith('local');
    expect(callingx.endCallWithReason).not.toHaveBeenCalled();
    expect(nativeManager.stop).not.toHaveBeenCalled();
  });

  it('joins a system push answer while the observer is still empty', async () => {
    const fulfilled = jest.fn();
    const answer = jest.fn(async () => {
      expect(fulfilled).toHaveBeenCalledWith(false);
      return true;
    });
    const end = jest.fn();
    const callingx = makeCallingx({
      registerIOSCall: jest.fn().mockResolvedValue({ answer, end }),
    });
    callingx.isCallTracked.mockReturnValue(false);
    const { call, client, nativeManager, processCallFromPushInBackground } =
      setupCall(callingx);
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
    expect(answer).toHaveBeenCalledTimes(1);
    expect(callingx.setDefaultAudioDeviceEndpointType).toHaveBeenCalledTimes(1);
    expect(nativeManager.start).not.toHaveBeenCalled();
    await call.leave();
    expect(nativeManager.stop).not.toHaveBeenCalled();
  });

  it.each([
    { ring: false, ongoing: true, outcome: 'null' },
    { ring: true, ongoing: false, outcome: 'throw' },
    { ring: true, ongoing: true, outcome: 'reject' },
  ])(
    'starts SDK audio after $outcome (ring: $ring, ongoing: $ongoing)',
    async ({ ring, ongoing, outcome }) => {
      const start = jest.fn(() => {
        if (outcome === 'throw') throw new Error('start failed');
        if (outcome === 'reject') return Promise.reject(new Error('rejected'));
        return null;
      });
      const callingx = makeCallingx({
        isOngoingCallsEnabled: ongoing,
        registerIOSCall: start,
      });
      callingx.isCallTracked.mockImplementation(
        (cid: string) => cid === 'type:other',
      );
      const { call, nativeManager, asCaller, fallbacks } = setupCall(callingx);
      asCaller();
      await call.join({ ring });
      expect(fallbacks()).toEqual([{ reason: 'startRejected' }]);

      expect(start).toHaveBeenCalledTimes(1);
      expect(start).toHaveBeenCalledWith(
        call.cid,
        call.cid,
        'Call',
        false,
        false,
      );
      expect(callingx.startCall).not.toHaveBeenCalled();
      expect(callingx.setDefaultAudioDeviceEndpointType).not.toHaveBeenCalled();
      expect(nativeManager.start).toHaveBeenCalledTimes(1);
      await call.leave({ reject: false });
      expect(nativeManager.stop).toHaveBeenCalledTimes(1);
    },
  );

  it.each([false, true])(
    'keeps system audio for an accepted start before tracking catches up (ring: %s)',
    async (ring) => {
      const {
        request: start,
        requested,
        release,
      } = pendingRequest<{ end: jest.Mock }>();
      const callingx = makeCallingx({
        isOngoingCallsEnabled: !ring,
        registerIOSCall: start,
      });
      callingx.isCallTracked.mockReturnValue(false);
      const { call, nativeManager, asCaller } = setupCall(callingx);
      if (ring) {
        asCaller();
        // When the ringing flag changes, the installed effects dispatch the
        // early start. The result-aware join then waits on that native request.
        await call.setup();
      }

      const joining = call.join({ ring });
      await Promise.race([requested, joining]);
      expect(callingx.startCall).toHaveBeenCalledTimes(ring ? 1 : 0);
      if (ring) {
        expect(callingx.startCall.mock.invocationCallOrder[0]).toBeLessThan(
          start.mock.invocationCallOrder[0]!,
        );
      }
      expect(start).toHaveBeenCalledTimes(1);
      expect(nativeManager.start).not.toHaveBeenCalled();
      expect(callingx.setDefaultAudioDeviceEndpointType).not.toHaveBeenCalled();

      release({ end: jest.fn() });
      await joining;
      expect(callingx.setDefaultAudioDeviceEndpointType).toHaveBeenCalledTimes(
        1,
      );
      expect(nativeManager.start).not.toHaveBeenCalled();
      callingx.isCallTracked.mockReturnValue(true);
      await call.leave({ reject: false });
      expect(nativeManager.stop).not.toHaveBeenCalled();
    },
  );

  it.each(['absent', 'disabled', 'legacy'] as const)(
    'joins an ongoing call with %s integration',
    async (scenario) => {
      const callingx =
        scenario === 'absent'
          ? undefined
          : makeCallingx({
              isOngoingCallsEnabled: scenario === 'legacy',
              isCallTracked: undefined,
            });
      const { call, nativeManager } = setupCall(callingx);

      await call.join();

      const usesLegacy = scenario === 'legacy';
      if (callingx) {
        expect(callingx.startCall).toHaveBeenCalledTimes(usesLegacy ? 1 : 0);
        expect(
          callingx.setDefaultAudioDeviceEndpointType,
        ).toHaveBeenCalledTimes(usesLegacy ? 1 : 0);
      }
      expect(nativeManager.start).toHaveBeenCalledTimes(usesLegacy ? 0 : 1);
      await call.leave();
      expect(nativeManager.stop).toHaveBeenCalledTimes(usesLegacy ? 0 : 1);
    },
  );

  it.each([
    { incoming: true, accepted: true },
    { incoming: false, accepted: true },
    { incoming: false, accepted: false },
  ])(
    'cancels a pending registration without ending a replacement (incoming=$incoming, accepted=$accepted)',
    async ({ incoming, accepted }) => {
      const answer = jest.fn();
      const end = jest.fn();
      const original = { answer, end };
      const { request, requested, release } = pendingRequest<
        typeof original | null
      >();
      const callingx = makeCallingx({
        isOngoingCallsEnabled: true,
        registerIOSCall: request,
        isCallTracked: jest.fn().mockReturnValue(false),
      });
      const { call, nativeManager, dispose, fallbacks } = setupCall(callingx);
      const joining = call.join({ ring: incoming });
      await Promise.race([requested, joining]);
      await call.leave({ reject: false });
      // The observer missed the display. Before the old promise resumes,
      // the same cid may already identify another registration.
      release(accepted ? original : null);
      callingx.isCallTracked.mockReturnValue(!incoming);
      await expect(joining).resolves.toBeUndefined();
      expect(answer).not.toHaveBeenCalled();
      expect(end.mock.calls).toEqual(accepted ? [['canceled']] : []);
      expect(callingx.endCallWithReason).not.toHaveBeenCalled();
      expect(nativeManager.start).not.toHaveBeenCalled();
      expect(nativeManager.stop).not.toHaveBeenCalled();
      expect(dispose).toHaveBeenCalledTimes(1);
      expect(fallbacks()).toEqual([]);
    },
  );

  it('closes a cancelled start before a replacement can reuse its pending UUID', async () => {
    const first = pendingRequest<{ end: jest.Mock }>();
    const endFirst = jest.fn();
    const endNext = jest.fn();
    // Native coalesces starts for the same cid until the first registration ends.
    const registerIOSCall = jest.fn(() =>
      endFirst.mock.calls.length
        ? Promise.resolve({ end: endNext })
        : first.request(),
    );
    const callingx = makeCallingx({
      isOngoingCallsEnabled: true,
      registerIOSCall,
    });
    const { call, client, nativeManager } = setupCall(callingx);
    const joining = call.join();
    await first.requested;
    await call.leave();

    const next = client.call(call.type, call.id);
    prepareMedia(next);
    const rejoining = next.join();
    expect(registerIOSCall).toHaveBeenCalledTimes(1);
    first.release({ end: endFirst });
    await Promise.all([joining, rejoining]);

    expect(endFirst.mock.calls).toEqual([['canceled']]);
    expect(registerIOSCall).toHaveBeenCalledTimes(2);
    expect(nativeManager.start).not.toHaveBeenCalled();
    expect(endNext).not.toHaveBeenCalled();
    await next.leave();
    expect(endNext.mock.calls).toEqual([['local']]);
  });

  it('skips a cancelled queued join without blocking a different cid', async () => {
    const first = pendingRequest<{ end: jest.Mock }>();
    const end = jest.fn();
    const registerIOSCall = jest
      .fn()
      .mockImplementationOnce(first.request)
      .mockResolvedValue({ end });
    const callingx = makeCallingx({
      isOngoingCallsEnabled: true,
      registerIOSCall,
    });
    const { call, client } = setupCall(callingx);
    const joining = call.join();
    await first.requested;

    const queued = client.call(call.type, call.id);
    const waiting = queued.join();
    await queued.leave();
    await call.leave();
    const other = client.call(call.type, 'other');
    prepareMedia(other);
    await other.join();
    expect(registerIOSCall.mock.calls.map(([cid]) => cid)).toEqual([
      call.cid,
      other.cid,
    ]);

    const endFirst = jest.fn();
    first.release({ end: endFirst });
    await Promise.all([joining, waiting]);
    expect(endFirst.mock.calls).toEqual([['canceled']]);
    expect(registerIOSCall).toHaveBeenCalledTimes(2);
    expect(callingx.endCallWithReason).not.toHaveBeenCalled();
    expect(end).not.toHaveBeenCalled();
    await other.leave();
  });

  it('leaves a replacement untouched after a rejected outgoing registration', async () => {
    const callingx = makeCallingx({
      isOngoingCallsEnabled: true,
      registerIOSCall: jest.fn().mockResolvedValue(null),
    });
    const { call, nativeManager } = setupCall(callingx);
    await call.join();
    expect(nativeManager.start).toHaveBeenCalledTimes(1);
    callingx.isCallTracked.mockReturnValue(true);
    await call.leave();
    expect(callingx.endCallWithReason).not.toHaveBeenCalled();
  });

  it('selects a fresh audio owner when the same Call joins again', async () => {
    const end = jest.fn();
    const registerIOSCall = jest
      .fn()
      .mockResolvedValueOnce({ end })
      .mockResolvedValueOnce(null);
    const callingx = makeCallingx({
      isOngoingCallsEnabled: true,
      isCallTracked: jest.fn().mockReturnValue(false),
      registerIOSCall,
    });
    const { call, nativeManager, setupMedia, dispose, fallbacks } =
      setupCall(callingx);
    await call.join();
    await call.leave();
    expect(end).toHaveBeenCalledTimes(1);
    expect(nativeManager.start).not.toHaveBeenCalled();
    expect(nativeManager.stop).not.toHaveBeenCalled();
    expect(fallbacks()).toEqual([]);

    setupMedia();
    await call.join();
    expect(nativeManager.start).toHaveBeenCalledTimes(1);
    expect(fallbacks()).toEqual([{ reason: 'startRejected' }]);
    await call.leave();

    expect(registerIOSCall).toHaveBeenCalledTimes(2);
    expect(end).toHaveBeenCalledTimes(1);
    expect(callingx.setDefaultAudioDeviceEndpointType).toHaveBeenCalledTimes(1);
    expect(nativeManager.stop).toHaveBeenCalledTimes(1);
    expect(dispose).toHaveBeenCalledTimes(2);
    expect(fallbacks()).toEqual([]);
  });
});
