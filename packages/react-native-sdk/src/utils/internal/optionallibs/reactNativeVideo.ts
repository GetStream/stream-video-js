export type ReactNativeVideoType = typeof import('react-native-video');

let reactNativeVideo: ReactNativeVideoType | undefined;

try {
  reactNativeVideo = require('react-native-video');
} catch {}

export const getReactNativeVideoLib = (onPackageNotFound = () => {}) => {
  if (!reactNativeVideo) {
    onPackageNotFound();
  }
  return reactNativeVideo;
};
