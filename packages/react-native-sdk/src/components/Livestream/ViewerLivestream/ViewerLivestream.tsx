import React, { useCallback, useEffect, useState } from 'react';
import { StyleSheet, View } from 'react-native';
import { useTheme } from '../../../contexts';
import {
  ViewerLivestreamTopView as DefaultViewerLivestreamTopView,
  type ViewerLivestreamTopViewProps,
} from '../LivestreamTopView/ViewerLivestreamTopView';
import type { ViewerLeaveStreamButtonProps } from '../LivestreamControls/ViewerLeaveStreamButton';
import {
  LivestreamLayout as DefaultLivestreamLayout,
  type LivestreamLayoutProps,
} from '../LivestreamLayout';
import {
  useCall,
  useHasOngoingScreenShare,
  useParticipants,
  useCallCallingState,
  useCallEndedAt,
  useIsCallLive,
  useOwnCapabilities,
  useCallStartsAt,
  useCallSettings,
  usePlaybackType,
} from '@stream-io/video-react-bindings';
import {
  FloatingParticipantView as DefaultFloatingParticipantView,
  type FloatingParticipantViewProps,
  ParticipantVideoFallback,
  type ParticipantVideoFallbackProps,
  VideoRenderer,
  type VideoRendererProps,
} from '../../Participant';
import {
  CallingState,
  hasVideo,
  videoLoggerSystem,
} from '@stream-io/video-client';
import { CallEndedView } from '../LivestreamPlayer/LivestreamEnded';
import { ViewerLobby } from './ViewerLobby';
import {
  ViewerStatusPanel as DefaultViewerStatusPanel,
  type ViewerStatusPanelProps,
} from './ViewerStatusPanel';
import { Z_INDEX } from '../../../constants';
import { ViewerLivestreamOverlay } from './ViewerLivestreamOverlay';
import type { Insets } from '../../../theme/types';
import { HlsVideo } from '../HlsVideo';

/**
 * Props for the ViewerLivestream component.
 */
export type ViewerLivestreamProps = Omit<
  ViewerLivestreamTopViewProps,
  'showControls' | 'onLayout'
> &
  ViewerLeaveStreamButtonProps & {
    /**
     * Component to customize the top view at the viewer's live stream.
     */
    ViewerLivestreamTopView?: React.ComponentType<ViewerLivestreamTopViewProps> | null;
    /**
     * Component to customize the live stream video layout.
     */
    LivestreamLayout?: React.ComponentType<LivestreamLayoutProps> | null;
    /**
     * Component to customize the FloatingParticipantView when screen is shared.
     */
    FloatingParticipantView?: React.ComponentType<FloatingParticipantViewProps> | null;
    /**
     * Component to customize the status panel at the viewer's live stream.
     */
    ViewerStatusPanel?: React.ComponentType<ViewerStatusPanelProps> | null;
    /**
     * Determines when the viewer joins the call.
     *
     * `"asap"` behavior means joining the call as soon as it is possible
     * (either the `join_ahead_time_seconds` setting allows it, or the user
     * has a the capability to join backstage).
     */
    joinBehavior?: 'asap' | 'live';
    /**
     * Allows the viewer to watch the livestream over HLS instead of WebRTC.
     *
     * @default false
     */
    enableHlsPlayback?: boolean;
    /**
     * Safe-area insets, applied per child rather than to this component's container:
     * the video fills the screen, so padding an enclosing view would letterbox it.
     */
    insets?: Insets;
  };

const logger = videoLoggerSystem.getLogger('ViewerLivestream');

/**
 * The ViewerLivestream component renders the UI for the Viewer's live stream.
 */
