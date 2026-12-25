import {
  getExpoVideoLib,
  getReactNativeVideoLib,
} from '../../utils/internal/optionallibs';

/** The video library that plays the call's HLS stream. */
export type HlsVideoBackend = 'react-native-video' | 'expo-video';

const isInstalled = (backend: HlsVideoBackend) =>
  backend === 'react-native-video'
    ? !!getReactNativeVideoLib()?.default
    : !!getExpoVideoLib()?.createVideoPlayer;

/**
 * The installed video library that plays HLS: `preferred` when it is
 * installed, otherwise `react-native-video`, then `expo-video`.
 *
 * @internal
 */
export const getHlsVideoBackend = (
  preferred?: HlsVideoBackend,
): HlsVideoBackend | undefined => {
  if (preferred && isInstalled(preferred)) return preferred;
  if (isInstalled('react-native-video')) return 'react-native-video';
  if (isInstalled('expo-video')) return 'expo-video';
  return undefined;
};
