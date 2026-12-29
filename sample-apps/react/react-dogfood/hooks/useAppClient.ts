import type { StreamVideoClient } from '@stream-io/video-react-sdk';
import { useEffect, useState } from 'react';
import { useAppEnvironment } from '../context/AppEnvironmentContext';
import { type ClientCredentials, getClient } from '../helpers/client';

/**
 * Connects the video client of this app and exposes it as `window.client`.
 * Accepts the props from `getServerSideCredentialsProps` as they are.
 *
 * The client stays connected when the page unmounts, so the next page can
 * reuse it, unless `disconnectOnUnmount` is set. `credentials.user` must be
 * referentially stable.
 */
export const useAppClient = (
  credentials: ClientCredentials,
  { disconnectOnUnmount = false }: { disconnectOnUnmount?: boolean } = {},
): StreamVideoClient | undefined => {
  const { apiKey, user, userToken, tokenEnvironment, coordinatorUrl } =
    credentials;
  const environment = useAppEnvironment();
  const [client, setClient] = useState<StreamVideoClient>();

  useEffect(() => {
    const _client = getClient(
      { apiKey, user, userToken, tokenEnvironment, coordinatorUrl },
      environment,
    );
    setClient(_client);
    window.client = _client;

    return () => {
      setClient(undefined);
      window.client = undefined;
      if (!disconnectOnUnmount) return;
      _client
        .disconnectUser()
        .catch((e) => console.error('Failed to disconnect user', e));
    };
  }, [
    apiKey,
    user,
    userToken,
    tokenEnvironment,
    coordinatorUrl,
    environment,
    disconnectOnUnmount,
  ]);

  return client;
};
