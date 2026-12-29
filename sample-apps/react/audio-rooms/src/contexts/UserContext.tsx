import type { PropsWithChildren } from 'react';
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useState,
} from 'react';
import type {
  StreamVideoClient,
  TokenProvider,
} from '@stream-io/video-react-sdk';
import { SESSION_STORAGE_USER_KEY } from '../utils/constants';
import { getURLCredentials } from '../utils/getURLCredentials';
import { noop } from '../utils/noop';
import type { User } from '../types';
import { getSelectedUser, storeUser } from '../utils/user';

const envApiKey = import.meta.env.VITE_STREAM_API_KEY as string | undefined;
const environment =
  (import.meta.env.VITE_STREAM_ENVIRONMENT as string | undefined) || 'demo';
const tokenProviderURL =
  (import.meta.env.VITE_TOKEN_PROVIDER_URL as string | undefined) ||
  'https://pronto.getstream.io/api/auth/create-token';

const fetchAuthDetails = async (
  userId: string,
  explicitApiKey: string | undefined,
) => {
  const url = new URL(tokenProviderURL);
  url.searchParams.set('user_id', userId);
  url.searchParams.set('environment', environment);
  // only for custom token providers, `create-token` ignores it
  if (explicitApiKey) url.searchParams.set('api_key', explicitApiKey);
  const response = await fetch(url);
  return (await response.json()) as { apiKey?: string; token: string };
};

export interface UserState {
  authInProgress: boolean;
  user: User | undefined;
  selectUser: (user: User) => void;
  logout: (client: StreamVideoClient) => void;
  tokenProvider: TokenProvider;
  apiKey?: string;
  token?: string;
}

const UserContext = createContext<UserState>({
  authInProgress: false,
  logout: noop,
  selectUser: noop,
  tokenProvider: () => Promise.resolve(''),
  user: undefined,
});

export const UserContextProvider = ({ children }: PropsWithChildren) => {
  const urlCredentials = getURLCredentials();
  const explicitApiKey = urlCredentials.api_key || envApiKey;
  const token = urlCredentials.token;
  // Tokens only work with the API key they were created for, so the key comes
  // from the token endpoint unless the URL already has a token.
  const ownApiKey = token ? explicitApiKey : undefined;
  const [apiKey, setApiKey] = useState(ownApiKey);

  const [user, setUser] = useState<User | undefined>(() => {
    const selectedUser = getSelectedUser();
    if (selectedUser) storeUser(selectedUser);
    return selectedUser;
  });
  const [authInProgress, setAuthInProgress] = useState(false);

  useEffect(() => {
    if (ownApiKey || !user) return;
    fetchAuthDetails(user.id, explicitApiKey)
      .then((data) => setApiKey(data.apiKey ?? explicitApiKey))
      .catch((err) => console.error('Failed to resolve the API key', err));
  }, [explicitApiKey, ownApiKey, user]);

  const selectUser = useCallback((selectedUser: User) => {
    storeUser(selectedUser);
    setUser(selectedUser);
  }, []);

  const logout = useCallback(async (client: StreamVideoClient) => {
    await client.disconnectUser();
    sessionStorage.removeItem(SESSION_STORAGE_USER_KEY);
    setUser(undefined);
  }, []);

  const tokenProvider = useCallback(async (): Promise<string> => {
    if (!user) {
      throw new Error('User is not selected');
    }

    setAuthInProgress(true);
    const data = await fetchAuthDetails(user.id, explicitApiKey);
    setAuthInProgress(false);
    return data.token;
  }, [explicitApiKey, user]);

  return (
    <UserContext.Provider
      value={{
        apiKey,
        authInProgress,
        logout,
        selectUser,
        token,
        tokenProvider,
        user,
      }}
    >
      {children}
    </UserContext.Provider>
  );
};

export const useUserContext = () => useContext(UserContext);
