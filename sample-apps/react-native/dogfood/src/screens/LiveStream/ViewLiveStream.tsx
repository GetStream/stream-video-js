import {
  callManager,
  StreamCall,
  useHlsPlaybackState,
  usePlaybackType,
  useStreamVideoClient,
  videoLoggerSystem,
} from '@stream-io/video-react-native-sdk';
import React, { PropsWithChildren, useEffect } from 'react';
import { NativeStackScreenProps } from '@react-navigation/native-stack';
import { LiveStreamParamList } from '../../../types';
import { useSetCall } from '../../hooks/useSetCall';
import { LivestreamPlayer } from '@stream-io/video-react-native-sdk/src/components';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { ViewerLivestreamWithStereo } from '../../components/LiveStream/ViewerLivestreamWithStereo';

type ViewerLiveStreamScreenProps = NativeStackScreenProps<
  LiveStreamParamList,
  'ViewerLiveStream'
>;

const logger = videoLoggerSystem.getLogger('ViewLiveStream');

export const ViewLiveStreamWrapper = ({
  route,
  children,
}: PropsWithChildren<ViewerLiveStreamScreenProps>) => {
  // The `StreamVideo` wrapper for this client is defined in `App.tsx` of the app.
  const client = useStreamVideoClient();
  const {
    params: { callId },
  } = route;
  /**
   * We create a call using the logged in client in the app since we need to get the call live status.
   */
  const call = useSetCall(callId, 'livestream', client);

  if (!call) {
    return null;
  }

  return <StreamCall call={call}>{children}</StreamCall>;
};

export const ViewLiveStreamChildren = ({
  route,
}: ViewerLiveStreamScreenProps) => {
  const {
    params: { callId, enableHlsPlayback },
  } = route;
  const insets = useSafeAreaInsets();
  const playbackType = usePlaybackType();
  const { state: hlsState, error: hlsError } = useHlsPlaybackState();

  useEffect(() => {
    callManager.start({ audioRole: 'listener' });
    return () => {
      callManager.stop();
    };
  }, []);

  useEffect(() => {
    if (playbackType.type === 'hls') {
      logger.debug(`Playback: hls (${playbackType.playlistUrl})`);
    } else {
      logger.debug(`Playback: ${playbackType.type}`);
    }
  }, [playbackType]);

  useEffect(() => {
    if (hlsState) logger.debug(`HLS playback state: ${hlsState}`);
  }, [hlsState]);

  useEffect(() => {
    if (hlsError) {
      logger.warn(`HLS playback failed: ${hlsError.code}`, hlsError);
    }
  }, [hlsError]);

  return (
    <LivestreamPlayer
      callId={callId}
      callType="livestream"
      enableHlsPlayback={enableHlsPlayback}
      insets={insets}
      ViewerLivestream={ViewerLivestreamWithStereo}
    />
  );
};

export const ViewLiveStreamScreen = ({
  navigation,
  route,
}: ViewerLiveStreamScreenProps) => {
  return (
    <ViewLiveStreamWrapper navigation={navigation} route={route}>
      <ViewLiveStreamChildren navigation={navigation} route={route} />
    </ViewLiveStreamWrapper>
  );
};
