import { useEffect, useMemo } from 'react';
import { useCreateStreamVideoClient } from '@stream-io/video-react-sdk';
import { useAppEnvironment } from '../context/AppEnvironmentContext';
import { createTokenProvider, getClientOptions } from '../helpers/client';
import type { ServerSideCredentialsProps } from '../lib/getServerSideCredentialsProps';

/**
 * Creates a client that lives as long as the page that calls this hook.
 *
 * Pages that hand their client, or an ongoing call, over to the next page need
 * the shared client from `getClient()` instead.
 */
export const useVideoClient = ({
  apiKey,
  user,
  userToken,
  coordinatorUrl,
}: Pick<ServerSideCredentialsProps, 'apiKey' | 'user' | 'userToken'> & {
  coordinatorUrl?: string;
}) => {
  const environment = useAppEnvironment();
  const tokenOrProvider = useMemo(() => {
    const tokenProvider = createTokenProvider(user.id, environment);
    if (!tokenProvider) return userToken;

    let initialToken: string | undefined = userToken;
    return async () => {
      if (!initialToken) return tokenProvider();
      const currentToken = initialToken;
      initialToken = undefined;
      return currentToken;
    };
  }, [environment, user.id, userToken]);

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
