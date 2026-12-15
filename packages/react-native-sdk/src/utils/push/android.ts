import { StreamVideoClient, videoLoggerSystem } from '@stream-io/video-client';
import { Platform } from 'react-native';
import type { StreamVideoConfig } from '../StreamVideoRN/types';
import { getCallingxLibIfAvailable } from './libs';
import { setPushLogoutCallback } from '../internal/pushLogoutCallback';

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
  const setDeviceToken = async (token: string) => {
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
    lastFirebaseToken = { token, userId };
    setPushLogoutCallback(async () => {
      lastFirebaseToken = { token: '', userId: '' };
      try {
        logger.debug(`Logout removeDeviceToken: ${token}`);
        await client.removeDevice({ id: token });
      } catch (err) {
        logger.warn('Failed to remove firebase token from stream', err);
      }
    });
    const push_provider_name = pushConfig.android?.pushProviderName;
    logger.debug(`sending firebase token: ${token} for userId: ${userId}`);
    await client.addDevice({
      id: token,
      push_provider: 'firebase',
      push_provider_name,
    });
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
  setUnsubscribeListener(() => subscription.remove());
  // Warn when another FirebaseMessagingService will receive FCM token updates instead of Stream's.
  // When that happens Stream's onNewToken never runs, so the device token only refreshes when the
  // app restarts unless the app forwards it with StreamMessagingHelper.forwardNewToken. Logged on a
  // dedicated "StreamVideoSetup" scope, as a banner, so it stands out from routine SDK logs and an
  // integrator can filter to just these setup messages.
  // Best-effort and must never block token registration: an older callingx (the optional peer range
  // admits versions without this method) throws, and the native call can reject too.
  let conflictingFcmService = '';
  try {
    conflictingFcmService = await callingx.getConflictingFcmServiceName();
  } catch (error) {
    logger.debug('Could not check for a conflicting FCM service', error);
  }
  if (conflictingFcmService) {
    const setupLogger = videoLoggerSystem.getLogger('StreamVideoSetup');
    setupLogger.warn(
      '\n' +
        '════════════════════════════════════════════════════════════\n' +
        '⚠️  STREAM VIDEO — PUSH SETUP NEEDS ATTENTION\n' +
        `${conflictingFcmService} receives FCM token updates, not Stream.\n` +
        "Stream's device token will only refresh when the app restarts.\n" +
        'Fix: call StreamMessagingHelper.forwardNewToken(token) from its onNewToken.\n' +
        'If you already call StreamMessagingHelper.forwardNewToken(token) from onNewToken, ignore this warning.\n' +
        '════════════════════════════════════════════════════════════',
    );
  }
  const token = await callingx.getFcmToken();
  if (!token) {
    logger.warn(
      'callingx.getFcmToken() returned an empty token; skipping addDevice call',
    );
    return;
  }
  logger.debug(`sending initial firebase token: ${token}`);
  await setDeviceToken(token);
}
