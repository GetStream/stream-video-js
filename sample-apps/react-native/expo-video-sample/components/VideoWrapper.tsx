import type { PropsWithChildren } from 'react';
import { useEffect, useState } from 'react';
import {
  StreamVideo,
  StreamVideoClient,
} from '@stream-io/video-react-native-sdk';
import { useAppContext } from '../context/AppContext';
import { createToken } from '../utils/createToken';
import { useRegisterNonRingingPushToken } from '../hooks/useRegisterNonRingingPushToken';
import { useCallBackEffect } from '../hooks/useCallBackEffect';

const NonRingingPushTokenRegistration = () => {
  useRegisterNonRingingPushToken();
  return null;
};

const CallBackHandler = () => {
  useCallBackEffect();
  return null;
};

export const VideoWrapper = ({ children }: PropsWithChildren<{}>) => {
  const { user } = useAppContext();
  const [videoClient, setVideoClient] = useState<StreamVideoClient | undefined>(
    undefined,
  );

  useEffect(() => {
    let _videoClient: StreamVideoClient | undefined;
    const run = async () => {
      if (!user) return;
      const user_id = user.type === 'anonymous' ? '!anon' : user.id;
      if (!user_id) return;
      const fetchAuthDetails = async () => {
        return await createToken({ user_id });
      };
      const { apiKey, token } = await fetchAuthDetails();

      if (user.type === 'guest') {
        _videoClient = StreamVideoClient.getOrCreateInstance({
          apiKey,
          user,
          options: { logOptions: { default: { level: 'warn' } } },
        });
      } else if (user.type === 'anonymous') {
        _videoClient = StreamVideoClient.getOrCreateInstance({
          apiKey,
          user,
          token,
          options: { logOptions: { default: { level: 'warn' } } },
        });
      } else {
        const tokenProvider = () =>
          fetchAuthDetails().then((auth) => auth.token);
        _videoClient = StreamVideoClient.getOrCreateInstance({
          apiKey,
          user,
          token,
          tokenProvider,
          options: { logOptions: { default: { level: 'warn' } } },
        });
      }
      setVideoClient(_videoClient);
    };
    run();

    return () => {
      _videoClient?.disconnectUser();
      setVideoClient(undefined);
    };
  }, [user]);

  if (!videoClient) {
    return null;
  }

  return (
    <StreamVideo client={videoClient}>
      <NonRingingPushTokenRegistration />
      <CallBackHandler />
      {children}
    </StreamVideo>
  );
};
