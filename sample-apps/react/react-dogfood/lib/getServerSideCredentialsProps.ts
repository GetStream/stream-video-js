import type { GetServerSidePropsContext, GetServerSidePropsResult } from 'next';
import {
  createToken,
  decodeToken,
  sessionTokenValidityInSeconds,
} from '../helpers/jwt';
import type { User } from '@stream-io/video-react-sdk';
import { getDeploymentRules } from './deployments';
import { getEnvironmentConfig } from './environmentConfig';
import { getRandomName, sanitizeUserId } from './names';
import { getAppSession, redirectToSignIn } from './session';
import { resolveSessionIdentity, singleQueryParam } from './tokenPolicy';

export type ServerSideCredentialOptions = {
  signInAutomatically?: boolean;
};

export type ServerSideCredentialsProps = {
  user: User;
  userToken: string;
  apiKey: string;
  gleapApiKey: string | null;
  /**
   * The environment to renew the token for, or `null` when the token came with
   * the URL and can't be renewed.
   */
  tokenEnvironment: string | null;
};

export const getServerSideCredentialsPropsWithOptions =
  (options: ServerSideCredentialOptions = {}) =>
  async (
    context: GetServerSidePropsContext,
  ): Promise<GetServerSidePropsResult<ServerSideCredentialsProps>> => {
    const session = await getAppSession(context);
    if (!session) return redirectToSignIn(context.resolvedUrl, options);

    const tokenFromUrl = singleQueryParam(context.query.token);
    const sessionUserId = session.user?.streamUserId ?? '';
    if (!sessionUserId && !tokenFromUrl) {
      return {
        redirect: {
          destination: `/auth/signout`,
          permanent: false,
        },
      };
    }

    const identity = resolveSessionIdentity(
      { stream: session.user?.stream, streamUserId: sessionUserId },
      context.query,
    );
    if (!identity) return { notFound: true };

    const appConfig = getEnvironmentConfig(identity.environment);

    const apiKey =
      singleQueryParam(context.query.api_key) ||
      appConfig.apiKey ||
      (process.env.STREAM_API_KEY as string);
    const secretKey =
      appConfig.secret || (process.env.STREAM_SECRET_KEY as string);
    const gleapApiKey = (process.env.GLEAP_API_KEY as string) || null;

    // Chat does not allow for Id's to include special characters
    const streamUserId = sanitizeUserId(
      (tokenFromUrl && decodeToken(tokenFromUrl)['user_id']) || identity.userId,
    );

    const { customerFacing } = getDeploymentRules();
    const token =
      tokenFromUrl ||
      (await createToken(streamUserId, apiKey, secretKey, {
        exp: String(sessionTokenValidityInSeconds),
        ...(session.user?.stream
          ? {
              ...(customerFacing ? { role: 'stream' } : {}),
              name: session.user?.name,
              image: session.user?.image,
              email: session.user?.email,
            }
          : {}),
      }));

    return {
      props: {
        apiKey,
        userToken: token,
        user: {
          id: streamUserId,
          ...(session.user?.name
            ? { name: session.user.name }
            : { name: customerFacing ? '' : getRandomName() }),
          ...(session.user?.image ? { image: session.user.image } : {}),
        },
        gleapApiKey,
        tokenEnvironment: tokenFromUrl ? null : identity.environment,
      },
    };
  };

export const getServerSideCredentialsProps =
  getServerSideCredentialsPropsWithOptions();
