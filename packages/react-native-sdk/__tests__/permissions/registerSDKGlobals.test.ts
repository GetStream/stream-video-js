import { PermissionsAndroid, Platform } from 'react-native';
import NativeStreamVideoReactNative from '../../src/native/NativeStreamVideoReactNative';

jest.mock('../../src/utils/internal/registerMediaEngine', () => ({
  registerCallMediaEngine: jest.fn(),
}));

describe('registerSDKGlobals permissions', () => {
  beforeAll(() => {
    const { registerSDKGlobals } = jest.requireActual(
      '../../src/utils/internal/registerSDKGlobals',
    );
    globalThis.streamRNVideoSDK = undefined;
    registerSDKGlobals();
  });

  it('reads the native permission state', async () => {
    const { check, query } = globalThis.streamRNVideoSDK!.permissions;
    const nativeCheck = jest.mocked(
      NativeStreamVideoReactNative.checkPermission,
    );

    // iOS
    nativeCheck.mockResolvedValueOnce('denied');
    await expect(query!('microphone')).resolves.toBe('denied');
    nativeCheck.mockResolvedValueOnce('prompt');
    await expect(check('microphone')).resolves.toBe(false);

    // Android
    Platform.OS = 'android';
    jest.spyOn(PermissionsAndroid, 'check').mockResolvedValueOnce(false);
    await expect(query!('microphone')).resolves.toBe('prompt');
    Platform.OS = 'ios';
  });
});
