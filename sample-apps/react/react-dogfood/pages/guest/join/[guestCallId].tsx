import type { INoiseCancellation } from '@stream-io/audio-filters-web';
import type { Call, User, UserResponse } from '@stream-io/video-react-sdk';
import {
  BackgroundFiltersProvider,
  Browsers,
  CallingState,
  NoiseCancellationProvider,
  StreamCall,
  StreamVideo,
  useCallCustomData,
} from '@stream-io/video-react-sdk';
import type { GetServerSidePropsContext } from 'next';
import Head from 'next/head';
import { useRouter } from 'next/router';
import { useEffect, useMemo, useRef, useState } from 'react';
import { MeetingUI } from '../../../components';
import type { UserMode } from '../../../components/Lobby';
import { useSettings } from '../../../context/SettingsContext';
import { getSegmentationModelUrl } from '../../../hooks';
import { getNoiseCancellationOptions } from '../../../helpers/noiseCancellation';
import { useAppClient } from '../../../hooks/useAppClient';
import { useGleap } from '../../../hooks/useGleap';
import { getAppSession, redirectToSignIn } from '../../../lib/session';
import { isStaffOnlyDeployment } from '../../../lib/tokenPolicy';

type GuestCallRoomProps = {
  user: UserResponse;
  apiKey: string;
  gleapApiKey?: string;
};

const basePath = process.env.NEXT_PUBLIC_BASE_PATH || '';

const HeadComponent = ({ callId }: { callId: string }) => {
  const customData = useCallCustomData();

  return (
    <Head>
      <title>Stream Calls (Guest): {customData.name || callId}</title>
      <meta name="viewport" content="initial-scale=1.0, width=device-width" />
    </Head>
  );
};

export default function GuestCallRoom(props: GuestCallRoomProps) {
  const { apiKey, user, gleapApiKey } = props;
  const {
    settings: { segmentationModel, noiseCancellationModel: liveNcModel },
  } = useSettings();
  // Read once: changing the setting mid-call applies on the next join.
  const [noiseCancellationModel] = useState(() => liveNcModel);

  const router = useRouter();
  const callId = router.query['guestCallId'] as string;
  const callType = (router.query['type'] as string) || 'default';
  const mode = (router.query['mode'] as UserMode) || 'anon';
  const guestUserId = (router.query['guest_user_id'] as string) || 'Guest';

  const userToConnect = useMemo<User>(
    () =>
      mode === 'anon'
        ? { type: 'anonymous' }
        : { id: guestUserId, name: guestUserId, type: 'guest' },
    [guestUserId, mode],
  );
  const client = useAppClient(
    { apiKey, user: userToConnect },
    { disconnectOnUnmount: true },
  );

  const [call, setCall] = useState<Call>();
  useEffect(() => {
    const _call = client?.call(callType, callId, { reuseInstance: true });
    // Web Audio playback is off by default in the SDK; dogfood enables it on WebKit.
    _call?.dynascaleManager?.setUseWebAudio(Browsers.isWebKit());
    setCall(_call);

    window.call = _call;

    return () => {
      if (_call?.state.callingState !== CallingState.LEFT) {
        _call?.leave();
      }
      setCall(undefined);
    };
  }, [client, callType, callId]);

  useEffect(() => {
    call?.getOrCreate().catch((err) => {
      console.error(`Failed to get or create call`, err);
    });
  }, [call]);

  useGleap(gleapApiKey, client, call, user);

  const [noiseCancellation, setNoiseCancellation] =
    useState<INoiseCancellation>();
  const ncLoader = useRef<Promise<void>>(undefined);
  useEffect(() => {
    const load = (ncLoader.current || Promise.resolve())
      .then(() => import('@stream-io/audio-filters-web'))
      .then(({ NoiseCancellation }) => {
        console.info(
          '[dogfood] noise cancellation model:',
          noiseCancellationModel,
        );
        setNoiseCancellation(
          new NoiseCancellation(
            getNoiseCancellationOptions(noiseCancellationModel),
          ),
        );
      });
    return () => {
      ncLoader.current = load.then(() => setNoiseCancellation(undefined));
    };
  }, [noiseCancellationModel]);

  if (!client || !call) {
    return null;
  }
  return (
    <>
      <StreamVideo client={client}>
        <StreamCall call={call}>
          <HeadComponent callId={callId} />
          <BackgroundFiltersProvider
            modelFilePath={getSegmentationModelUrl(segmentationModel)}
            backgroundImages={[
              `${basePath}/backgrounds/amsterdam-1.jpg`,
              `${basePath}/backgrounds/amsterdam-2.jpg`,
              `${basePath}/backgrounds/boulder-1.jpg`,
              `${basePath}/backgrounds/boulder-2.jpg`,
              `${basePath}/backgrounds/gradient-1.jpg`,
              `${basePath}/backgrounds/gradient-2.jpg`,
              `${basePath}/backgrounds/gradient-3.jpg`,
            ]}
          >
            {noiseCancellation && (
              <NoiseCancellationProvider noiseCancellation={noiseCancellation}>
                <MeetingUI mode={mode} />
              </NoiseCancellationProvider>
            )}
          </BackgroundFiltersProvider>
        </StreamCall>
      </StreamVideo>
    </>
  );
}

export const getServerSideProps = async (
  context: GetServerSidePropsContext,
) => {
  if (isStaffOnlyDeployment() && !(await getAppSession(context))) {
    return redirectToSignIn(context.resolvedUrl);
  }

  const apiKey = process.env.STREAM_API_KEY as string;
  const gleapApiKey = (process.env.GLEAP_API_KEY as string | undefined) || null;
  const user: User = {
    id: `anonymous-${Math.random().toString(36).substring(2, 15)}`,
    custom: {},
    language: '',
  };

  return {
    props: {
      user,
      apiKey,
      gleapApiKey,
    },
  };
};
