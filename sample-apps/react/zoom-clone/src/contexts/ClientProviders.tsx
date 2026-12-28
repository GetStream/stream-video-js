import type { PropsWithChildren } from 'react';
import { useMemo } from 'react';
import { Chat, useCreateChatClient } from 'stream-chat-react';
import {
  StreamVideo,
  useCreateStreamVideoClient,
} from '@stream-io/video-react-sdk';
import { useUserContext } from './UserContext';

import type { User } from '../types';

export const ClientProviders = ({
  user,
  children,
}: PropsWithChildren<{ user: User }>) => {
  const { apiKey } = useUserContext();
  // the API key of the demo environment arrives together with the first token
  if (!apiKey) return null;

  return (
    <Clients apiKey={apiKey} user={user}>
      {children}
    </Clients>
  );
};

const Clients = ({
  apiKey,
  user,
  children,
}: PropsWithChildren<{ apiKey: string; user: User }>) => {
  const { token, tokenProvider } = useUserContext();
  const chatClient = useCreateChatClient({
    apiKey,
    tokenOrProvider: token || tokenProvider,
    userData: user,
  });
  const videoTokenProvider = useMemo(() => {
    let initialToken: string | undefined = token;
    return async () => {
      if (!initialToken) return tokenProvider();
      const currentToken = initialToken;
      initialToken = undefined;
      return currentToken;
    };
  }, [token, tokenProvider]);

  const { client: videoClient, error } = useCreateStreamVideoClient({
    apiKey,
    tokenOrProvider: videoTokenProvider,
    userData: user,
  });

  if (error) return <div>Could not connect. Please reload the page.</div>;
  if (!chatClient || !videoClient) return null;

  return (
    <Chat theme="str-chat__theme-dark" client={chatClient}>
      <StreamVideo client={videoClient}>{children}</StreamVideo>
    </Chat>
  );
};