export const ViewerLivestream = ({
  ViewerLivestreamTopView = DefaultViewerLivestreamTopView,
  ViewerStatusPanel = DefaultViewerStatusPanel,
  LivestreamLayout = DefaultLivestreamLayout,
  FloatingParticipantView = DefaultFloatingParticipantView,
  DurationBadge,
  onLeaveStreamHandler,
  joinBehavior,
  enableHlsPlayback = false,
  insets,
}: ViewerLivestreamProps) => {
  const call = useCall();
  const {
    theme: { viewerLivestream, primitives },
  } = useTheme();
  const canJoinLive = useIsCallLive();
  const callingState = useCallCallingState();
  const playbackType = usePlaybackType();
  const isHls = playbackType.type === 'hls';
  const endedAt = useCallEndedAt();
  const hasOngoingScreenShare = useHasOngoingScreenShare();
  const [currentSpeaker] = useParticipants();
  const floatingParticipant =
    hasOngoingScreenShare &&
    currentSpeaker &&
    hasVideo(currentSpeaker) &&
    currentSpeaker;
  const [hasLeft, setHasLeft] = useState(false);
  const [showControls, setShowControls] = useState(true);
  const [isPlaying, setIsPlaying] = useState(true);
  const [isMuted, setIsMuted] = useState(false);

  const canJoinEarly = useCanJoinEarly();
  const canJoinBackstage =
    useOwnCapabilities()?.includes('join-backstage') ?? false;

  const [topViewHeight, setTopViewHeight] = React.useState<number>();

  useEffect(() => {
    if (callingState === CallingState.LEFT) {
      setHasLeft(true);
    }
  }, [callingState]);

  useEffect(() => {
    const canJoinAsap = canJoinLive || canJoinEarly || canJoinBackstage;
    const join = joinBehavior ?? 'asap';
    const canJoin =
      (join === 'asap' && canJoinAsap) || (join === 'live' && canJoinLive);

    if (call && callingState === CallingState.IDLE && canJoin && !hasLeft) {
      logger.debug(
        `Joining ${call.cid} (enableHlsPlayback: ${enableHlsPlayback})`,
      );
      call
        .join({ enableHlsPlayback })
        .then(() => {
          logger.debug(
            `Joined ${call.cid} over ${call.state.playbackType.type}`,
          );
        })
        .catch((error) => {
          console.error('Failed to join call', error);
        });
    }
  }, [
    canJoinLive,
    call,
    canJoinBackstage,
    canJoinEarly,
    joinBehavior,
    callingState,
    hasLeft,
    enableHlsPlayback,
  ]);

  if (endedAt != null) {
    return (
      <View style={[styles.container, viewerLivestream.container]}>
        <CallEndedView />
      </View>
    );
  }

  if (!canJoinLive || callingState !== CallingState.JOINED) {
    return (
      <View style={[styles.container, viewerLivestream.container]}>
        <ViewerLobby
          isLive={canJoinLive}
          enableHlsPlayback={enableHlsPlayback}
        />
      </View>
    );
  }

  const statusPanelStyle = {
    bottom: (insets?.bottom ?? 0) + primitives.spacingXxs,
  };

  return (
    <View style={[styles.container, viewerLivestream.container]}>
      <View
        style={[styles.livestreamLayout, viewerLivestream.livestreamLayout]}
      >
        {isHls ? (
          <HlsVideo paused={!isPlaying} muted={isMuted} />
        ) : (
          LivestreamLayout && (
            <LivestreamLayout
              style={viewerLivestream.videoLayout}
              VideoRenderer={ViewerVideoRenderer}
            />
          )
        )}
      </View>
      {ViewerLivestreamTopView && (
        <ViewerLivestreamTopView
          DurationBadge={DurationBadge}
          showControls={showControls}
          onLayout={(event) => {
            setTopViewHeight(event.nativeEvent.layout.height);
          }}
          onLeaveStreamHandler={onLeaveStreamHandler}
          style={[styles.topView, { paddingTop: insets?.top }]}
        />
      )}
      {FloatingParticipantView &&
        floatingParticipant &&
        topViewHeight &&
        !isHls && (
          <FloatingParticipantView
            participant={floatingParticipant}
            draggableContainerStyle={[
              StyleSheet.absoluteFill,
              {
                top: topViewHeight,
                bottom: 0,
              },
            ]}
          />
        )}
      <ViewerLivestreamOverlay
        showControls={showControls}
        setShowControls={(value) => setShowControls(value)}
        isPlaying={isPlaying}
        setIsPlaying={setIsPlaying}
        bottomInset={insets?.bottom}
      />
      {ViewerStatusPanel && (
        <ViewerStatusPanel
          showControls={showControls}
          setShowControls={(value) => setShowControls(value)}
          isMuted={isMuted}
          setIsMuted={setIsMuted}
          style={[
            styles.viewerStatusPanel,
            viewerLivestream.viewerStatusPanel,
            statusPanelStyle,
          ]}
        />
      )}
    </View>
  );
};

const ViewerVideoRenderer = (props: VideoRendererProps) => {
  const {
    theme: {
      viewerLivestream: { videoRenderer, videoFallback },
    },
  } = useTheme();

  const ViewerVideoFallback = useCallback(
    (fallbackProps: ParticipantVideoFallbackProps) => (
      <ParticipantVideoFallback {...fallbackProps} style={videoFallback} />
    ),
    [videoFallback],
  );

  return (
    <VideoRenderer
      ParticipantVideoFallback={ViewerVideoFallback}
      {...props}
      style={videoRenderer}
    />
  );
};

const useCanJoinEarly = () => {
  const startsAt = useCallStartsAt();
  const settings = useCallSettings();
  const joinAheadTimeSeconds =
    settings?.backstage?.join_ahead_time_seconds ?? 0;
  const [canJoinEarly, setCanJoinEarly] = useState(() =>
    checkCanJoinEarly(startsAt, joinAheadTimeSeconds),
  );

  useEffect(() => {
    if (canJoinEarly) return;
    const handle = setInterval(() => {
      setCanJoinEarly(checkCanJoinEarly(startsAt, joinAheadTimeSeconds));
    }, 1000);

    return () => clearInterval(handle);
  }, [canJoinEarly, startsAt, joinAheadTimeSeconds]);

  return canJoinEarly;
};

const checkCanJoinEarly = (
  startsAt: Date | undefined,
  joinAheadTimeSeconds: number | undefined,
) => {
  if (!startsAt) {
    return false;
  }

  return Date.now() >= +startsAt - (joinAheadTimeSeconds ?? 0) * 1000;
};

const styles = StyleSheet.create({
  container: {
    flex: 1,
    flexDirection: 'column',
  },
  livestreamLayout: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
  },
  viewerStatusPanel: {
    position: 'absolute',
    zIndex: Z_INDEX.IN_FRONT + 2,
  },
  topView: {
    zIndex: Z_INDEX.IN_FRONT,
  },
});
