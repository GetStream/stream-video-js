import type { NextApiRequest, NextApiResponse } from 'next';
import {
  createToken,
  sessionTokenValidityInSeconds,
} from '../../../helpers/jwt';
import type { SessionTokenResponse } from '../../../helpers/sessionToken';
import { getEnvironmentConfig } from '../../../lib/environmentConfig';
import { getAppSession } from '../../../lib/session';
import { resolveSessionIdentity } from '../../../lib/tokenPolicy';

/**
 * Renews the token of the signed-in session. Follows the same identity rules
 * as the server-rendered pages. Only for this app: other apps use
 * `create-token`.
 */
export default async function sessionTokenApi(
  req: NextApiRequest,
  res: NextApiResponse<SessionTokenResponse | { error: string }>,
) {
  res.setHeader('Cache-Control', 'no-store');
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const session = await getAppSession({ req, res });
    if (!session?.user?.streamUserId) {
      return res.status(401).json({ error: 'Not signed in' });
    }

    const identity = resolveSessionIdentity(session.user, req.query);
    if (!identity) {
      return res
        .status(403)
        .json({ error: 'This environment is not available here.' });
    }

    const { apiKey, secret } = getEnvironmentConfig(identity.environment);
    const token = await createToken(identity.userId, apiKey, secret, {
      exp: String(sessionTokenValidityInSeconds),
    });
    return res.status(200).json({ userId: identity.userId, apiKey, token });
  } catch (e) {
    return res.status(400).json({ error: (e as Error).message });
  }
}
