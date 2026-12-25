/**
 * Tests for the microphone music mode on the internal call manager hook
 * (`globalThis.streamRNVideoSDK.callManager`): the profile sent when the call
 * starts its audio, and the mid-call switch.
 */

const makeNativeManager = () => ({
  setTelecomManagedMode: jest.fn(),
  setAudioRole: jest.fn(),
  setDefaultAudioDeviceEndpointType: jest.fn(),
  setEnableStereoAudioOutput: jest.fn(),
  setMicrophoneMusicMode: jest.fn().mockResolvedValue(undefined),
  start: jest.fn(),
  stop: jest.fn(),
  stopSound: jest.fn(),
});

/** Registers the SDK globals with the given platform and mocked native modules. */
const loadCallManagerHook = ({
  os,
  nativeManager,
  callTrackedByTelecom = false,
}: {
  os: 'android' | 'ios';
  nativeManager: ReturnType<typeof makeNativeManager>;
  callTrackedByTelecom?: boolean;
}) => {
  let hook!: NonNullable<typeof globalThis.streamRNVideoSDK>['callManager'];
  jest.isolateModules(() => {
    jest.doMock('react-native', () => ({
      Platform: { OS: os, select: (o: any) => o[os] },
      PermissionsAndroid: { PERMISSIONS: {} },
    }));
    jest.doMock('../../src/native/NativeStreamInCallManager', () => ({
      __esModule: true,
      default: nativeManager,
    }));
    jest.doMock('../../src/utils/push/libs/callingx', () => ({
      getCallingxLibIfAvailable: () => ({
        isSetup: true,
        isTelecomBacked: true,
        isOngoingCallsEnabled: false,
        isCallTracked: () => callTrackedByTelecom,
        setDefaultAudioDeviceEndpointType: jest.fn(),
      }),
    }));
    jest.doMock('../../src/utils/internal/callingx/callingx', () => ({
      endCallingxCall: jest.fn(),
      registerOutgoingCall: jest.fn(),
      joinCallingxCall: jest.fn(),
    }));
    jest.doMock('../../src/utils/internal/registerMediaEngine', () => ({
      registerCallMediaEngine: jest.fn(),
    }));
    const {
      registerSDKGlobals,
    } = require('../../src/utils/internal/registerSDKGlobals');
    delete (globalThis as { streamRNVideoSDK?: unknown }).streamRNVideoSDK;
    registerSDKGlobals();
    hook = globalThis.streamRNVideoSDK!.callManager;
  });
  return hook;
};

const startParams = {
  isRingingTypeCall: false,
  cid: 'livestream:1',
  defaultDevice: 'speaker' as const,
};

describe('call manager microphone music mode', () => {
  afterEach(() => {
    jest.resetModules();
    delete (globalThis as { streamRNVideoSDK?: unknown }).streamRNVideoSDK;
  });

  it('sends the music profile to native code before start() on Android', () => {
    const nativeManager = makeNativeManager();
    const hook = loadCallManagerHook({ os: 'android', nativeManager });

    hook.start({ ...startParams, musicMode: true });

    expect(nativeManager.setMicrophoneMusicMode).toHaveBeenCalledWith(true);
    expect(
      nativeManager.setMicrophoneMusicMode.mock.invocationCallOrder[0],
    ).toBeLessThan(nativeManager.start.mock.invocationCallOrder[0]!);
  });

  it('sends voice at start too, so an old music request is replaced', () => {
    const nativeManager = makeNativeManager();
    const hook = loadCallManagerHook({ os: 'android', nativeManager });

    hook.start(startParams);

    expect(nativeManager.setMicrophoneMusicMode).toHaveBeenCalledWith(false);
  });

  it('still starts the call audio when the switch at start fails', async () => {
    const nativeManager = makeNativeManager();
    nativeManager.setMicrophoneMusicMode.mockRejectedValueOnce(
      new Error('no audio module'),
    );
    const hook = loadCallManagerHook({ os: 'android', nativeManager });

    hook.start({ ...startParams, musicMode: true });
    await Promise.resolve();

    expect(nativeManager.start).toHaveBeenCalledTimes(1);
  });

  it('does not send the profile on iOS', () => {
    const nativeManager = makeNativeManager();
    const hook = loadCallManagerHook({ os: 'ios', nativeManager });

    hook.start({ ...startParams, musicMode: true });

    expect(nativeManager.setMicrophoneMusicMode).not.toHaveBeenCalled();
  });

  it('switches mid-call through native code on Android', async () => {
    const nativeManager = makeNativeManager();
    const hook = loadCallManagerHook({ os: 'android', nativeManager });

    await hook.setMicrophoneMusicMode!(true);

    expect(nativeManager.setMicrophoneMusicMode).toHaveBeenCalledWith(true);
  });

  it('cannot switch mid-call on iOS', () => {
    const hook = loadCallManagerHook({
      os: 'ios',
      nativeManager: makeNativeManager(),
    });

    expect(hook.setMicrophoneMusicMode).toBeUndefined();
  });

  it('cannot switch mid-call when Telecom manages the call', () => {
    const managed = loadCallManagerHook({
      os: 'android',
      nativeManager: makeNativeManager(),
      callTrackedByTelecom: true,
    });
    expect(managed.canSwitchMicrophoneMusicMode!('livestream:1')).toBe(false);

    jest.resetModules();
    const own = loadCallManagerHook({
      os: 'android',
      nativeManager: makeNativeManager(),
    });
    expect(own.canSwitchMicrophoneMusicMode!('livestream:1')).toBe(true);
  });
});

export {};
