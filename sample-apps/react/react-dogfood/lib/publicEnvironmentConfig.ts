import type { NextApiResponse } from 'next';
import { getDeploymentRules } from './deployments';
import { type AppConfig, getEnvironmentConfig } from './environmentConfig';
import { isPublicEnvironment } from './tokenPolicy';

/**
 * Returns the keys of an environment that anyone can get a token for.
 * Otherwise answers the request with an error and returns `undefined`.
 * Throws when the environment has no keys on this deployment.
 */
export const getPublicEnvironmentConfig = (
  environment: string,
  res: NextApiResponse,
): AppConfig | undefined => {
  if (getDeploymentRules().customerFacing) {
    res.status(404).json({ error: 'This endpoint is not enabled' });
    return undefined;
  }
  if (!isPublicEnvironment(environment)) {
    res
      .status(403)
      .json({ error: 'Tokens for this environment require signing in.' });
    return undefined;
  }
  return getEnvironmentConfig(environment);
};
