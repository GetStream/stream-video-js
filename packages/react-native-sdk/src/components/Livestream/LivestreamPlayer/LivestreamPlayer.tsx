import type { PropsWithChildren } from 'react';
import type React from 'react';
import { useEffect, useState } from 'react';
import {
  ViewerLivestream as DefaultViewerLivestream,
  type ViewerLivestreamProps,
} from '../ViewerLivestream';
import type { Call } from '@stream-io/video-client';
import { CallingState, videoLoggerSystem } from '@stream-io/video-client';
import { StreamCall } from '../../../providers/StreamCall';
import { useStreamVideoClient } from '@stream-io/video-react-bindings';
import type { Insets } from '../../../theme/types';

export type LivestreamPlayerProps = {
  /**
   * The call type. Usually `livestream`.
   */
  callType: string;
  /**
   * The call ID.
   */
  callId: string;
  /**
   * Component to override the ViewerLivestream component used under the hood.
   * **Default** [ViewerLivestream](https://github.com/GetStream/stream-video-js/blob/main/packages/react-native-sdk/src/components/Livestream/ViewerLivestream/ViewerLivestream.tsx)
   */
  ViewerLivestream?: React.ComponentType<ViewerLivestreamProps>;

  /**
   * Determines when the viewer joins the call.
   *
   * `"asap"` behavior means joining the call as soon as it is possible
   * (either the `join_ahead_time_seconds` setting allows it, or the user
   * has the capability to join backstage).
   *
   * `"live"` behavior means joining the call when it goes live.
   *
   * @default "asap"
   */
  joinBehavior?: 'asap' | 'live';
  /**
   * Allows the viewer to watch the livestream over HLS instead of WebRTC.
   *
   * @default false
   */
  enableHlsPlayback?: boolean;
  /**
   * Safe-area insets, applied to the ViewerLivestream component.
   */
  insets?: Insets;
};

export const LivestreamPlayer = ({
  callType,
  callId,
  ViewerLivestream = DefaultViewerLivestream,
  joinBehavior = 'asap',
  enableHlsPlayback = false,
  children,
  insets,
}: PropsWithChildren<LivestreamPlayerProps>) => {
  const client = useStreamVideoClient();

  const [call, setCall] = useState<Call>();

  useEffect(() => {
    if (!client) {
      return;
    }
    const myCall = client.call(callType, callId);
    setCall(myCall);
    return () => {
      if (myCall.state.callingState !== CallingState.LEFT) {
        myCall.leave().catch((e) => {
          const logger = videoLoggerSystem.getLogger('LivestreamPlayer');
          logger.error('Error leaving call:', e);
        });
      }
      setCall(undefined);
    };
  }, [callId, callType, client]);

  useEffect(() => {
    return () => {
      // this handles unmount on metro reloads
      if (call?.state.callingState !== CallingState.LEFT) {
        call?.leave().catch((e) => {
          const logger = videoLoggerSystem.getLogger('LivestreamPlayer');
          logger.error('Error leaving call:', e);
        });
      }
    };
  }, [call]);

  if (!call) {
    return null;
  }

  return (
    <StreamCall call={call}>
      <ViewerLivestream
        joinBehavior={joinBehavior}
        enableHlsPlayback={enableHlsPlayback}
        insets={insets}
      />
      {children}
    </StreamCall>
  );
};
