import type { User } from '@stream-io/video-react-sdk';
import { StreamVideoClient } from '@stream-io/video-react-sdk';
import type { PropsWithChildren } from 'react';
import { useEffect, useMemo, useState } from 'react';
import { getUser } from '../utils/getUser';
import { getURLCredentials } from '../utils/getURLCredentials';
import { useParams } from 'react-router';
import { DEFAULT_CALL_TYPE } from '../utils/constants';

const envApiKey = import.meta.env.VITE_STREAM_API_KEY as string | undefined;
const environment =
  (import.meta.env.VITE_STREAM_ENVIRONMENT as string | undefined) || 'demo';
const tokenProviderUrl =
  (import.meta.env.VITE_TOKEN_PROVIDER_URL as string | undefined) ||
  'https://pronto.getstream.io/api/auth/create-token';

type VideoClientProviderProps = {
  isAnon?: boolean;
};

export const useInitVideoClient = ({
  isAnon,
}: PropsWithChildren<VideoClientProviderProps>) => {
  const { callId } = useParams<{ callId: string }>();
  const { api_key, token, type } = getURLCredentials();
  const user = useMemo<User>(() => {
    return isAnon ? { type: 'anonymous' } : getUser();
  }, [isAnon]);
  const explicitApiKey = api_key ?? envApiKey;

  const [client, setClient] = useState<StreamVideoClient>();

  useEffect(() => {
    const fetchAuthDetails = async () => {
      const endpoint = new URL(tokenProviderUrl);
      endpoint.searchParams.set('environment', environment);
      // only for custom token providers, `create-token` ignores it
      if (explicitApiKey) endpoint.searchParams.set('api_key', explicitApiKey);
      endpoint.searchParams.set(
        'user_id',
        user.type === 'anonymous' ? '!anon' : user.id!,
      );

      if (user.type === 'anonymous') {
        endpoint.searchParams.set(
          'call_cids',
          `${type ?? DEFAULT_CALL_TYPE}:${callId}`,
        );
      }
      const response = await fetch(endpoint).then((res) => res.json());
      return response as { apiKey?: string; token: string };
    };
    // Tokens only work with the API key they were created for, so the key
    // comes from the token endpoint unless no token is requested from it.
    const resolveApiKey = async () => {
      const ownApiKey = token
        ? explicitApiKey
        : user.type === 'anonymous' && api_key;
      if (ownApiKey) return ownApiKey;
      const { apiKey = explicitApiKey } = await fetchAuthDetails();
      if (!apiKey) throw new Error('The token endpoint returned no API key');
      return apiKey;
    };
    const tokenProvider = async () => (await fetchAuthDetails()).token;

    let _client: StreamVideoClient | undefined;
    let cancelled = false;
    resolveApiKey()
      .then((apiKey) => {
        if (cancelled) return;
        _client =
          user.type === 'anonymous' || user.type === 'guest'
            ? new StreamVideoClient({ apiKey, user })
            : new StreamVideoClient({
                apiKey,
                user,
                ...(token ? { token, tokenProvider } : { tokenProvider }),
              });
        setClient(_client);
      })
      .catch((error) => console.error(`Unable to resolve the API key`, error));

    return () => {
      cancelled = true;
      _client
        ?.disconnectUser()
        .catch((error) => console.error(`Unable to disconnect user`, error));
      setClient(undefined);
    };
  }, [api_key, explicitApiKey, callId, token, type, user]);

  return client;
};
