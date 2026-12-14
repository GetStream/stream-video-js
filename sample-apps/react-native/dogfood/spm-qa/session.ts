/**
 * QA session: user, token and push config, without dogfood's mmkv store (not linkable under SPM).
 * The connected user id and the LiveCommunicationKit switch are kept in iOS NSUserDefaults through
 * React Native's core `Settings` module, so a ringing push that cold-starts a killed app can rebuild
 * the client (`createStreamVideoClient`).
 */
import { Platform, Settings } from 'react-native';
import {
  StreamVideoClient,
  StreamVideoRN,
} from '@stream-io/video-react-native-sdk';
import { createToken } from '../src/modules/helpers/createToken';

// pronto: development-signed device builds receive ringing VoIP pushes there (not on demo).
export const QA_ENVIRONMENT: AppEnvironment = 'pronto';

const USER_ID_KEY = 'streamSpmQaUserId';
const USE_LCK_KEY = 'streamSpmQaUseLiveCommunicationKit';

const readSetting = (key: string): unknown => {
  if (Platform.OS !== 'ios') return undefined;
  try {
    return Settings.get(key);
  } catch {
    return undefined;
  }
};

const writeSetting = (key: string, value: string | boolean) => {
  if (Platform.OS !== 'ios') return;
  try {
    Settings.set({ [key]: value });
  } catch {}
};

export const randomUserId = () =>
  `spm-qa-${Math.random().toString(36).slice(2, 8)}`;

export const getStoredUserId = (): string | undefined => {
  const value = readSetting(USER_ID_KEY);
  return typeof value === 'string' && value ? value : undefined;
};

export const clearStoredUserId = () => writeSetting(USER_ID_KEY, '');

/** Push backend switch; read once per launch by callingx, so a change needs an app relaunch. */
export const getUseLiveCommunicationKit = () => {
  // NSUserDefaults returns a stored `false` as the number 0.
  const value = readSetting(USE_LCK_KEY);
  return !(value === false || value === 0);
};

export const setUseLiveCommunicationKit = (value: boolean) =>
  writeSetting(USE_LCK_KEY, value);

/** Creates (or returns) the client of `userId` and remembers the user for push cold starts. */
export const createClient = async (
  userId: string,
): Promise<StreamVideoClient> => {
  const user = { id: userId, name: userId };
  const fetchAuth = () => createToken({ user_id: userId }, QA_ENVIRONMENT);
  const { apiKey, token } = await fetchAuth();
  const client = StreamVideoClient.getOrCreateInstance({
    apiKey,
    user,
    token,
    tokenProvider: () => fetchAuth().then((auth) => auth.token),
    options: { logOptions: { default: { level: 'warn' } } },
  });
  writeSetting(USER_ID_KEY, userId);
  return client;
};

/** Must run before the first render: the app can be cold-started by a VoIP push. */
export const setQaPushConfig = () => {
  StreamVideoRN.setPushConfig({
    ios: {
      pushProviderName: 'rn-apn-video',
      callsHistory: true,
      enableOngoingCalls: true,
      useLiveCommunicationKit: getUseLiveCommunicationKit(),
    },
    android: {
      pushProviderName: 'rn-fcm-video',
      enableOngoingCalls: true,
      callsHistory: true,
    },
    shouldRejectCallWhenBusy: false,
    createStreamVideoClient: async () => {
      const userId = getStoredUserId();
      return userId ? createClient(userId) : undefined;
    },
  });
};
