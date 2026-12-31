import type { PropsWithChildren } from 'react';
import { useEffect, useMemo, useState } from 'react';
import { useParams } from 'react-router';
import type { User } from '@stream-io/video-react-sdk';
import {
  StreamVideo,
  useCreateStreamVideoClient,
} from '@stream-io/video-react-sdk';
import { ErrorPanel } from './LoadingState';
import { DEFAULT_CALL_TYPE } from './utils/constants';
import { getUser } from './utils/getUser';
import { getURLCredentials } from './utils/getURLCredentials';

const envApiKey = import.meta.env.VITE_STREAM_API_KEY as string | undefined;
const environment =
  (import.meta.env.VITE_STREAM_ENVIRONMENT as string | undefined) || 'demo';
const tokenProviderUrl =
  (import.meta.env.VITE_TOKEN_PROVIDER_URL as string | undefined) ||
  'https://pronto.getstream.io/api/auth/create-token';

const fetchAuthDetails = async (request: {
  explicitApiKey?: string;
  userId: string;
  callCid?: string;
}) => {
  const endpoint = new URL(tokenProviderUrl);
  endpoint.searchParams.set('environment', environment);
  // only for custom token providers, `create-token` ignores it
  if (request.explicitApiKey) {
    endpoint.searchParams.set('api_key', request.explicitApiKey);
  }
  endpoint.searchParams.set('user_id', request.userId);
  if (request.callCid) endpoint.searchParams.set('call_cids', request.callCid);
  const response = await fetch(endpoint).then((res) => res.json());
  return response as { apiKey?: string; token: string };
};

type VideoClientProviderProps = PropsWithChildren<{ isAnon?: boolean }>;

export const VideoClientProvider = ({
  isAnon,
  children,
}: VideoClientProviderProps) => {
  const { callId } = useParams<{ callId: string }>();
  const [{ api_key, token, type }] = useState(() => {
    const credentials = getURLCredentials();
    return {
      api_key: credentials.api_key,
      token: credentials.token,
      type: credentials.type,
    };
  });
  const user = useMemo(() => (isAnon ? undefined : getUser()), [isAnon]);
  const explicitApiKey = api_key ?? envApiKey;
  // Tokens only work with the API key they were created for, so the key
  // comes from the token endpoint unless no token is requested from it.
  const ownApiKey = token ? explicitApiKey : isAnon ? api_key : undefined;
  const userId = user ? user.id! : '!anon';
  const callCid = user ? undefined : `${type ?? DEFAULT_CALL_TYPE}:${callId}`;

  const [fetchedApiKey, setFetchedApiKey] = useState<string>();
  const [error, setError] = useState<Error>();

  useEffect(() => {
    if (ownApiKey) return;
    let cancelled = false;
    fetchAuthDetails({ explicitApiKey, userId, callCid })
      .then(({ apiKey = explicitApiKey }) => {
        if (cancelled) return;
        if (!apiKey) throw new Error('The token endpoint returned no API key');
        setFetchedApiKey(apiKey);
      })
      .catch((err) => {
        console.error(`Unable to resolve the API key`, err);
        if (!cancelled) setError(err);
      });
    return () => {
      cancelled = true;
    };
  }, [ownApiKey, explicitApiKey, userId, callCid]);

  const apiKey = ownApiKey || fetchedApiKey;
  if (error) return <ErrorPanel error={error} />;
  if (!apiKey) return null;

  return user ? (
    <UserClient
      apiKey={apiKey}
      explicitApiKey={explicitApiKey}
      user={user}
      token={token}
    >
      {children}
    </UserClient>
  ) : (
    <AnonymousClient apiKey={apiKey}>{children}</AnonymousClient>
  );
};

const anonymousUser: User = { type: 'anonymous' };

const AnonymousClient = ({
  apiKey,
  children,
}: PropsWithChildren<{ apiKey: string }>) => {
  const { client, error } = useCreateStreamVideoClient({
    apiKey,
    userData: anonymousUser,
  });

  if (error) return <ErrorPanel error={error} />;
  if (!client) return null;

  return <StreamVideo client={client}>{children}</StreamVideo>;
};

const UserClient = ({
  apiKey,
  explicitApiKey,
  user,
  token,
  children,
}: PropsWithChildren<{
  apiKey: string;
  explicitApiKey?: string;
  user: User;
  token?: string;
}>) => {
  const tokenProvider = useMemo(() => {
    let initialToken = token;
    return async () => {
      if (!initialToken) {
        const details = await fetchAuthDetails({
          explicitApiKey,
          userId: user.id!,
        });
        return details.token;
      }
      const currentToken = initialToken;
      initialToken = undefined;
      return currentToken;
    };
  }, [explicitApiKey, token, user.id]);

  const { client, error } = useCreateStreamVideoClient({
    apiKey,
    userData: user,
    tokenOrProvider: tokenProvider,
  });

  if (error) return <ErrorPanel error={error} />;
  if (!client) return null;

  return <StreamVideo client={client}>{children}</StreamVideo>;
};
