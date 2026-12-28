import type { PropsWithChildren } from 'react';
import { useEffect, useMemo, useState } from 'react';
import type { User } from '@stream-io/video-react-sdk';
import {
  StreamVideo,
  useCreateStreamVideoClient,
} from '@stream-io/video-react-sdk';
import { ErrorPanel } from './LoadingState';
import { getUser } from './utils/getUser';
import { getURLCredentials } from './utils/getURLCredentials';

const envApiKey = import.meta.env.VITE_STREAM_API_KEY as string | undefined;
const tokenProviderUrl =
  (import.meta.env.VITE_TOKEN_PROVIDER_URL as string | undefined) ||
  'https://pronto.getstream.io/api/auth/create-token';

// Targets the explicit API key when one is configured, otherwise the
// token endpoint's demo environment (whose API key it returns).
const fetchCredentials = async (explicitApiKey?: string, userId?: string) => {
  const endpoint = new URL(tokenProviderUrl);
  if (explicitApiKey) {
    endpoint.searchParams.set('api_key', explicitApiKey);
  } else {
    endpoint.searchParams.set('environment', 'demo');
  }
  if (userId) endpoint.searchParams.set('user_id', userId);
  const response = await fetch(endpoint).then((res) => res.json());
  return response as { apiKey: string; token: string };
};

type VideoClientProviderProps = PropsWithChildren<{ isAnon?: boolean }>;

export const VideoClientProvider = ({
  isAnon,
  children,
}: VideoClientProviderProps) => {
  const [explicitApiKey] = useState(
    () => getURLCredentials().api_key ?? envApiKey,
  );
  const [apiKey, setApiKey] = useState(explicitApiKey);
  const [error, setError] = useState<Error>();

  useEffect(() => {
    if (explicitApiKey) return;
    let cancelled = false;
    fetchCredentials()
      .then((credentials) => {
        if (!cancelled) setApiKey(credentials.apiKey);
      })
      .catch((err) => {
        console.error(`Unable to resolve the API key`, err);
        if (!cancelled) setError(err);
      });
    return () => {
      cancelled = true;
    };
  }, [explicitApiKey]);

  if (error) return <ErrorPanel error={error} />;
  if (!apiKey) return null;

  return isAnon ? (
    <AnonymousClient apiKey={apiKey}>{children}</AnonymousClient>
  ) : (
    <UserClient apiKey={apiKey} explicitApiKey={explicitApiKey}>
      {children}
    </UserClient>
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
  children,
}: PropsWithChildren<{ apiKey: string; explicitApiKey?: string }>) => {
  const [user] = useState(getUser);
  const [token] = useState(() => getURLCredentials().token);
  const tokenProvider = useMemo(() => {
    let initialToken = token;
    return async () => {
      if (!initialToken) {
        return (await fetchCredentials(explicitApiKey, user.id)).token;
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
