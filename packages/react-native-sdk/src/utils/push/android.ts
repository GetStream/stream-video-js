import type { StreamVideoClient } from '@stream-io/video-client';
import { videoLoggerSystem } from '@stream-io/video-client';
import { AppState, Platform } from 'react-native';
import type { StreamVideoConfig } from '../StreamVideoRN/types';
import { getCallingxLibIfAvailable } from './libs';
import {
  getPushLogoutCount,
  setPushLogoutCallback,
} from '../internal/pushLogoutCallback';

type PushConfig = NonNullable<StreamVideoConfig['push']>;

let lastFirebaseToken = { token: '', userId: '' };

/** Send token to stream  */
export async function initAndroidPushToken(
  client: StreamVideoClient,
  pushConfig: PushConfig,
  setUnsubscribeListener: (unsubscribe: () => void) => void,
) {
  const callingx = getCallingxLibIfAvailable();
  if (
    Platform.OS !== 'android' ||
    !pushConfig.android?.pushProviderName ||
    !callingx
  ) {
    return;
  }
  const logger = videoLoggerSystem.getLogger('initAndroidPushToken');
  // After onPushLogout(), don't register the device again until the next connect.
  const logoutCountAtInit = getPushLogoutCount();
  const isLoggedOut = () => getPushLogoutCount() !== logoutCountAtInit;
  const setDeviceToken = async (token: string) => {
    if (isLoggedOut()) {
      logger.debug('Skipped sending firebase token after push logout');
      return;
    }
    const userId = client.streamClient._user?.id ?? '';
    if (client.streamClient.anonymous) {
      logger.debug('Skipped sending firebase token for anonymous user');
      return;
    }
    if (
      lastFirebaseToken.token === token &&
      lastFirebaseToken.userId === userId
    ) {
      logger.debug(
        `Skipping setting the same token again for userId: ${userId} and token: ${token}`,
      );
      return;
    }

    setPushLogoutCallback(async () => {
      lastFirebaseToken = { token: '', userId: '' };
      try {
        logger.debug(`Logout removeDeviceToken: ${token}`);
        await client.removeDevice({ id: token });
      } catch (err) {
        logger.warn('Failed to remove firebase token from stream', err);
      }
    }, `android:${userId}:${token}`);

    const push_provider_name = pushConfig.android?.pushProviderName;
    logger.debug(`sending firebase token: ${token} for userId: ${userId}`);
    const logoutCountAtStart = getPushLogoutCount();
    await client.addDevice({
      id: token,
      push_provider: 'firebase',
      push_provider_name,
    });
    // Remembered only once registered, so a failed registration is retried on the next check.
    // Not remembered when a logout ran meanwhile: it removed the device, so the next login of the
    // same user must register the token again.
    if (logoutCountAtStart === getPushLogoutCount()) {
      lastFirebaseToken = { token, userId };
    }
  };

  let isSyncingToken = false;
  const syncCurrentToken = async () => {
    if (isSyncingToken) return;
    isSyncingToken = true;
    try {
      const token = await callingx.getFcmToken();
      if (!token) {
        logger.warn(
          'callingx.getFcmToken() returned an empty token; skipping addDevice call',
        );
        return;
      }
      await setDeviceToken(token);
    } finally {
      isSyncingToken = false;
    }
  };

  const subscription = callingx.addEventListener(
    'fcmTokenRefresh',
    ({ token }) => {
      logger.debug(`received fcm token refresh event: ${token}`);
      setDeviceToken(token).catch((error) => {
        logger.warn('Failed to send rotated firebase token to stream', error);
      });
    },
  );

  const appStateSubscription = AppState.addEventListener('change', (state) => {
    if (state !== 'active') return;
    syncCurrentToken().catch((error) => {
      logger.warn('Failed to sync firebase token on app foreground', error);
    });
  });
  setUnsubscribeListener(() => {
    subscription.remove();
    appStateSubscription.remove();
  });
  logger.debug('sending initial firebase token');
  await syncCurrentToken();
}
