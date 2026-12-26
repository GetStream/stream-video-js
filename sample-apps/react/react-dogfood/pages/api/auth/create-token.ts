import type { NextApiRequest, NextApiResponse } from 'next';
import { createToken, maxTokenValidityInSeconds } from '../../../helpers/jwt';
import { getEnvironmentConfig } from '../../../lib/environmentConfig';
import { getRandomName, sanitizeUserId } from '../../../lib/names';

export type CreateJwtTokenErrorResponse = {
  error: string;
};

export type CreateJwtTokenResponse = {
  userId: string;
  apiKey: string;
  token: string;
  error?: never;
};

export type CreateJwtTokenRequest = {
  user_id?: string;
  environment?: string;
  /** @deprecated */
  api_key?: string;
  /** Token validity, in seconds from now. */
  exp?: string;
  call_cids?: string | string[];
  [key: string]: string | string[] | undefined;
};

/**
 * By default, we support repeated query params:
 * - ?call_cids=cid:1&call_cids=cid:2
 * but, we also support other formats:
 * - comma separated ?call_cids=cid:1,cid:2
 * - json encoded ?call_cids=["cid:1","cid:2"]
 */
const parseCallCids = (value: string | string[]): string[] => {
  if (Array.isArray(value)) return value;

  let parsed: unknown;
  try {
    parsed = JSON.parse(value);
  } catch {
    return value.split(',').map((cid) => cid.trim());
  }

  if (
    !Array.isArray(parsed) ||
    !parsed.every((cid): cid is string => typeof cid === 'string')
  ) {
    throw new Error(`'call_cids' must be a list of call cids.`);
  }
  return parsed;
};

const createJwtToken = async (
  req: NextApiRequest,
  res: NextApiResponse<CreateJwtTokenResponse | CreateJwtTokenErrorResponse>,
) => {
  if (process.env.NEXT_PUBLIC_APP_ENVIRONMENT === 'pronto-sales') {
    return error(res, 'This endpoint is not enabled', 404);
  }

  const {
    user_id: userId = sanitizeUserId(getRandomName()),
    api_key: apiKeyFromRequest,
    environment: environmentFromRequest,
    exp,
    call_cids: callCids,
  } = req.query as CreateJwtTokenRequest;

  if (typeof userId !== 'string' || !userId.trim()) {
    return error(res, `'user_id' must be a non-empty string.`);
  }

  let environment = environmentFromRequest;

  // support for the deprecated `api_key` param during the transition phase
  if (apiKeyFromRequest && !environment) {
    if (apiKeyFromRequest === 'hd8szvscpxvd') environment = 'pronto-legacy';
    else if (apiKeyFromRequest === 'mmhfdzb5evj2') environment = 'demo';
    // https://getstream.slack.com/archives/C022N8JNQGZ/p1691402858403159
    else if (apiKeyFromRequest === '2g3htdemzwhg') environment = 'demo-flutter';
  }

  const validityInSeconds = exp ? Number(exp) : maxTokenValidityInSeconds;
  if (!Number.isInteger(validityInSeconds) || validityInSeconds <= 0) {
    return error(res, `'exp' must be a positive number of seconds.`);
  }

  // Only the params listed here end up in the token.
  const params: Record<string, string | string[]> = {
    exp: String(Math.min(validityInSeconds, maxTokenValidityInSeconds)),
  };
  if (callCids) {
    params.call_cids = parseCallCids(callCids);
  }

  const appConfig = getEnvironmentConfig(environment || 'demo');
  const token = await createToken(
    userId,
    appConfig.apiKey,
    appConfig.secret,
    params,
  );
  res.status(200).json({
    userId,
    apiKey: appConfig.apiKey,
    token,
  });
};

export default async function createTokenApi(
  req: NextApiRequest,
  res: NextApiResponse,
) {
  try {
    return await createJwtToken(req, res);
  } catch (e) {
    return error(res, (e as Error).message);
  }
}

const error = (
  res: NextApiResponse,
  message: string,
  statusCode: number = 400,
) => {
  return res.status(statusCode).json({
    error: message,
  });
};
