import { useEffect, useState } from 'react';
import {
  PaginatedGridLayout,
  StreamCall,
  useIsCallLive,
  useStreamVideoClient,
} from '@stream-io/video-react-sdk';
import { ViewerHeader } from './ui/ViewerHeader';
import { ViewerControls } from './ui/ViewerControls';
import { useSetCall } from '../hooks/useSetCall';
import { Lobby } from './ui/Lobby';
import { VideoClientProvider } from '../VideoClientProvider';

export const WebRTCLivestream = () => {
  return (
    <VideoClientProvider isAnon>
      <AnonymousViewer />
    </VideoClientProvider>
  );
};

const AnonymousViewer = () => {
  // comes from the call of the signed-in user, provided by `Viewers`
  const isLive = useIsCallLive();
  const client = useStreamVideoClient();
  const call = useSetCall(client);
  const [autoJoin, setAutoJoin] = useState(false);

  useEffect(() => {
    if (!(call && autoJoin)) {
      return;
    }
    call.join().catch((error) => console.error('Error joining call', error));
  }, [call, autoJoin]);

  return (
    <>
      {(!autoJoin || !isLive) && (
        <Lobby
          autoJoin={autoJoin}
          isStreaming={isLive}
          setAutoJoin={setAutoJoin}
        />
      )}
      {call && isLive && autoJoin && (
        <StreamCall call={call}>
          <WebRTCLivestreamUI />
        </StreamCall>
      )}
    </>
  );
};

const WebRTCLivestreamUI = () => {
  return (
    <>
      <ViewerHeader />
      <PaginatedGridLayout />
      <ViewerControls />
    </>
  );
};
