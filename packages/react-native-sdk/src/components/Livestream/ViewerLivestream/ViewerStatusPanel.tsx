import type { StyleProp, ViewStyle } from 'react-native';
import { StyleSheet, View } from 'react-native';
import {
  useIsCallHLSBroadcastingInProgress,
  useIsCallLive,
  usePlaybackType,
} from '@stream-io/video-react-bindings';
import { ControlButtonIcon, Maximize } from '../../../icons';
import { VolumeOff, VolumeOn } from '../../../icons/LivestreamControls';
import { useTheme } from '../../../contexts';
import { callManager } from '../../../modules/call-manager';
import { FollowerCount } from '../LivestreamTopView/FollowerCount';
import { LiveIndicator } from '../LivestreamTopView/LiveIndicator';
import { CallControlsButton } from '../../Call/CallControls/Buttons/CallControlsButton';

export type ViewerStatusPanelProps = {
  humanizeFollowerCount?: boolean;
  showControls: boolean;
  isMuted: boolean;
  setIsMuted: (muted: boolean) => void;
  setShowControls: (show: boolean) => void;
  style?: StyleProp<ViewStyle>;
};

export const ViewerStatusPanel = ({
  humanizeFollowerCount = true,
  showControls,
  isMuted,
  setIsMuted,
  setShowControls,
  style,
}: ViewerStatusPanelProps) => {
  const isCallLive = useIsCallLive();
  const isBroadcasting = useIsCallHLSBroadcastingInProgress();
  const liveOrBroadcasting = isCallLive || isBroadcasting;

  const isHls = usePlaybackType().type === 'hls';

  const {
    theme: { viewerLivestreamStatusPanel },
  } = useTheme();

  const toggleControls = () => {
    setShowControls(!showControls);
  };

  const toggleAudio = () => {
    const shouldMute = !isMuted;
    // HLS is muted by its player, through `setIsMuted`
    if (!isHls) {
      callManager.speaker.setMute(shouldMute);
    }
    setIsMuted(shouldMute);
  };

  if (!showControls) {
    return null;
  }

  return (
    <View
      style={[styles.container, viewerLivestreamStatusPanel.container, style]}
    >
      <View
        style={[styles.leftElement, viewerLivestreamStatusPanel.leftElement]}
      >
        <LiveIndicator isLive={liveOrBroadcasting} />
        <FollowerCount humanizeParticipantCount={humanizeFollowerCount} />
      </View>

      <View
        style={[styles.rightElement, viewerLivestreamStatusPanel.rightElement]}
      >
        <CallControlsButton
          style={viewerLivestreamStatusPanel.button}
          onPress={toggleAudio}
        >
          <ControlButtonIcon icon={isMuted ? VolumeOff : VolumeOn} />
        </CallControlsButton>

        <CallControlsButton
          style={viewerLivestreamStatusPanel.button}
          onPress={toggleControls}
        >
          <ControlButtonIcon icon={Maximize} />
        </CallControlsButton>
      </View>
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    flexDirection: 'row',
    justifyContent: 'space-between',
  },
  leftElement: {
    flexDirection: 'row',
    alignItems: 'center',
  },
  rightElement: {
    flexDirection: 'row',
    alignItems: 'center',
  },
});
