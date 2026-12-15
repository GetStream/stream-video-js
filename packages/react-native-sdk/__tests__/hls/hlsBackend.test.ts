import { getHlsVideoBackend } from '../../src/modules/hls/hlsBackend';
import {
  getExpoVideoLib,
  getReactNativeVideoLib,
} from '../../src/utils/internal/optionallibs';

jest.mock('../../src/utils/internal/optionallibs', () => ({
  getReactNativeVideoLib: jest.fn(),
  getExpoVideoLib: jest.fn(),
}));

const installed = ({ rnVideo = false, expoVideo = false }) => {
  jest
    .mocked(getReactNativeVideoLib)
    .mockReturnValue(rnVideo ? ({ default: () => null } as any) : undefined);
  jest
    .mocked(getExpoVideoLib)
    .mockReturnValue(
      expoVideo ? ({ createVideoPlayer: () => null } as any) : undefined,
    );
};

describe('getHlsVideoBackend', () => {
  it('is undefined without a video library', () => {
    installed({});
    expect(getHlsVideoBackend()).toBeUndefined();
    expect(getHlsVideoBackend('expo-video')).toBeUndefined();
  });

  it('uses the one installed', () => {
    installed({ expoVideo: true });
    expect(getHlsVideoBackend()).toBe('expo-video');
    expect(getHlsVideoBackend('react-native-video')).toBe('expo-video');

    installed({ rnVideo: true });
    expect(getHlsVideoBackend()).toBe('react-native-video');
    expect(getHlsVideoBackend('expo-video')).toBe('react-native-video');
  });

  it('prefers react-native-video when both are installed, unless asked', () => {
    installed({ rnVideo: true, expoVideo: true });
    expect(getHlsVideoBackend()).toBe('react-native-video');
    expect(getHlsVideoBackend('expo-video')).toBe('expo-video');
  });
});
