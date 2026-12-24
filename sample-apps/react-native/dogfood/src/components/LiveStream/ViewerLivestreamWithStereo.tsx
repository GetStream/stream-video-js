import React from 'react';
import { StyleSheet, View } from 'react-native';
import {
  usePlaybackType,
  useTheme,
  ViewerLivestream,
  type ViewerLivestreamProps,
} from '@stream-io/video-react-native-sdk';
import {
  ViewerStatusPanel,
  type ViewerStatusPanelProps,
} from '@stream-io/video-react-native-sdk/src/components/Livestream/ViewerLivestream/ViewerStatusPanel';
import { StereoPlaybackButton } from './StereoPlaybackButton';

/** The SDK's status panel with the stereo button above it, on the right. */
const ViewerStatusPanelWithStereo = ({
  style,
  ...props
}: ViewerStatusPanelProps) => {
  const {
    theme: { primitives, viewerLivestreamStatusPanel },
  } = useTheme();
  // HLS is played by a video player, which the stereo choice doesn't reach.
  const isHls = usePlaybackType().type === 'hls';

  return (
    <View style={style} pointerEvents="box-none">
      {props.showControls && !isHls && (
        <View
          style={[styles.stereo, { paddingRight: primitives.spacingXs }]}
          pointerEvents="box-none"
        >
          <StereoPlaybackButton
            audioRole="listener"
            style={viewerLivestreamStatusPanel.button}
          />
        </View>
      )}
      <ViewerStatusPanel {...props} style={styles.panel} />
    </View>
  );
};

/** The SDK's viewer screen with a stereo button. */
export const ViewerLivestreamWithStereo = (props: ViewerLivestreamProps) => (
  <ViewerLivestream
    {...props}
    ViewerStatusPanel={ViewerStatusPanelWithStereo}
  />
);

const styles = StyleSheet.create({
  stereo: {
    alignItems: 'flex-end',
  },
  // the wrapper is already placed on the screen
  panel: {
    left: 0,
    right: 0,
    bottom: 0,
  },
});
