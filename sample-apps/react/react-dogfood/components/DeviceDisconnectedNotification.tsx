import type { PropsWithChildren } from 'react';
import { useCallback, useEffect, useState } from 'react';
import { Notification, useCall } from '@stream-io/video-react-sdk';
import { useAppI18n } from '../hooks/useAppI18n';
import type {
  DeviceDisconnectedEvent,
  LooseTranslateFunction,
} from '@stream-io/video-react-sdk';

const getDeviceDisconnectedMessage = (
  kinds: Set<MediaDeviceKind>,
  t: LooseTranslateFunction,
) => {
  const hasAudio = kinds.has('audioinput');
  const hasVideo = kinds.has('videoinput');

  if (hasAudio && hasVideo) {
    return t(
      'notification.deviceDisconnected.micAndCamera.text',
      'Your microphone and camera were disconnected. Please check your setup.',
    );
  }
  if (hasAudio) {
    return t(
      'notification.deviceDisconnected.microphone.text',
      'Your microphone was disconnected. Please check your setup.',
    );
  }
  if (hasVideo) {
    return t(
      'notification.deviceDisconnected.camera.text',
      'Your camera was disconnected. Please check your setup.',
    );
  }

  return t(
    'notification.deviceDisconnected.device.text',
    'Your device was disconnected. Please check your setup.',
  );
};

export type DeviceDisconnectedNotificationProps = {
  text?: string;
  className?: string;
};

export const DeviceDisconnectedNotification = ({
  children,
  text,
  className,
}: PropsWithChildren<DeviceDisconnectedNotificationProps>) => {
  const call = useCall();
  const { t } = useAppI18n();
  const [disconnectedDevices, setDisconnectedDevices] = useState(
    () => new Set<MediaDeviceKind>(),
  );

  useEffect(() => {
    if (!call) return;

    return call.on(
      'device.disconnected',
      ({ type, status, kind }: DeviceDisconnectedEvent) => {
        if (type !== 'device.disconnected' || status !== 'enabled') return;

        setDisconnectedDevices((prev) => new Set(prev).add(kind));
      },
    );
  }, [call]);

  const close = useCallback(() => setDisconnectedDevices(new Set()), []);

  const message = text ?? getDeviceDisconnectedMessage(disconnectedDevices, t);

  return (
    <Notification
      state="error"
      isVisible={disconnectedDevices.size > 0}
      placement="top-start"
      message={message}
      className={className}
      close={close}
    >
      {children}
    </Notification>
  );
};
