import { Platform } from 'react-native';
import { getCallMediaEngineProvider } from '@stream-io/video-client';
import { CallFactory } from '@stream-io/react-native-webrtc';
import { callManager } from '../../src/modules/call-manager';
import NativeManager from '../../src/native/NativeStreamInCallManager';
import { registerCallMediaEngine } from '../../src/utils/internal/registerMediaEngine';

jest.mock('@stream-io/react-native-webrtc', () => ({
  CallFactory: { create: jest.fn() },
}));
jest.mock('../../src/modules/call-manager', () => ({
  callManager: { getStoredConfig: jest.fn() },
}));

describe('call media engine microphone music mode', () => {
  const setMusicMode = jest.mocked(NativeManager.setMicrophoneMusicMode);
  const originalOS = Platform.OS;

  beforeEach(() => {
    jest.resetAllMocks();
    jest.mocked(CallFactory.create).mockImplementation(
      async () =>
        ({
          dispose: jest.fn().mockResolvedValue(true),
        }) as unknown as CallFactory,
    );
    setMusicMode.mockResolvedValue(undefined);
    Platform.OS = 'android';
    registerCallMediaEngine();
  });
  afterEach(() => {
    Platform.OS = originalOS;
  });

  it('reaches native code only when the mode changes', async () => {
    const engine = await getCallMediaEngineProvider()();
    await engine.setMicrophoneMusicMode!(false);
    expect(setMusicMode).not.toHaveBeenCalled();

    await engine.setMicrophoneMusicMode!(true);
    await engine.setMicrophoneMusicMode!(true);
    expect(setMusicMode).toHaveBeenCalledTimes(1);
    expect(setMusicMode).toHaveBeenLastCalledWith(true, true);

    await engine.setMicrophoneMusicMode!(false);
    expect(setMusicMode).toHaveBeenLastCalledWith(false, false);
  });

  it('keeps the hardware effects off in voice mode for the listener role', async () => {
    jest
      .mocked(callManager.getStoredConfig)
      .mockReturnValue({ audioRole: 'listener' });
    const engine = await getCallMediaEngineProvider()();
    await engine.setMicrophoneMusicMode!(true);
    await engine.setMicrophoneMusicMode!(false);
    expect(setMusicMode).toHaveBeenLastCalledWith(false, true);
  });

  it('retries a switch that native code refused', async () => {
    const engine = await getCallMediaEngineProvider()();
    setMusicMode.mockRejectedValueOnce(new Error('refused'));
    await expect(engine.setMicrophoneMusicMode!(true)).rejects.toThrow(
      'refused',
    );
    await engine.setMicrophoneMusicMode!(true);
    expect(setMusicMode).toHaveBeenCalledTimes(2);
  });

  it('cannot switch the capture on iOS', async () => {
    Platform.OS = 'ios';
    const engine = await getCallMediaEngineProvider()();
    expect(engine.setMicrophoneMusicMode).toBeUndefined();
  });
});
