import { useEffect, useMemo } from 'react';
import { useCreateStreamVideoClient } from '@stream-io/video-react-sdk';
import { useAppEnvironment } from '../context/AppEnvironmentContext';
import { type ClientCredentials, getClientOptions } from '../helpers/client';
import { createSessionTokenProvider } from '../helpers/sessionToken';

/**
 * Combines the token that came with the page and its renewal through the
 * session, as `useCreateStreamVideoClient` takes a single `tokenOrProvider`.
 * A token that can't be renewed is returned as it is.
 */
export const useSessionTokenOrProvider = ({
  user,
  userToken,
  tokenEnvironment,
}: Pick<ClientCredentials, 'user' | 'userToken' | 'tokenEnvironment'>) => {
  return useMemo(() => {
    const tokenProvider = user.id
      ? createSessionTokenProvider(user.id, tokenEnvironment)
      : undefined;
    if (!tokenProvider) return userToken;

    let initialToken: string | undefined = userToken;
    return async () => {
      if (!initialToken) return tokenProvider();
      const currentToken = initialToken;
      initialToken = undefined;
      return currentToken;
    };
  }, [tokenEnvironment, user.id, userToken]);
};

/**
 * Creates a client that lives as long as the page that calls this hook.
 *
 * Pages that hand their client, or an ongoing call, over to the next page need
 * the shared client from `useAppClient()` instead.
 */
export const useVideoClient = (credentials: ClientCredentials) => {
  const { apiKey, user, coordinatorUrl } = credentials;
  const environment = useAppEnvironment();
  const tokenOrProvider = useSessionTokenOrProvider(credentials);

  const { client, error } = useCreateStreamVideoClient({
    apiKey,
    userData: user,
    tokenOrProvider,
    options: getClientOptions(environment, coordinatorUrl),
  });

  useEffect(() => {
    if (!client) return;
    window.client = client;
    return () => {
      window.client = undefined;
    };
  }, [client]);

  return { client, error };
};
