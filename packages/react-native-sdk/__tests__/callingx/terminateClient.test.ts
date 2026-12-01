const nativeModule = {
  terminateClient: jest.fn<Promise<void>, []>().mockResolvedValue(undefined),
  startBackgroundTask: jest
    .fn<Promise<void>, []>()
    .mockResolvedValue(undefined),
  startCall: jest.fn<Promise<void>, []>().mockResolvedValue(undefined),
};
const platform = { OS: 'android' };
const load = () =>
  (
    require('../../../react-native-callingx/src') as typeof import('@stream-io/react-native-callingx')
  ).CallingxModule;

beforeEach(() => {
  jest.resetModules();
  jest.clearAllMocks();
  platform.OS = 'android';
  jest.doMock('react-native', () => ({
    Platform: platform,
    NativeModules: { Callingx: nativeModule },
    TurboModuleRegistry: { getEnforcing: () => nativeModule },
  }));
});

afterEach(() => {
  jest.useRealTimers();
});

describe('Callingx client termination', () => {
  it('shares shutdown, blocks registrations, and permits calls after cleanup', async () => {
    let finish!: () => void;
    nativeModule.terminateClient.mockImplementationOnce(
      () =>
        new Promise<void>((resolve) => {
          finish = resolve;
        }),
    );
    const module = load();
    const first = module.terminateClient();
    expect(module.terminateClient()).toBe(first);
    await expect(
      module.startCall('call-1', '+1', 'Alice', true),
    ).rejects.toThrow('terminating');
    await expect(
      module.displayIncomingCall('call-2', '+2', 'Bob', true),
    ).rejects.toThrow('terminating');
    await module.acquireBackgroundTask('new-owner');
    expect(nativeModule.startBackgroundTask).not.toHaveBeenCalled();
    expect(nativeModule.terminateClient).toHaveBeenCalledTimes(1);
    finish();
    await first;
    await module.acquireBackgroundTask('next-session');
    await module.startCall('call-3', '+3', 'Alice', true);
    expect(nativeModule.startBackgroundTask).toHaveBeenCalledTimes(1);
    expect(nativeModule.startCall).toHaveBeenCalledTimes(1);
  });

  it('cancels a pending keep-alive stop and permits retry after native failure', async () => {
    jest.useFakeTimers();
    const module = load();
    await module.acquireBackgroundTask('owner');
    await module.releaseBackgroundTask('owner');
    expect(jest.getTimerCount()).toBe(1);
    nativeModule.terminateClient.mockRejectedValueOnce(
      new Error('shutdown failed'),
    );
    await expect(module.terminateClient()).rejects.toThrow('shutdown failed');
    expect(jest.getTimerCount()).toBe(0);
    await expect(module.terminateClient()).resolves.toBeUndefined();
  });

  it('keeps the next session’s owner when an earlier background task start fails', async () => {
    jest.useFakeTimers();
    let failStart!: (err: Error) => void;
    nativeModule.startBackgroundTask.mockImplementationOnce(
      () =>
        new Promise<void>((_, reject) => {
          failStart = reject;
        }),
    );
    const module = load();
    const starting = module.acquireBackgroundTask('owner');
    await module.terminateClient();
    await module.acquireBackgroundTask('owner');
    failStart(new Error('start failed'));
    await expect(starting).rejects.toThrow('start failed');
    await module.releaseBackgroundTask('owner');
    expect(jest.getTimerCount()).toBe(1);
  });

  it('preserves the iOS backend', async () => {
    platform.OS = 'ios';
    await load().terminateClient();
    expect(nativeModule.terminateClient).not.toHaveBeenCalled();
  });
});
