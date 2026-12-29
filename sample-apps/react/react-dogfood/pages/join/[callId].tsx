import type { User } from '@stream-io/video-react-sdk';
import { StreamVideo } from '@stream-io/video-react-sdk';
import { useRouter } from 'next/router';
import { useEffect, useMemo } from 'react';
import type { TranslationLanguage } from 'stream-chat';

import { CallScope } from '../../components/CallScope';
import { LobbyE2EEContext } from '../../context/LobbyE2EEContext';
import {
  isE2EEEnvironment,
  useAppEnvironment,
} from '../../context/AppEnvironmentContext';
import { useSettings } from '../../context/SettingsContext';
import { createSessionTokenProvider } from '../../helpers/sessionToken';
import { useCreateStreamChatClient, useLobbyCall } from '../../hooks';
import { useAppClient } from '../../hooks/useAppClient';
import { useGleap } from '../../hooks/useGleap';
import { getCoordinatorUrl } from '../../lib/coordinatorUrl';
import type { ServerSideCredentialsProps } from '../../lib/getServerSideCredentialsProps';
import { getServerSideCredentialsPropsWithOptions } from '../../lib/getServerSideCredentialsProps';
import appTranslations from '../../translations';

const CallRoom = (props: ServerSideCredentialsProps) => {
  const router = useRouter();
  const {
    settings: { language, segmentationModel },
  } = useSettings();
  const callId = router.query['callId'] as string;
  const callType = (router.query['type'] as string) || 'default';
  const coordinatorUrl = getCoordinatorUrl(router.query);

  const { apiKey, userToken, tokenEnvironment, user, gleapApiKey } = props;

  const environment = useAppEnvironment();

  // E2EE is limited to the `pronto` / `pronto-staging` environments for now.
  // When a shared key is present in the URL, the initial call must be *created*
  // end-to-end encrypted - otherwise the backend rejects the (e2ee: true) join.
  // See lib/queryConfigParams.
  const initialEncryptionKey = router.query['encryption_key'] as
    string | undefined;
  const e2eeEnabled = isE2EEEnvironment(environment) && !!initialEncryptionKey;

  const client = useAppClient({ ...props, coordinatorUrl });

  const chatTokenOrProvider = useMemo(
    () => createSessionTokenProvider(user.id!, tokenEnvironment) ?? userToken,
    [user.id, tokenEnvironment, userToken],
  );
  const chatClient = useCreateStreamChatClient({
    apiKey,
    tokenOrProvider: chatTokenOrProvider,
    userData: {
      id: '!anon',
      ...(user as Omit<User, 'type' | 'push_notifications'>),
      language: user.language as TranslationLanguage | undefined,
    },
  });

  const { call, callError, e2eeControls } = useLobbyCall({
    client,
    callId,
    callType,
    userId: user.id,
    e2eeEnabled,
    initialEncryptionKey,
  });

  // apple-itunes-app meta-tag is used to open the app from the browser
  // we need to update the app-argument to the current URL so that the app
  // can open the correct call
  useEffect(() => {
    const appleItunesAppMeta = document
      .getElementsByTagName('meta')
      .namedItem('apple-itunes-app');
    if (appleItunesAppMeta) {
      appleItunesAppMeta.setAttribute(
        'content',
        `app-id=1644313060, app-argument=${window.location.href
          .replace('http://', 'streamvideo://')
          .replace('https://', 'streamvideo://')}`,
      );
    }
  }, []);

  useGleap(gleapApiKey, client, call, user);

  if (!client || !call) return null;

  if (callError) {
    return (
      <div className="str-video__call">
        <div className="str-video__call__loading-screen">
          <div className="rd__call-not-found">
            Call not found.
            <br />
            It may have already ended, or the call ID is incorrect.
            <button
              className="rd__button rd__button--secondary rd__button--large"
              onClick={() => {
                router.push('/');
              }}
            >
              Join another call
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <StreamVideo
      client={client}
      language={language}
      translations={appTranslations}
    >
      <LobbyE2EEContext.Provider value={e2eeControls}>
        <CallScope
          call={call}
          chatClient={chatClient}
          segmentationModel={segmentationModel}
        />
      </LobbyE2EEContext.Provider>
    </StreamVideo>
  );
};

export default CallRoom;

export const getServerSideProps = getServerSideCredentialsPropsWithOptions({
  signInAutomatically: true,
});
