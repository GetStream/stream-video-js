import { OwnCapability, SfuModels } from '@stream-io/video-client';
import {
  Restricted,
  type UseInputMediaDeviceOptions,
  useLocalParticipant,
  useMicrophoneState,
  useRequestPermission,
} from '@stream-io/video-react-bindings';
import { useI18n } from '../../i18n';
import clsx from 'clsx';
import { Badge } from '../Badge';
import type { CompositeButtonProps } from '../Button';
import { CompositeButton } from '../Button';
import { DeviceSelectorAudioInput } from '../DeviceSettings';
import { PermissionNotification } from '../Notification';
import { Icon } from '../Icon';
import { WithTooltip } from '../Tooltip';
import { useState } from 'react';
import type { PropsWithErrorHandler } from '../../utilities/callControlHandler';
import { createCallControlHandler } from '../../utilities/callControlHandler';

export type ToggleAudioPreviewButtonProps = PropsWithErrorHandler<
  Pick<
    CompositeButtonProps,
    'caption' | 'Menu' | 'menuPlacement' | 'onMenuToggle'
  > &
    UseInputMediaDeviceOptions
>;

export const ToggleAudioPreviewButton = (
  props: ToggleAudioPreviewButtonProps,
) => {
  const {
    caption,
    Menu = DeviceSelectorAudioInput,
    menuPlacement = 'top',
    onMenuToggle,
    optimisticUpdates,
    ...restCompositeButtonProps
  } = props;
  const { t } = useI18n();
  const {
    microphone,
    hasBrowserPermission,
    isBrowserPermissionBlocked,
    isPromptingPermission,
    optionsAwareIsMute,
    isTogglePending,
  } = useMicrophoneState({ optimisticUpdates });
  const localParticipant = useLocalParticipant();
  const isSystemMuted = !!localParticipant?.interruptedTracks?.includes(
    SfuModels.TrackType.AUDIO,
  );
  const [tooltipDisabled, setTooltipDisabled] = useState(false);
  const handleClick = createCallControlHandler(props, () =>
    microphone.toggle(),
  );

  return (
    <WithTooltip
      title={
        isPromptingPermission
          ? t('common.waitingForPermission.title', 'Waiting for permission')
          : !hasBrowserPermission
            ? t(
                'callControls.toggleAudioButton.checkBrowserAudioPermissions.title',
                'Check your browser audio permissions',
              )
            : isSystemMuted
              ? t(
                  'callControls.toggleAudioButton.microphonePausedBySystem.title',
                  'Microphone is paused by your system',
                )
              : (caption ??
                t('callControls.toggleAudioButton.mic.title', 'Mic'))
      }
      tooltipDisabled={tooltipDisabled}
    >
      <CompositeButton
        active={optionsAwareIsMute}
        caption={caption}
        aria-label={
          caption ||
          t(
            'callControls.toggleAudioButton.muteMicrophone.ariaLabel',
            'Mute microphone',
          )
        }
        className={clsx(
          !hasBrowserPermission && 'str-video__device-unavailable',
        )}
        variant={optionsAwareIsMute ? 'destructive' : 'secondary'}
        disabled={
          isBrowserPermissionBlocked || (!optimisticUpdates && isTogglePending)
        }
        data-testid={
          optionsAwareIsMute
            ? 'preview-audio-unmute-button'
            : 'preview-audio-mute-button'
        }
        onClick={handleClick}
        Menu={Menu}
        menuPlacement={menuPlacement}
        {...restCompositeButtonProps}
        onMenuToggle={(shown) => {
          setTooltipDisabled(shown);
          onMenuToggle?.(shown);
        }}
      >
        <Icon icon={!optionsAwareIsMute ? 'mic' : 'mic-off'} />
        {isPromptingPermission ? (
          <Badge variant="error" icon="question-mark-fill" />
        ) : !hasBrowserPermission || isSystemMuted ? (
          <Badge variant="error" icon="exclamation-mark-fill" />
        ) : null}
      </CompositeButton>
    </WithTooltip>
  );
};

