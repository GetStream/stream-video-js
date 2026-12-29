import type { NextApiRequest, NextApiResponse } from 'next';
import { createToken, maxTokenValidityInSeconds } from '../../../helpers/jwt';
import { getRandomName, sanitizeUserId } from '../../../lib/names';
import { getPublicEnvironmentConfig } from '../../../lib/publicEnvironmentConfig';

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
  const {
    user_id: userId = sanitizeUserId(getRandomName()),
    environment,
    exp,
    call_cids: callCids,
  } = req.query as CreateJwtTokenRequest;

  const appConfig = getPublicEnvironmentConfig(environment || 'demo', res);
  if (!appConfig) return;

  if (typeof userId !== 'string' || !userId.trim()) {
    return error(res, `'user_id' must be a non-empty string.`);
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
