import { Platform } from 'react-native';
import type { CallTypeOverrides } from '../StreamVideoRN/types';

/**
 * The current per-call-type push options.
 *
 * Held here rather than on `StreamVideoRN.config` so the callingx bridge and the
 * keep-alive code can read them without importing the `StreamVideoRN` class,
 * which would close an import cycle through the push setup modules.
 */
let overrides: CallTypeOverrides = {};

export const setCallTypeOverrides = (next: CallTypeOverrides | undefined) => {
  overrides = { ...next };
};

/**
 * Whether a call of this type that doesn't ring should be registered with the
 * system call UI. On Android the call type's own setting wins; otherwise, and on
 * iOS, the app-wide `enableOngoingCalls` decides.
 *
 * Read it once, when the call joins: the overrides can change while the app runs,
 * and a call has to keep the choice it joined with.
 */
export const isOngoingCallsEnabledFor = (
  callType: string,
  appWideEnabled: boolean,
): boolean => {
  if (Platform.OS !== 'android') {
    return appWideEnabled;
  }
  return overrides[callType]?.android?.enableOngoingCalls ?? appWideEnabled;
};
