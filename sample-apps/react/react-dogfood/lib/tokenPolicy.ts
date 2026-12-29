import { getDeploymentRules } from './deployments';
import { sanitizeUserId } from './names';

/**
 * Environments that anyone can get a token for, used by sample apps and docs.
 * All others need a signed-in session, so add a new one here only when its app
 * holds nothing private.
 */
const publicEnvironments = [
  'demo',
  // docs and tutorials
  'audio-rooms',
  'feedsv3',
  'livestream',
  'meeting',
  // sample apps
  'feeds-expo-mux-app',
  'feeds-expo-tiktok-sample-app',
  'public-shared-chat-redesign',
  'react-native-chat-sample',
  'shared-chat-redesign',
  'stream-benchmark',
  'video-moderation',
];

/**
 * Stream's internal apps. On pronto and pronto-staging, anyone can get a token
 * for them unless the deployment is staff-only.
 */
const internalEnvironments = ['pronto', 'pronto-staging'];

/**
 * Whether only Stream employees can use this deployment, by signing in with
 * Google. Applies to pronto and pronto-staging, previews included, when
 * `STAFF_ONLY_SIGN_IN` is `true`. It also stops guests and other apps from
 * getting tokens for the internal environments.
 */
export const isStaffOnlyDeployment = (): boolean =>
  !!getDeploymentRules().internal && process.env.STAFF_ONLY_SIGN_IN === 'true';

/**
 * Whether pages can sign people in as guests without asking. Production
 * deployments of pronto and pronto-staging let them choose between Google and
 * the guest account instead.
 */
export const isAutomaticGuestSignInAllowed = (): boolean =>
  !isStaffOnlyDeployment() &&
  !(getDeploymentRules().internal && process.env.VERCEL_ENV === 'production');

export const isPublicEnvironment = (environment: unknown): boolean => {
  if (typeof environment !== 'string') return false;
  if (publicEnvironments.includes(environment)) return true;
  return (
    internalEnvironments.includes(environment) &&
    !!getDeploymentRules().internal &&
    !isStaffOnlyDeployment()
  );
};

export type TokenIdentity = { environment: string; userId: string };

/**
 * Repeated query params arrive as arrays. They are treated as absent.
 */
export const singleQueryParam = (
  value: string | string[] | undefined,
): string | undefined =>
  typeof value === 'string' && value ? value : undefined;

/**
 * Decides which environment and user a session can get a token for.
 * `pronto` stands for the app the deployment itself is configured with.
 * Returns `undefined` when the requested environment is not available here.
 */
export const resolveSessionIdentity = (
  sessionUser: { stream?: unknown; streamUserId: string },
  query: { environment?: string | string[]; user_id?: string | string[] },
): TokenIdentity | undefined => {
  const { customerFacing, guestsPickUserId } = getDeploymentRules();
  const ownUserId = sanitizeUserId(sessionUser.streamUserId);
  if (customerFacing) {
    return { environment: 'pronto', userId: ownUserId };
  }

  const environment = singleQueryParam(query.environment) ?? 'pronto';
  const isTrusted =
    process.env.NODE_ENV === 'development' || sessionUser.stream === true;
  if (environment === 'pronto-sales') return undefined;
  const isPublic = isPublicEnvironment(environment);
  if (environment !== 'pronto' && !isPublic && !isTrusted) return undefined;

  const canOverrideUserId = isPublic || guestsPickUserId || isTrusted;
  const requestedUserId = singleQueryParam(query.user_id);

  return {
    environment,
    userId:
      canOverrideUserId && requestedUserId
        ? sanitizeUserId(requestedUserId)
        : ownUserId,
  };
};
