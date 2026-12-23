/**
 * Tests for stereo playback (`enableStereoAudioOutput`): on by default for a listener, off by
 * default for a communicator, and the switch during the call through
 * `callManager.setStereoAudioOutput()`. The voice filters of the call's media factory are
 * tested in `registerMediaEngine.test.ts`.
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

/** Loads the public and the internal call manager with a mocked native module. */
const loadCallManagers = (
  nativeManager: ReturnType<typeof makeNativeManager>,
) => {
  let publicCallManager!: import('../../src/modules/call-manager/CallManager').CallManager;
  let internalCallManager!: NonNullable<
    typeof globalThis.streamRNVideoSDK
  >['callManager'];
  jest.isolateModules(() => {
    jest.doMock('react-native', () => ({
      Platform: { OS: 'android', select: (o: any) => o.android },
      PermissionsAndroid: { PERMISSIONS: {} },
    }));
    jest.doMock('../../src/native/NativeStreamInCallManager', () => ({
      __esModule: true,
      default: nativeManager,
    }));
    jest.doMock('../../src/utils/push/libs/callingx', () => ({
      getCallingxLibIfAvailable: () => undefined,
    }));
    jest.doMock('../../src/utils/internal/callingx/callingx', () => ({
      endCallingxCall: jest.fn(),
      registerOutgoingCall: jest.fn(),
      joinCallingxCall: jest.fn(),
    }));
    jest.doMock('../../src/utils/internal/registerMediaEngine', () => ({
      registerCallMediaEngine: jest.fn(),
    }));
    publicCallManager = require('../../src/modules/call-manager').callManager;
    const {
      registerSDKGlobals,
    } = require('../../src/utils/internal/registerSDKGlobals');
    delete (globalThis as { streamRNVideoSDK?: unknown }).streamRNVideoSDK;
    registerSDKGlobals();
    internalCallManager = globalThis.streamRNVideoSDK!.callManager;
  });
  return { publicCallManager, internalCallManager };
};

const startParams = {
  isRingingTypeCall: false,
  cid: 'livestream:1',
  defaultDevice: 'speaker' as const,
};

afterEach(() => {
  jest.resetModules();
  delete (globalThis as { streamRNVideoSDK?: unknown }).streamRNVideoSDK;
});

describe('stereo playback when the call starts its audio', () => {
  it.each([
    [
      'a listener gets stereo playback by default',
      { audioRole: 'listener' },
      true,
    ],
    [
      'a listener that asked for stereo gets it',
      { audioRole: 'listener', enableStereoAudioOutput: true },
      true,
    ],
    [
      'a listener that turned stereo off does not get it',
      { audioRole: 'listener', enableStereoAudioOutput: false },
      false,
    ],
    [
      'a communicator has stereo playback off by default',
      { audioRole: 'communicator' },
      false,
    ],
    [
      'a communicator that asked for stereo has the choice sent to native code',
      { audioRole: 'communicator', enableStereoAudioOutput: true },
      true,
    ],
    ['a call with no config has stereo playback off', undefined, false],
  ] as const)('%s', (_, config, stereo) => {
    const nativeManager = makeNativeManager();
    const { publicCallManager, internalCallManager } =
      loadCallManagers(nativeManager);

    publicCallManager.start(config);
    internalCallManager.start(startParams);

    expect(nativeManager.setEnableStereoAudioOutput).toHaveBeenCalledWith(
      stereo,
    );
    // native code reads the setting when the call audio starts
    expect(
      nativeManager.setEnableStereoAudioOutput.mock.invocationCallOrder[0],
    ).toBeLessThan(nativeManager.start.mock.invocationCallOrder[0]!);
  });
});

describe('the stored stereo default', () => {
  it.each([
    ['is on for a listener', { audioRole: 'listener' }, true],
    ['is off for a communicator', { audioRole: 'communicator' }, false],
    [
      'is on for a listener that passes undefined',
      { audioRole: 'listener', enableStereoAudioOutput: undefined },
      true,
    ],
    [
      'stays off for a listener that turned it off',
      { audioRole: 'listener', enableStereoAudioOutput: false },
      false,
    ],
    [
      'stays on for a communicator that turned it on',
      { audioRole: 'communicator', enableStereoAudioOutput: true },
      true,
    ],
  ] as const)('%s', (_, config, stereo) => {
    const { publicCallManager } = loadCallManagers(makeNativeManager());

    publicCallManager.start(config);

    expect(publicCallManager.getStoredConfig()?.enableStereoAudioOutput).toBe(
      stereo,
    );
  });
});

describe('callManager.setStereoAudioOutput', () => {
  it('turns stereo off and on again during a listener call', () => {
    const nativeManager = makeNativeManager();
    const { publicCallManager } = loadCallManagers(nativeManager);
    publicCallManager.start({ audioRole: 'listener' });

    publicCallManager.setStereoAudioOutput(false);
    publicCallManager.setStereoAudioOutput(true);

    expect(nativeManager.setEnableStereoAudioOutput.mock.calls).toEqual([
      [false],
      [true],
    ]);
  });

  it('keeps the choice for a rejoin of the same call', () => {
    const nativeManager = makeNativeManager();
    const { publicCallManager, internalCallManager } =
      loadCallManagers(nativeManager);
    publicCallManager.start({ audioRole: 'listener' });

    publicCallManager.setStereoAudioOutput(false);
    nativeManager.setEnableStereoAudioOutput.mockClear();
    internalCallManager.start(startParams);

    expect(publicCallManager.getStoredConfig()).toEqual({
      audioRole: 'listener',
      enableStereoAudioOutput: false,
    });
    expect(nativeManager.setEnableStereoAudioOutput).toHaveBeenCalledWith(
      false,
    );
  });

  it('keeps the other settings of a communicator call', () => {
    const nativeManager = makeNativeManager();
    const { publicCallManager } = loadCallManagers(nativeManager);
    publicCallManager.start({
      audioRole: 'communicator',
      deviceEndpointType: 'earpiece',
    });

    publicCallManager.setStereoAudioOutput(true);

    expect(nativeManager.setEnableStereoAudioOutput).toHaveBeenCalledWith(true);
    expect(publicCallManager.getStoredConfig()).toEqual({
      audioRole: 'communicator',
      deviceEndpointType: 'earpiece',
      enableStereoAudioOutput: true,
    });
  });

  it('does nothing when callManager.start() was not called', () => {
    const nativeManager = makeNativeManager();
    const { publicCallManager } = loadCallManagers(nativeManager);

    publicCallManager.setStereoAudioOutput(true);

    expect(nativeManager.setEnableStereoAudioOutput).not.toHaveBeenCalled();
    expect(publicCallManager.getStoredConfig()).toBeUndefined();
  });
});

export {};
