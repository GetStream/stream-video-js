/**
 * Verifies the FCM-service conflict warning in `initAndroidPushToken`.
 *
 * When another `FirebaseMessagingService` will receive FCM token updates instead of Stream's, the
 * SDK logs a banner warning on a dedicated `StreamVideoSetup` logger scope — so it stands out from
 * routine SDK logs and an integrator can filter to just these setup messages. These tests drive the
 * JS path with a fake callingx module and assert on that warning: the scope used, the message, and
 * that it only fires when there is a real conflict.
 */

const SETUP_SCOPE = 'StreamVideoSetup';

const PUSH_CONFIG = { android: { pushProviderName: 'firebase' } };

const makeClient = () => ({
  streamClient: { _user: { id: 'user-1' }, anonymous: false },
  addDevice: jest.fn().mockResolvedValue(undefined),
  removeDevice: jest.fn().mockResolvedValue(undefined),
});

type FakeLogger = {
  debug: jest.Mock;
  info: jest.Mock;
  warn: jest.Mock;
  error: jest.Mock;
};

/**
 * Loads `initAndroidPushToken` with a fake callingx whose `getConflictingFcmServiceName` resolves
 * to `conflictingService` (an empty string means "no conflict, Stream's own service wins"). Hands
 * back one fake logger per scope, so a test can check which scope the warning was logged on.
 */
const setup = (conflictingService: string) => {
  const loggers: Record<string, FakeLogger> = {};
  const getLogger = jest.fn((scope: string) => {
    loggers[scope] ??= {
      debug: jest.fn(),
      info: jest.fn(),
      warn: jest.fn(),
      error: jest.fn(),
    };
    return loggers[scope];
  });
  const callingx = {
    addEventListener: jest.fn(() => ({ remove: jest.fn() })),
    getConflictingFcmServiceName: jest
      .fn()
      .mockResolvedValue(conflictingService),
    getFcmToken: jest.fn().mockResolvedValue('fcm-token-xyz'),
  };

  let initAndroidPushToken!: typeof import('../../src/utils/push/android').initAndroidPushToken;
  jest.isolateModules(() => {
    jest.doMock('react-native', () => ({
      Platform: { OS: 'android' },
      AppState: { addEventListener: jest.fn(() => ({ remove: jest.fn() })) },
    }));
    jest.doMock('@stream-io/video-client', () => ({
      StreamVideoClient: class {},
      videoLoggerSystem: { getLogger },
    }));
    jest.doMock('../../src/utils/push/libs', () => ({
      getCallingxLibIfAvailable: () => callingx,
    }));
    jest.doMock('../../src/utils/internal/pushLogoutCallback', () => ({
      setPushLogoutCallback: jest.fn(),
    }));
    initAndroidPushToken =
      require('../../src/utils/push/android').initAndroidPushToken;
  });

  return { initAndroidPushToken, loggers, getLogger, callingx };
};

describe('initAndroidPushToken — FCM service conflict warning', () => {
  afterEach(() => {
    jest.resetModules();
  });

  it('warns on the StreamVideoSetup scope when another FirebaseMessagingService will receive the token updates', async () => {
    const conflicting = 'com.example.app.AppFirebaseMessagingService';
    const { initAndroidPushToken, loggers, getLogger, callingx } =
      setup(conflicting);

    await initAndroidPushToken(
      makeClient() as never,
      PUSH_CONFIG as never,
      () => {},
    );

    expect(callingx.getConflictingFcmServiceName).toHaveBeenCalledTimes(1);
    // It uses a dedicated scope so integrators can filter to just these setup messages.
    expect(getLogger).toHaveBeenCalledWith(SETUP_SCOPE);

    const setupLogger = loggers[SETUP_SCOPE];
    expect(setupLogger).toBeDefined();
    expect(setupLogger!.warn).toHaveBeenCalledTimes(1);

    const message = setupLogger!.warn.mock.calls[0][0] as string;
    expect(message).toContain(conflicting);
    expect(message).toContain('forwardNewToken');
    expect(message).toContain('STREAM VIDEO — PUSH SETUP NEEDS ATTENTION');
    // Tells a correctly-wired integrator they can disregard it.
    expect(message).toContain('ignore this warning');

    // Show exactly what the integrator sees.

    console.log(`\n[JS ${SETUP_SCOPE}.warn]${message}\n`);
  });

  it('stays silent when Stream’s own service receives the token updates (no conflict)', async () => {
    const { initAndroidPushToken, getLogger } = setup('');

    await initAndroidPushToken(
      makeClient() as never,
      PUSH_CONFIG as never,
      () => {},
    );

    // No conflict means the setup scope is never even created.
    expect(getLogger).not.toHaveBeenCalledWith(SETUP_SCOPE);
  });

  it('still registers the initial token when the conflict check throws (older callingx without the method)', async () => {
    const { initAndroidPushToken, callingx, getLogger } = setup('');
    // An older callingx has no getConflictingFcmServiceName, so calling it throws a TypeError; the
    // native call can also reject. Either way the diagnostic must not block token registration.
    callingx.getConflictingFcmServiceName = jest
      .fn()
      .mockRejectedValue(
        new TypeError('getConflictingFcmServiceName is not a function'),
      );
    const client = makeClient();

    await initAndroidPushToken(client as never, PUSH_CONFIG as never, () => {});

    // The initial token still goes to Stream — the whole point of the fix.
    expect(callingx.getFcmToken).toHaveBeenCalledTimes(1);
    expect(client.addDevice).toHaveBeenCalledWith({
      id: 'fcm-token-xyz',
      push_provider: 'firebase',
      push_provider_name: 'firebase',
    });
    // The failed diagnostic stays quiet: no banner on the setup scope.
    expect(getLogger).not.toHaveBeenCalledWith(SETUP_SCOPE);
  });
});

export {};
