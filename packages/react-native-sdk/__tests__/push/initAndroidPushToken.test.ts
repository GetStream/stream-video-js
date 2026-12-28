/**
 * `initAndroidPushToken` registers the FCM token with Stream when the user connects, and again
 * whenever the app returns to the foreground. The foreground check is what keeps the token in sync
 * when another FirebaseMessagingService receives `onNewToken` instead of Stream's.
 */

const PUSH_CONFIG = { android: { pushProviderName: 'firebase' } };

const deviceFor = (token: string) => ({
  id: token,
  push_provider: 'firebase',
  push_provider_name: 'firebase',
});

/** Lets the detached foreground sync run to completion. */
const flush = async () => {
  for (let i = 0; i < 8; i++) await Promise.resolve();
};

const setup = (initialToken = 'token-1') => {
  let appStateListener: ((state: string) => void) | undefined;
  const appStateSubscription = { remove: jest.fn() };
  const fcmSubscription = { remove: jest.fn() };
  const callingx = {
    addEventListener: jest.fn(() => fcmSubscription),
    getFcmToken: jest.fn().mockResolvedValue(initialToken),
  };
  const createClient = () => ({
    streamClient: { _user: { id: 'user-1' }, anonymous: false },
    addDevice: jest.fn().mockResolvedValue(undefined),
    removeDevice: jest.fn().mockResolvedValue(undefined),
  });
  const client = createClient();

  let initAndroidPushToken!: typeof import('../../src/utils/push/android').initAndroidPushToken;
  let StreamVideoRN!: typeof import('../../src/utils/StreamVideoRN').StreamVideoRN;
  jest.isolateModules(() => {
    jest.doMock('react-native', () => ({
      Platform: { OS: 'android' },
      AppState: {
        addEventListener: jest.fn(
          (_type: string, listener: (state: string) => void) => {
            appStateListener = listener;
            return appStateSubscription;
          },
        ),
      },
    }));
    jest.doMock('@stream-io/video-client', () => ({
      StreamVideoClient: class {},
      videoLoggerSystem: {
        getLogger: () => ({
          debug: jest.fn(),
          info: jest.fn(),
          warn: jest.fn(),
          error: jest.fn(),
        }),
      },
    }));
    jest.doMock('../../src/utils/push/libs', () => ({
      getCallingxLibIfAvailable: () => callingx,
    }));
    // StreamVideoRN is loaded for its real onPushLogout(); keep its native and push setup out.
    jest.doMock('../../src/native/NativeStreamInCallManager', () => ({
      __esModule: true,
      default: undefined,
    }));
    jest.doMock('../../src/utils/push/setupIosVoipPushEvents', () => ({
      setupIosVoipPushEvents: jest.fn(),
    }));
    jest.doMock('../../src/utils/push/setupAndroidPushEvents', () => ({
      setupAndroidPushEvents: jest.fn(),
    }));
    jest.doMock('../../src/utils/push/setupCallingExpEvents', () => ({
      setupCallingExpEvents: jest.fn(),
    }));
    jest.doMock('../../src/utils/push/libs/callingx', () => ({
      extractCallingExpOptions: jest.fn(),
      getCallingxLib: jest.fn(),
      getCallingxLibIfAvailable: jest.fn(),
    }));
    initAndroidPushToken =
      require('../../src/utils/push/android').initAndroidPushToken;
    StreamVideoRN = require('../../src/utils/StreamVideoRN').StreamVideoRN;
  });

  let unsubscribe = () => {};
  const init = (withClient = client) =>
    initAndroidPushToken(withClient as never, PUSH_CONFIG as never, (fn) => {
      unsubscribe = fn;
    });
  const setAppState = async (state: string) => {
    appStateListener?.(state);
    await flush();
  };

  return {
    init,
    setAppState,
    logout: () => StreamVideoRN.onPushLogout(),
    clearLogoutCallbacks: () => StreamVideoRN.clearPushLogoutCallbacks(),
    unsubscribe: () => unsubscribe(),
    callingx,
    client,
    createClient,
    appStateSubscription,
    fcmSubscription,
  };
};

