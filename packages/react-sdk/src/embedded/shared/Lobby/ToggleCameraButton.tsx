import { forwardRef } from 'react';

import { useCameraState } from '@stream-io/video-react-bindings';
import type { ToggleMenuButtonProps } from '../../../components';
import { Icon, MenuToggle, MenuVisualType } from '../../../components';
import { CameraMenuWithBlur } from '../BlurToggleButton/BlurToggleButton';

const ToggleMenuButton = forwardRef<HTMLButtonElement, ToggleMenuButtonProps>(
  function ToggleMenuButtonRender(props, ref) {
    const { selectedDevice: selectedCamera, devices: cameras } =
      useCameraState();

    return (
      <button ref={ref} className="str-video__embedded-lobby__device-button">
        <Icon
          className="str-video__embedded-lobby__device-button-icon"
          icon="camera"
        />
        <span className="str-video__embedded-lobby__device-button-label">
          {cameras?.find((c: MediaDeviceInfo) => c.deviceId === selectedCamera)
            ?.label || 'Default'}
        </span>
        <Icon icon={props.menuShown ? 'chevron-down' : 'chevron-up'} />
      </button>
    );
  },
);

export const ToggleCameraButton = () => {
  return (
    <MenuToggle
      placement="top-start"
      ToggleButton={ToggleMenuButton}
      visualType={MenuVisualType.MENU}
    >
      <CameraMenuWithBlur />
    </MenuToggle>
  );
};
