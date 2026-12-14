export type ExpoVideoType = typeof import('expo-video');

let expoVideo: ExpoVideoType | undefined;

try {
  expoVideo = require('expo-video');
} catch {}

export const getExpoVideoLib = (onPackageNotFound = () => {}) => {
  if (!expoVideo) {
    onPackageNotFound();
  }
  return expoVideo;
};
