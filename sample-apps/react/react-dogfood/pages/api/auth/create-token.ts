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
  [key: string]: string | string[] | undefined;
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
    ...params
  } = req.query as CreateJwtTokenRequest;
  let environment = params.environment;

  // support for the deprecated `api_key` param during the transition phase
  if (apiKeyFromRequest && !environment) {
    if (apiKeyFromRequest === 'hd8szvscpxvd') environment = 'pronto-legacy';
    else if (apiKeyFromRequest === 'mmhfdzb5evj2') environment = 'demo';
    // https://getstream.slack.com/archives/C022N8JNQGZ/p1691402858403159
    else if (apiKeyFromRequest === '2g3htdemzwhg') environment = 'demo-flutter';
  }

  if (!params.exp) {
    params.exp = String(maxTokenValidityInSeconds);
  }

  // by default, we support repeated query params:
  // - ?call_cids=cid:1&call_cids=cid:2
  // but, we also support other formats:
  // - comma separated ?call_cids=cid:1,cid:2
  // - json encoded ?call_cids=["cid:1","cid:2"]
  if (typeof params.call_cids === 'string') {
    try {
      // support `?call_cids=["cid:1","cid:2"]` query param
      params.call_cids = JSON.parse(params.call_cids);
    } catch {
      // support ?call_cids=cid:1,cid:2 query param
      params.call_cids = (params.call_cids as string)
        .split(',')
        .map((cid) => cid.trim());
    }
  }
  const appConfig = getEnvironmentConfig(environment || 'demo');
  const token = await createToken(
    userId,
    appConfig.apiKey,
    appConfig.secret,
    params as Record<string, string | string[]>,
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