describe('initAndroidPushToken — foreground token sync', () => {
  afterEach(() => {
    jest.resetModules();
  });

  it('registers the initial token when the user connects', async () => {
    const { init, client } = setup();

    await init();

    expect(client.addDevice).toHaveBeenCalledTimes(1);
    expect(client.addDevice).toHaveBeenCalledWith(deviceFor('token-1'));
  });

  it('reads the token again when the app returns to the foreground', async () => {
    const { init, setAppState, callingx } = setup();
    await init();

    await setAppState('background');
    expect(callingx.getFcmToken).toHaveBeenCalledTimes(1);

    await setAppState('active');
    expect(callingx.getFcmToken).toHaveBeenCalledTimes(2);
  });

  it('does not register the same token again', async () => {
    const { init, setAppState, client } = setup();
    await init();

    await setAppState('active');

    expect(client.addDevice).toHaveBeenCalledTimes(1);
  });

  it('registers a token that changed while the app was in the background', async () => {
    const { init, setAppState, callingx, client } = setup();
    await init();

    callingx.getFcmToken.mockResolvedValue('token-2');
    await setAppState('active');

    expect(client.addDevice).toHaveBeenCalledTimes(2);
    expect(client.addDevice).toHaveBeenLastCalledWith(deviceFor('token-2'));
  });

  it('retries a token whose registration failed', async () => {
    const { init, setAppState, client } = setup();
    client.addDevice.mockRejectedValueOnce(new Error('network'));

    await expect(init()).rejects.toThrow('network');
    await setAppState('active');

    expect(client.addDevice).toHaveBeenCalledTimes(2);
    expect(client.addDevice).toHaveBeenLastCalledWith(deviceFor('token-1'));
  });

  it('registers the token again after a logout that ran during its registration', async () => {
    const { init, logout, client } = setup();
    let resolveAddDevice!: () => void;
    client.addDevice.mockReturnValueOnce(
      new Promise<void>((resolve) => {
        resolveAddDevice = resolve;
      }),
    );

    const initialRegistration = init();
    await flush();
    await logout();
    resolveAddDevice();
    await initialRegistration;

    // The same user logs in again in the same JS process.
    await init();

    expect(client.removeDevice).toHaveBeenCalledWith({ id: 'token-1' });
    expect(client.addDevice).toHaveBeenCalledTimes(2);
    expect(client.addDevice).toHaveBeenLastCalledWith(deviceFor('token-1'));
  });

  it('recovers on the next foreground when the initial token read fails', async () => {
    const { init, setAppState, callingx, client } = setup();
    callingx.getFcmToken.mockRejectedValueOnce(
      new Error('SERVICE_NOT_AVAILABLE'),
    );

    await expect(init()).rejects.toThrow('SERVICE_NOT_AVAILABLE');
    expect(client.addDevice).not.toHaveBeenCalled();

    await setAppState('active');

    expect(client.addDevice).toHaveBeenCalledWith(deviceFor('token-1'));
  });

  it('runs one token read at a time', async () => {
    const { init, setAppState, callingx } = setup();
    await init();

    let resolveToken!: (token: string) => void;
    callingx.getFcmToken.mockReturnValueOnce(
      new Promise<string>((resolve) => {
        resolveToken = resolve;
      }),
    );
    await setAppState('active');
    await setAppState('active');
    expect(callingx.getFcmToken).toHaveBeenCalledTimes(2);

    resolveToken('token-1');
    await flush();
    await setAppState('active');
    expect(callingx.getFcmToken).toHaveBeenCalledTimes(3);
  });

  it('removes both listeners on unsubscribe', async () => {
    const { init, unsubscribe, appStateSubscription, fcmSubscription } =
      setup();
    await init();

    unsubscribe();

    expect(fcmSubscription.remove).toHaveBeenCalledTimes(1);
    expect(appStateSubscription.remove).toHaveBeenCalledTimes(1);
  });

  it('does not register the device again on foreground after push logout', async () => {
    const { init, setAppState, logout, client } = setup();
    await init();

    await logout();
    await setAppState('active');

    expect(client.removeDevice).toHaveBeenCalledWith({ id: 'token-1' });
    expect(client.addDevice).toHaveBeenCalledTimes(1);
  });

  it('does not register a rotated token after push logout', async () => {
    const { init, logout, callingx, client } = setup();
    await init();
    const onTokenRefresh = (
      callingx.addEventListener.mock.calls[0] as unknown[]
    )[1] as (e: { token: string }) => void;

    await logout();
    onTokenRefresh({ token: 'token-2' });
    await flush();

    expect(client.addDevice).toHaveBeenCalledTimes(1);
  });

  it('registers the token again on the next connect after push logout', async () => {
    const { init, logout, client } = setup();
    await init();

    await logout();
    await init();

    expect(client.addDevice).toHaveBeenCalledTimes(2);
    expect(client.addDevice).toHaveBeenLastCalledWith(deviceFor('token-1'));
  });

  it('does not register the device after a logout that ran before any token was read', async () => {
    const { init, setAppState, logout, callingx, client } = setup();
    callingx.getFcmToken.mockResolvedValueOnce('');
    await init();

    await logout();
    await setAppState('active');

    expect(client.addDevice).not.toHaveBeenCalled();
  });

  it('removes the device once after repeated failed registrations', async () => {
    const { init, setAppState, logout, client } = setup();
    client.addDevice.mockRejectedValue(new Error('network'));
    await expect(init()).rejects.toThrow('network');
    await setAppState('active');
    await setAppState('active');
    expect(client.addDevice).toHaveBeenCalledTimes(3);

    await logout();

    expect(client.removeDevice).toHaveBeenCalledTimes(1);
  });

  it('queues the logout again after the logout callbacks were cleared', async () => {
    const { init, logout, clearLogoutCallbacks, client } = setup();
    client.addDevice.mockRejectedValueOnce(new Error('network'));
    await expect(init()).rejects.toThrow('network');

    clearLogoutCallbacks();
    await init();
    await logout();

    expect(client.removeDevice).toHaveBeenCalledWith({ id: 'token-1' });
  });

  it('removes the device through the latest client queued for the same user and token', async () => {
    const { init, logout, client, createClient } = setup();
    client.addDevice.mockRejectedValueOnce(new Error('network'));
    await expect(init()).rejects.toThrow('network');

    const newClient = createClient();
    await init(newClient);
    await logout();

    expect(newClient.removeDevice).toHaveBeenCalledTimes(1);
    expect(newClient.removeDevice).toHaveBeenCalledWith({ id: 'token-1' });
    expect(client.removeDevice).not.toHaveBeenCalled();
  });
});

export {};
