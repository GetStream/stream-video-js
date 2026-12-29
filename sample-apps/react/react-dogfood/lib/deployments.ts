type DeploymentRules = {
  /**
   * One of Stream's internal sites. Everyone can get tokens for the internal
   * environments here, unless `STAFF_ONLY_SIGN_IN` is `true`.
   */
  internal?: boolean;
  /** Stream employees can sign in with Google. */
  googleSignIn?: boolean;
  /** Guests can pick another user of the site's own app with `?user_id=`. */
  guestsPickUserId?: boolean;
  /**
   * Used by customers. Ignores `?environment=` and `?user_id=`, creates no
   * tokens for other apps, gives employees the `stream` role, and lets guests
   * type their own name.
   */
  customerFacing?: boolean;
};

/**
 * What each deployment allows, by its `NEXT_PUBLIC_APP_ENVIRONMENT`.
 * A deployment that isn't listed gets none of it.
 */
const deployments: Record<string, DeploymentRules | undefined> = {
  demo: { guestsPickUserId: true },
  pronto: { internal: true, googleSignIn: true },
  'pronto-staging': { internal: true, googleSignIn: true },
  'pronto-sales': { customerFacing: true, googleSignIn: true },
};

export const getDeploymentRules = (): DeploymentRules =>
  deployments[process.env.NEXT_PUBLIC_APP_ENVIRONMENT ?? ''] ?? {};
