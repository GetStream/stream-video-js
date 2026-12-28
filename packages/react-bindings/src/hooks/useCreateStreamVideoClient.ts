import { useEffect, useState } from 'react';
import {
  type StreamClientOptions,
  StreamVideoClient,
  type TokenOrProvider,
  type User,
} from '@stream-io/video-client';

export type UseCreateStreamVideoClientProps = {
  /**
   * The Stream API key.
   */
  apiKey: string;
  /**
   * The user to connect. Set `type: 'guest'` or `type: 'anonymous'` for guest and anonymous users.
   * Changes other than `userData.id` and `userData.type` are ignored.
   */
  userData: User;
  /**
   * The token or the token provider of the user. Required for authenticated users, optional for
   * anonymous users and ignored for guests. Compared by reference, so keep it stable across renders.
   */
  tokenOrProvider?: TokenOrProvider;
  /**
   * The client options. Read only on the first render.
   */
  options?: StreamClientOptions;
};

export type UseCreateStreamVideoClientResult = {
  /**
   * The client. Null on the first render and when connecting failed.
   */
  client: StreamVideoClient | null;
  /**
   * Why the user could not be connected, once the retries are used up. Null otherwise.
   */
  error: Error | null;
};

/**
 * Creates a `StreamVideoClient` and connects the user. Unmounting disconnects it; a change of
 * `apiKey`, `tokenOrProvider`, `userData.id` or `userData.type` disconnects it and creates a new client.
 *
 * A connection failure is returned as `error`, so always handle it: `client` stays null then. To
 * try again, remount the component that calls the hook, for example by changing its `key`.
 *
 * Don't combine it with `StreamVideoClient.getOrCreateInstance()` for the same user: the two don't
 * share a client.
 *
 * @example
 * const { client, error } = useCreateStreamVideoClient({
 *   apiKey,
 *   userData: { id: 'jane' },
 *   tokenOrProvider,
 * });
 * if (error) return <p>Could not connect.</p>;
 * if (!client) return <p>Connecting...</p>;
 * return <StreamVideo client={client}>...</StreamVideo>;
 *
 * @returns The client and the connection error. The client is returned while the user is still
 * connecting: requests made in the meantime wait for the current connection attempt, and fail if
 * that attempt does.
 */
export const useCreateStreamVideoClient = ({
  apiKey,
  userData,
  tokenOrProvider,
  options,
}: UseCreateStreamVideoClientProps): UseCreateStreamVideoClientResult => {
  if (
    userData.type !== 'guest' &&
    userData.type !== 'anonymous' &&
    !tokenOrProvider
  ) {
    throw new Error(
      'tokenOrProvider is required for an authenticated user. It can only be omitted for guest and anonymous users.',
    );
  }

  const [client, setClient] = useState<StreamVideoClient | null>(null);
  const [error, setError] = useState<Error | null>(null);
  const [cachedUserData, setCachedUserData] = useState(userData);
  const [cachedOptions] = useState(options);

  if (
    userData.id !== cachedUserData.id ||
    userData.type !== cachedUserData.type
  ) {
    setCachedUserData(userData);
  }

  useEffect(() => {
    const _client = new StreamVideoClient(apiKey, cachedOptions);
    let interrupted = false;

    const connectionPromise = _client
      .connectUser({ ...cachedUserData }, tokenOrProvider)
      .then(
        () => undefined,
        (err: Error) => {
          if (interrupted) return;
          setClient(null);
          setError(err);
        },
      );
    setClient(_client);

    return () => {
      interrupted = true;
      setClient(null);
      setError(null);

      connectionPromise
        .then(() => _client.disconnectUser())
        .catch((err) => {
          _client.logger.error('Failed to disconnect the user', err);
        });
    };
  }, [apiKey, cachedUserData, cachedOptions, tokenOrProvider]);

  return { client, error };
};
