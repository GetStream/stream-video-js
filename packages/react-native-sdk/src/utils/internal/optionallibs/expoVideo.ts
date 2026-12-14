import { TurboModuleRegistry } from 'react-native';

export type ExpoVideoType = typeof import('expo-video');

const hasExpoModulesRuntime = () => {
  if ((globalThis as { expo?: unknown }).expo) return true;
  try {
    return !!TurboModuleRegistry.get('ExpoModulesCore');
  } catch {
    return false;
  }
};

let expoVideo: ExpoVideoType | undefined;

if (hasExpoModulesRuntime()) {
  try {
    expoVideo = require('expo-video');
  } catch {}
}

export const getExpoVideoLib = (onPackageNotFound = () => {}) => {
  if (!expoVideo) {
    onPackageNotFound();
  }
  return expoVideo;
};