export type ToggleAudioPublishingButtonProps = PropsWithErrorHandler<
  Pick<
    CompositeButtonProps,
    'caption' | 'Menu' | 'menuPlacement' | 'onMenuToggle'
  > &
    UseInputMediaDeviceOptions
>;

export const ToggleAudioPublishingButton = (
  props: ToggleAudioPublishingButtonProps,
) => {
  const { t } = useI18n();
  const {
    caption,
    Menu = <DeviceSelectorAudioInput visualType="list" />,
    menuPlacement = 'top',
    onMenuToggle,
    optimisticUpdates,
    ...restCompositeButtonProps
  } = props;

  const { hasPermission, requestPermission, isAwaitingPermission } =
    useRequestPermission('send-audio');

  const {
    microphone,
    hasBrowserPermission,
    isBrowserPermissionBlocked,
    isPromptingPermission,
    isTogglePending,
    optionsAwareIsMute,
  } = useMicrophoneState({ optimisticUpdates });
  const localParticipant = useLocalParticipant();
  const isSystemMuted = !!localParticipant?.interruptedTracks?.includes(
    SfuModels.TrackType.AUDIO,
  );

  const [tooltipDisabled, setTooltipDisabled] = useState(false);
  const handleClick = createCallControlHandler(props, async () => {
    if (!hasPermission) {
      await requestPermission();
    } else {
      await microphone.toggle();
    }
  });

  return (
    <Restricted requiredGrants={[OwnCapability.SEND_AUDIO]}>
      <PermissionNotification
        permission={OwnCapability.SEND_AUDIO}
        isAwaitingApproval={isAwaitingPermission}
        messageApproved={t(
          'callControls.toggleAudioButton.permissionGranted.text',
          'You can now speak.',
        )}
        messageAwaitingApproval={t(
          'callControls.toggleAudioButton.awaitingApproval.text',
          'Awaiting for an approval to speak.',
        )}
        messageRevoked={t(
          'callControls.toggleAudioButton.permissionRevoked.text',
          'You can no longer speak.',
        )}
      >
        <WithTooltip
          title={
            isPromptingPermission
              ? t('common.waitingForPermission.title', 'Waiting for permission')
              : !hasPermission
                ? t(
                    'callControls.toggleAudioButton.noPermissionToShareAudio.title',
                    'You have no permission to share your audio',
                  )
                : !hasBrowserPermission
                  ? t(
                      'callControls.toggleAudioButton.checkBrowserMicPermissions.title',
                      'Check your browser mic permissions',
                    )
                  : isSystemMuted
                    ? t(
                        'callControls.toggleAudioButton.microphonePausedBySystem.title',
                        'Microphone is paused by your system',
                      )
                    : (caption ??
                      t('callControls.toggleAudioButton.mic.title', 'Mic'))
          }
          tooltipDisabled={tooltipDisabled}
        >
          <CompositeButton
            active={optionsAwareIsMute}
            caption={caption}
            aria-label={
              caption ||
              t(
                'callControls.toggleAudioButton.muteMicrophone.ariaLabel',
                'Mute microphone',
              )
            }
            variant={optionsAwareIsMute ? 'destructive' : 'secondary'}
            disabled={
              isBrowserPermissionBlocked ||
              !hasPermission ||
              // disable button while the toggle action is pending when not using optimistic updates
              (!optimisticUpdates && isTogglePending)
            }
            data-testid={
              optionsAwareIsMute ? 'audio-unmute-button' : 'audio-mute-button'
            }
            onClick={handleClick}
            Menu={Menu}
            menuPlacement={menuPlacement}
            menuOffset={16}
            {...restCompositeButtonProps}
            onMenuToggle={(shown) => {
              setTooltipDisabled(shown);
              onMenuToggle?.(shown);
            }}
          >
            <Icon icon={optionsAwareIsMute ? 'mic-off' : 'mic'} />
            {isPromptingPermission ? (
              <Badge variant="error" icon="question-mark-fill" />
            ) : !hasBrowserPermission || !hasPermission || isSystemMuted ? (
              <Badge variant="error" icon="exclamation-mark-fill" />
            ) : null}
          </CompositeButton>
        </WithTooltip>
      </PermissionNotification>
    </Restricted>
  );
};
