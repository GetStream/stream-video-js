import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import type { Call } from '@stream-io/video-react-sdk';
import {
  CallingState,
  HlsVideo,
  LivestreamLayout,
  LoadingIndicator,
  StreamCall,
  StreamVideo,
  StreamVideoClient,
  useCallCallingState,
  useHlsPlaybackState,
  usePlaybackType,
} from '@stream-io/video-react-sdk';
import { createSessionTokenProvider } from '../../helpers/sessionToken';
import {
  getServerSideCredentialsPropsWithOptions,
  type ServerSideCredentialsProps,
} from '../../lib/getServerSideCredentialsProps';

/**
 * Joins a livestream as a viewer that supports HLS, and plays what the
 * backend grants: HLS or WebRTC. Use `?user_id=…` to join as another user.
 */
export default function HlsViewerPage(props: ServerSideCredentialsProps) {
  const { apiKey, user, userToken, tokenEnvironment } = props;
  const router = useRouter();
  const callId = router.query.callId as string;
  const callType = (router.query.type as string) || 'livestream';
  const [client, setClient] = useState<StreamVideoClient>();
  const [call, setCall] = useState<Call>();

  useEffect(() => {
    const _client = new StreamVideoClient({
      apiKey,
      user: { id: user.id!, name: user.name },
      token: userToken,
      tokenProvider: createSessionTokenProvider(user.id!, tokenEnvironment),
    });
    const _call = _client.call(callType, callId);
    setClient(_client);
    setCall(_call);
    window.client = _client;
    window.call = _call;
    _call
      .join({ enableHlsPlayback: true })
      .catch((err) => console.error('Failed to join', err));
    return () => {
      _call
        .leave()
        .catch(() => {})
        .finally(() => _client.disconnectUser());
    };
  }, [apiKey, user, userToken, tokenEnvironment, callType, callId]);

  if (!client || !call) return null;

  return (
    <StreamVideo client={client}>
      <StreamCall call={call}>
        <Viewer />
      </StreamCall>
    </StreamVideo>
  );
}

const Viewer = () => {
  const callingState = useCallCallingState();
  const playback = usePlaybackType();
  const { error } = useHlsPlaybackState();

  if (callingState !== CallingState.JOINED) {
    return (
      <div style={{ height: '100dvh', display: 'grid', placeItems: 'center' }}>
        <div style={{ transform: 'scale(3)' }}>
          <LoadingIndicator />
        </div>
      </div>
    );
  }
  if (playback.type !== 'hls') return <LivestreamLayout />;

  return (
    <div style={{ height: '100dvh', display: 'flex', flexDirection: 'column' }}>
      {error && <p>Error: {error.code}</p>}
      <HlsVideo style={{ flex: 1, minHeight: 0, background: '#000' }} />
    </div>
  );
};

export const getServerSideProps = getServerSideCredentialsPropsWithOptions({
  signInAutomatically: true,
});
