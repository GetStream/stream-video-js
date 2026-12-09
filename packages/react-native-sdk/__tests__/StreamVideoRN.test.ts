/**
 * Tests for the app-level (process-wide) opt-out of the Android communication-mode keep-alive.
 * It is set once at app start and lands on the native module directly; the native field is
 * sticky for the process, so there is no join-time re-application.
 */

const makeInCallManager = () => ({
  setDisableCommunicationModeWorkaround: jest.fn(),
});

/** Load StreamVideoRN with the given platform + mocked native module. */
const loadStreamVideoRN = ({
  os,
  inCallManager,
}: {
  os: 'android' | 'ios';
  inCallManager: ReturnType<typeof makeInCallManager> | undefined;
}) => {
  let StreamVideoRN!: typeof import('../src/utils/StreamVideoRN').StreamVideoRN;
  jest.isolateModules(() => {
    jest.doMock('react-native', () => ({
      Platform: { OS: os, select: (o: any) => o[os] },
    }));
    jest.doMock('../src/native/NativeStreamInCallManager', () => ({
      __esModule: true,
      default: inCallManager,
    }));
    // keep the push/callingx runtime out of this test
    jest.doMock('../src/utils/push/setupIosVoipPushEvents', () => ({
      setupIosVoipPushEvents: jest.fn(),
    }));
    jest.doMock('../src/utils/push/setupAndroidPushEvents', () => ({
      setupAndroidPushEvents: jest.fn(),
    }));
    jest.doMock('../src/utils/push/setupCallingExpEvents', () => ({
      setupCallingExpEvents: jest.fn(),
    }));
    jest.doMock('../src/utils/push/libs/callingx', () => ({
      extractCallingExpOptions: jest.fn(),
      getCallingxLib: jest.fn(),
      getCallingxLibIfAvailable: jest.fn(),
    }));
    StreamVideoRN = require('../src/utils/StreamVideoRN').StreamVideoRN;
  });
  return StreamVideoRN;
};

describe('StreamVideoRN.setDisableCommunicationModeWorkaround', () => {
  afterEach(() => jest.resetModules());

  it('forwards true to the native module on Android', () => {
    const inCallManager = makeInCallManager();
    const StreamVideoRN = loadStreamVideoRN({ os: 'android', inCallManager });

    StreamVideoRN.setDisableCommunicationModeWorkaround(true);

    expect(
      inCallManager.setDisableCommunicationModeWorkaround,
    ).toHaveBeenCalledWith(true);
  });

  it('forwards false to the native module on Android', () => {
    const inCallManager = makeInCallManager();
    const StreamVideoRN = loadStreamVideoRN({ os: 'android', inCallManager });

    StreamVideoRN.setDisableCommunicationModeWorkaround(false);

    expect(
      inCallManager.setDisableCommunicationModeWorkaround,
    ).toHaveBeenCalledWith(false);
  });

  it('is a no-op on iOS', () => {
    const inCallManager = makeInCallManager();
    const StreamVideoRN = loadStreamVideoRN({ os: 'ios', inCallManager });

    StreamVideoRN.setDisableCommunicationModeWorkaround(true);

    expect(
      inCallManager.setDisableCommunicationModeWorkaround,
    ).not.toHaveBeenCalled();
  });

  it('survives a native module that predates the method (version skew)', () => {
    const inCallManager = makeInCallManager();
    delete (inCallManager as Partial<typeof inCallManager>)
      .setDisableCommunicationModeWorkaround;
    const StreamVideoRN = loadStreamVideoRN({ os: 'android', inCallManager });

    expect(() =>
      StreamVideoRN.setDisableCommunicationModeWorkaround(true),
    ).not.toThrow();
  });
});

describe('StreamVideoRN call type overrides', () => {
  afterEach(() => jest.resetModules());

  const load = () => {
    let StreamVideoRN!: typeof import('../src/utils/StreamVideoRN').StreamVideoRN;
    let overrides!: typeof import('../src/utils/internal/callTypeOverrides');
    jest.isolateModules(() => {
      jest.doMock('react-native', () => ({
        Platform: { OS: 'android', select: (o: any) => o.android },
      }));
      jest.doMock('../src/utils/push/setupIosVoipPushEvents', () => ({
        setupIosVoipPushEvents: jest.fn(),
      }));
      jest.doMock('../src/utils/push/setupAndroidPushEvents', () => ({
        setupAndroidPushEvents: jest.fn(),
      }));
      jest.doMock('../src/utils/push/setupCallingExpEvents', () => ({
        setupCallingExpEvents: jest.fn(),
      }));
      jest.doMock('../src/utils/push/libs/callingx', () => ({
        extractCallingExpOptions: jest.fn(),
        getCallingxLib: () => ({ setup: jest.fn() }),
        getCallingxLibIfAvailable: jest.fn(),
      }));
      StreamVideoRN = require('../src/utils/StreamVideoRN').StreamVideoRN;
      overrides = require('../src/utils/internal/callTypeOverrides');
    });
    return { StreamVideoRN, overrides };
  };

  it('reads the overrides passed to setPushConfig', () => {
    const { StreamVideoRN, overrides } = load();

    StreamVideoRN.setPushConfig({
      android: { enableOngoingCalls: true },
      callTypeOverrides: {
        livestream: { android: { enableOngoingCalls: false } },
      },
    } as any);

    expect(overrides.isOngoingCallsEnabledFor('livestream', true)).toBe(false);
    expect(overrides.isOngoingCallsEnabledFor('default', true)).toBe(true);
  });

  it('replaces them at runtime with updateCallTypeOverrides', () => {
    const { StreamVideoRN, overrides } = load();
    StreamVideoRN.setPushConfig({
      android: { enableOngoingCalls: true },
      callTypeOverrides: {
        livestream: { android: { enableOngoingCalls: false } },
      },
    } as any);

    StreamVideoRN.updateCallTypeOverrides({
      audio_room: { android: { enableOngoingCalls: false } },
    });

    expect(overrides.isOngoingCallsEnabledFor('livestream', true)).toBe(true);
    expect(overrides.isOngoingCallsEnabledFor('audio_room', true)).toBe(false);
    expect(StreamVideoRN.getConfig().push?.callTypeOverrides).toEqual({
      audio_room: { android: { enableOngoingCalls: false } },
    });
  });
});
