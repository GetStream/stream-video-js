import type { PropsWithChildren } from 'react';
import { useMemo } from 'react';
import {
  StreamVideo,
  useCreateStreamVideoClient,
} from '@stream-io/video-react-sdk';
import { useUserContext } from './UserContext';
import type { User } from '../types';

export const VideoClientProvider = ({ children }: PropsWithChildren) => {
  const { apiKey, user } = useUserContext();
  if (!apiKey || !user) return null;

  return (
    <VideoClient apiKey={apiKey} user={user}>
      {children}
    </VideoClient>
  );
};

const VideoClient = ({
  apiKey,
  user,
  children,
}: PropsWithChildren<{ apiKey: string; user: User }>) => {
  const { token, tokenProvider } = useUserContext();
  const videoTokenProvider = useMemo(() => {
    let initialToken: string | undefined = token;
    return async () => {
      if (!initialToken) return tokenProvider();
      const currentToken = initialToken;
      initialToken = undefined;
      return currentToken;
    };
  }, [token, tokenProvider]);

  const { client, error } = useCreateStreamVideoClient({
    apiKey,
    tokenOrProvider: videoTokenProvider,
    userData: {
      id: user.id,
      image: user.imageUrl,
      name: user.name,
    },
  });

  if (error) return <div>Could not connect. Please reload the page.</div>;
  if (!client) return null;

  return <StreamVideo client={client}>{children}</StreamVideo>;
};
