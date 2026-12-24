/**
 * Tests for stereo playback (`enableStereo`): on by default for a listener, off by
 * default for a communicator, and the switch during the call through
 * `callManager.enableStereo()`. The voice filters of the call's media factory are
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
  chooseAudioDeviceEndpoint: jest.fn(),
  setForceSpeakerphoneOn: jest.fn(),
  getAudioDeviceStatus: jest.fn().mockResolvedValue({
    devices: [],
    currentEndpointType: 'Unknown',
  }),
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
      { audioRole: 'listener', enableStereo: true },
      true,
    ],
    [
      'a listener that turned stereo off does not get it',
      { audioRole: 'listener', enableStereo: false },
      false,
    ],
    [
      'a communicator has stereo playback off by default',
      { audioRole: 'communicator' },
      false,
    ],
    [
      'a communicator that asked for stereo has the choice sent to native code',
      { audioRole: 'communicator', enableStereo: true },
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
      { audioRole: 'listener', enableStereo: undefined },
      true,
    ],
    [
      'stays off for a listener that turned it off',
      { audioRole: 'listener', enableStereo: false },
      false,
    ],
    [
      'stays on for a communicator that turned it on',
      { audioRole: 'communicator', enableStereo: true },
      true,
    ],
  ] as const)('%s', (_, config, stereo) => {
    const { publicCallManager } = loadCallManagers(makeNativeManager());

    publicCallManager.start(config);

    expect(publicCallManager.getStoredConfig()?.enableStereo).toBe(stereo);
  });
});

describe('callManager.enableStereo', () => {
  it('turns stereo off and on again during a listener call', () => {
    const nativeManager = makeNativeManager();
    const { publicCallManager } = loadCallManagers(nativeManager);
    publicCallManager.start({ audioRole: 'listener' });

    publicCallManager.enableStereo(false);
    publicCallManager.enableStereo(true);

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

    publicCallManager.enableStereo(false);
    nativeManager.setEnableStereoAudioOutput.mockClear();
    internalCallManager.start(startParams);

    expect(publicCallManager.getStoredConfig()).toEqual({
      audioRole: 'listener',
      enableStereo: false,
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

    publicCallManager.enableStereo(true);

    expect(nativeManager.setEnableStereoAudioOutput).toHaveBeenCalledWith(true);
    expect(publicCallManager.getStoredConfig()).toEqual({
      audioRole: 'communicator',
      deviceEndpointType: 'earpiece',
      enableStereo: true,
    });
  });

  it('does nothing when callManager.start() was not called', async () => {
    const nativeManager = makeNativeManager();
    const { publicCallManager } = loadCallManagers(nativeManager);

    expect(await publicCallManager.enableStereo(true)).toEqual({
      success: false,
      message: 'enableStereo: ignored, call callManager.start() first',
    });

    expect(nativeManager.setEnableStereoAudioOutput).not.toHaveBeenCalled();
    expect(publicCallManager.getStoredConfig()).toBeUndefined();
  });
});

describe('the result of picking an endpoint or stereo', () => {
  const speaker = { id: '1', name: 'Speaker', type: 'Speaker' };
  const earpiece = { id: '2', name: 'Earpiece', type: 'Earpiece' };
  const headset = { id: '3', name: 'WH-1000XM5', type: 'Bluetooth Device' };
  const success = { success: true };
  const playsOnHeadset = (endpoint: string) => ({
    success: false,
    message:
      `The selected endpoint (${endpoint}) cannot be used for audio playback while a Bluetooth headset is connected and stereo playback is on. ` +
      `The sound plays on the headset, but the microphone has moved to the phone.`,
  });

  const setup = ({
    current = 'Speaker',
    devices = [speaker, earpiece, headset],
    config = { audioRole: 'communicator', enableStereo: true },
  }: {
    current?: string;
    devices?: (typeof speaker)[];
    config?: import('../../src/modules/call-manager/types').StreamInCallManagerConfig;
  } = {}) => {
    const nativeManager = makeNativeManager();
    nativeManager.getAudioDeviceStatus.mockResolvedValue({
      devices,
      currentEndpointType: current,
    });
    const { publicCallManager } = loadCallManagers(nativeManager);
    publicCallManager.start(config);
    return { publicCallManager, nativeManager };
  };

  it('says that the headset keeps playing when the earpiece is picked', async () => {
    const { publicCallManager, nativeManager } = setup();

    expect(await publicCallManager.audioDevices.select(earpiece.id)).toEqual(
      playsOnHeadset('Earpiece'),
    );
    // still sent: the microphone does move to the phone
    expect(nativeManager.chooseAudioDeviceEndpoint).toHaveBeenCalledWith(
      earpiece.id,
    );
  });

  it('says that the headset keeps playing when the speaker is forced on', async () => {
    const { publicCallManager } = setup();

    expect(
      await publicCallManager.speaker.setForceSpeakerphoneOn(true),
    ).toEqual(playsOnHeadset('Speaker'));
  });

  it('says that the headset takes over when stereo is turned on with the speaker selected', async () => {
    const { publicCallManager } = setup({
      config: { audioRole: 'communicator' },
    });

    expect(await publicCallManager.enableStereo(true)).toEqual(
      playsOnHeadset('Speaker'),
    );
  });

  it('is a success when the headset is the selected endpoint', async () => {
    const { publicCallManager } = setup({ current: 'Bluetooth Device' });

    expect(await publicCallManager.audioDevices.select(headset.id)).toEqual(
      success,
    );
    expect(await publicCallManager.enableStereo(true)).toEqual(success);
  });

  it('is a success with stereo off', async () => {
    const { publicCallManager } = setup();

    expect(await publicCallManager.enableStereo(false)).toEqual(success);
    expect(await publicCallManager.audioDevices.select(speaker.id)).toEqual(
      success,
    );
  });

  it('is a success without a Bluetooth headset', async () => {
    const { publicCallManager } = setup({ devices: [speaker, earpiece] });

    expect(await publicCallManager.audioDevices.select(speaker.id)).toEqual(
      success,
    );
    expect(await publicCallManager.enableStereo(true)).toEqual(success);
  });

  it('is a success for a stereo listener, where Android picks the output', async () => {
    const { publicCallManager } = setup({ config: { audioRole: 'listener' } });

    expect(await publicCallManager.enableStereo(true)).toEqual(success);
  });

  it('carries the reason, without rejecting, when the native call throws', async () => {
    const { publicCallManager, nativeManager } = setup();
    const throws = () => {
      throw new Error('native');
    };
    nativeManager.chooseAudioDeviceEndpoint.mockImplementation(throws);
    nativeManager.setForceSpeakerphoneOn.mockImplementation(throws);
    nativeManager.setEnableStereoAudioOutput.mockImplementation(throws);

    const results = [
      await publicCallManager.audioDevices.select(speaker.id),
      await publicCallManager.speaker.setForceSpeakerphoneOn(true),
      await publicCallManager.enableStereo(true),
    ];

    expect(results).toEqual([
      { success: false, message: 'chooseAudioDeviceEndpoint failed' },
      { success: false, message: 'setForceSpeakerphoneOn(true) failed' },
      { success: false, message: 'enableStereo failed' },
    ]);
  });

  it('is still a success when only the device status cannot be read', async () => {
    const { publicCallManager, nativeManager } = setup();
    nativeManager.getAudioDeviceStatus.mockRejectedValue(new Error('native'));

    expect(await publicCallManager.audioDevices.select(speaker.id)).toEqual(
      success,
    );
  });
});

describe('musicMode given to callManager.start()', () => {
  it('is what the join reads for a communicator, until the call ends', () => {
    const { publicCallManager, internalCallManager } =
      loadCallManagers(makeNativeManager());
    expect(internalCallManager.getMusicMode?.()).toBeUndefined();

    publicCallManager.start({
      audioRole: 'communicator',
      musicMode: true,
      enableStereo: true,
    });
    publicCallManager.enableStereo(false);
    expect(internalCallManager.getMusicMode?.()).toBe(true);

    internalCallManager.stop({
      isRingingTypeCall: false,
      shouldStopCallManager: true,
    });
    expect(internalCallManager.getMusicMode?.()).toBeUndefined();
  });

  it('is not sent for a listener', () => {
    const { publicCallManager, internalCallManager } =
      loadCallManagers(makeNativeManager());

    publicCallManager.start({ audioRole: 'listener' });

    expect(internalCallManager.getMusicMode?.()).toBeUndefined();
  });
});

export {};
