import {
  useCallSettings,
  useCameraState,
} from '@stream-io/video-react-bindings';
import { ControlButtonIcon, Video, VideoSlash } from '../../../icons';
import { CallControlsButton } from '../../Call/CallControls/Buttons/CallControlsButton';

/**
 * The LivestreamVideoControlButton controls the video stream publish/unpublish while in the livestream for the host.
 */
export const LivestreamVideoControlButton = () => {
  const { optimisticIsMute, camera } = useCameraState();
  const callSettings = useCallSettings();
  const isVideoEnabledInCall = callSettings?.video.enabled;

  const onPress = async () => {
    await camera.toggle();
  };

  if (!isVideoEnabledInCall) {
    return;
  }

  return (
    <CallControlsButton onPress={onPress}>
      <ControlButtonIcon
        icon={optimisticIsMute ? VideoSlash : Video}
        disabled={optimisticIsMute}
      />
    </CallControlsButton>
  );
};
