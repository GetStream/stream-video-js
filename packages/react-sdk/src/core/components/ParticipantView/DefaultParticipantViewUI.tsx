import type { ComponentType } from 'react';
import { forwardRef } from 'react';
import type { Placement } from '@floating-ui/react';
import {
  hasAudio,
  hasPausedTrack,
  hasScreenShare,
  hasVideo,
  SfuModels,
} from '@stream-io/video-client';
import {
  useAutoplayBlockedSessionIds,
  useCall,
  useIsAudioConnecting,
  useIsVideoConnecting,
} from '@stream-io/video-react-bindings';
import { useI18n } from '../../../i18n';
import clsx from 'clsx';

import type { ToggleMenuButtonProps } from '../../../components';
import {
  Button,
  Icon,
  IconButton,
  LoadingIndicator,
  MenuToggle,
  Notification,
} from '../../../components';
import { ParticipantActionsContextMenu as DefaultParticipantActionsContextMenu } from './ParticipantActionsContextMenu';
import { ConnectionQualityIndicator } from './ConnectionQualityIndicator';
import { Reaction } from '../../../components/Reaction';
import { useParticipantViewContext } from './ParticipantViewContext';

export type DefaultParticipantViewUIProps = {
  /**
   * Turns on/off the status indicator icons (mute, connection quality, etc...).
   */
  indicatorsVisible?: boolean;
  /**
   * Placement of the context menu component when opened
   */
  menuPlacement?: Placement;
  /**
   * Option to show/hide menu button component
   */
  showMenuButton?: boolean;
  /**
   * Custom component to render the context menu
   */
  ParticipantActionsContextMenu?: ComponentType;
  /**
   * Rendered over the tile when this participant's audio is blocked by the
   * browser's autoplay policy. Selecting it calls {@link Call.resumeAudio} to
   * unblock audio. Defaults to
   * {@link DefaultAudioBlockedNotification}; pass `null` to disable.
   */
  AudioBlockedNotification?: ComponentType | null;
};

const ToggleButton = forwardRef<HTMLButtonElement, ToggleMenuButtonProps>(
  function ToggleButtonRender(props, ref) {
    const { t } = useI18n();

    return (
      <IconButton
        className="str-video__participant-view__menu-button"
        active={props.menuShown}
        size="sm"
        variant="secondary"
        ref={ref}
        title={t('participantView.moreOptions.title', 'More options')}
        icon="ellipsis"
      />
    );
  },
);

export const DefaultScreenShareOverlay = () => {
  const call = useCall();
  const { t } = useI18n();

  const stopScreenShare = () => {
    call?.screenShare.disable().catch((err) => {
      console.error('Failed to stop screen sharing:', err);
    });
  };

  return (
    <div className="str-video__screen-share-overlay">
      <Icon icon="screen-share-off" />
      <span className="str-video__screen-share-overlay__title">
        {t(
          'common.presentingYourScreen.text',
          'You are presenting your screen',
        )}
      </span>
      <Button
        variant="destructive"
        onClick={stopScreenShare}
        className="str-video__screen-share-overlay__button"
      >
        <Icon icon="close" />{' '}
        {t('participantView.stopScreenSharing.label', 'Stop Screen Sharing')}
      </Button>
    </div>
  );
};

/**
 * Rendered over a remote participant's tile when the browser's autoplay policy
 * has blocked their audio. Selecting it calls `call.resumeAudio()`, unblocking
 * every blocked element at once.
 */
export const DefaultAudioBlockedNotification = () => {
  const call = useCall();
  const { t } = useI18n();

  return (
    <button
      type="button"
      className="str-video__audio-blocked-notification"
      onClick={call?.resumeAudio}
      aria-live="polite"
    >
      <span className="str-video__audio-blocked-notification__message">
        <Icon icon="speaker" />
        <span className="str-video__audio-blocked-notification__text">
          <span className="str-video__audio-blocked-notification__title">
            {t(
              'participantView.audioBlocked.title',
              'Audio is blocked by your system',
            )}
          </span>
          <span className="str-video__audio-blocked-notification__subtitle">
            {t(
              'participantView.audioBlocked.description',
              'Click or tap to play audio',
            )}
          </span>
        </span>
      </span>
    </button>
  );
};

export const DefaultParticipantViewUI = ({
  indicatorsVisible = true,
  menuPlacement = 'bottom-start',
  showMenuButton = true,
  ParticipantActionsContextMenu = DefaultParticipantActionsContextMenu,
  AudioBlockedNotification = DefaultAudioBlockedNotification,
}: DefaultParticipantViewUIProps) => {
  const { participant, trackType } = useParticipantViewContext();
  const blockedSessionIds = useAutoplayBlockedSessionIds();
  const isScreenSharing = hasScreenShare(participant);
  const shouldShowAudioBlockedNotification =
    !participant.isLocalParticipant &&
    trackType !== 'screenShareTrack' &&
    blockedSessionIds.includes(participant.sessionId);

  if (
    participant.isLocalParticipant &&
    isScreenSharing &&
    trackType === 'screenShareTrack'
  ) {
    return (
      <>
        <DefaultScreenShareOverlay />
        <ParticipantDetails indicatorsVisible={indicatorsVisible} />
      </>
    );
  }

  return (
    <>
      {showMenuButton && (
        <MenuToggle
          strategy="fixed"
          placement={menuPlacement}
          ToggleButton={ToggleButton}
        >
          <ParticipantActionsContextMenu />
        </MenuToggle>
      )}
      <Reaction participant={participant} />
      <ParticipantDetails indicatorsVisible={indicatorsVisible} />
      {AudioBlockedNotification && shouldShowAudioBlockedNotification && (
        <AudioBlockedNotification />
      )}
    </>
  );
};

export const ParticipantDetails = ({
  indicatorsVisible = true,
}: Pick<DefaultParticipantViewUIProps, 'indicatorsVisible'>) => {
  const { participant, trackType } = useParticipantViewContext();
  const {
    isLocalParticipant,
    connectionQuality,
    pin,
    sessionId,
    name,
    userId,
  } = participant;
  const call = useCall();

  const { t } = useI18n();
  const hasAudioTrack = hasAudio(participant);
  const hasVideoTrack = hasVideo(participant);
  const canUnpin = !!pin && pin.isLocalPin;
  const isTrackPaused =
    trackType !== 'none' ? hasPausedTrack(participant, trackType) : false;

  const isAudioConnecting = useIsAudioConnecting(participant);
  const isVideoConnecting = useIsVideoConnecting(participant);

  return (
    <>
      <div className="str-video__participant-details">
        <div className="str-video__participant-details__name">
          <span className="str-video__participant-details__name-text">
            {name || userId}
          </span>
          {indicatorsVisible && isAudioConnecting && (
            <LoadingIndicator
              className="str-video__participant-details__name--audio-connecting"
              tooltip={t(
                'participantView.audioConnecting.title',
                'Audio is connecting...',
              )}
            />
          )}
          {indicatorsVisible && !hasAudioTrack && (
            <span className="str-video__participant-details__name--audio-muted" />
          )}
          {indicatorsVisible && isVideoConnecting && (
            <LoadingIndicator
              className="str-video__participant-details__name--video-connecting"
              tooltip={t(
                'participantView.videoConnecting.title',
                'Video is connecting...',
              )}
            />
          )}
          {indicatorsVisible && !hasVideoTrack && (
            <span className="str-video__participant-details__name--video-muted" />
          )}
          {indicatorsVisible && isTrackPaused && (
            <span
              title={t(
                'participantView.videoPausedInsufficientBandwidth.title',
                'Video paused due to insufficient bandwidth',
              )}
              className="str-video__participant-details__name--track-paused"
            />
          )}
          {indicatorsVisible && pin && (
            <span
              title={
                canUnpin
                  ? t('participantView.unpin.label', 'Unpin')
                  : t('participantList.pinned.title', 'Pinned')
              }
              onClick={canUnpin ? () => call?.unpin(sessionId) : undefined}
              className="str-video__participant-details__name--pinned"
            />
          )}
          {indicatorsVisible && hasAudioTrack && <SpeechIndicator />}
        </div>
      </div>
      {indicatorsVisible && (
        <Notification
          state="error"
          isVisible={
            isLocalParticipant &&
            connectionQuality === SfuModels.ConnectionQuality.POOR
          }
          message={t(
            'participantView.connectionQuality.poor.text',
            'Poor connection quality. Please check your internet connection.',
          )}
        >
          {connectionQuality && (
            <ConnectionQualityIndicator quality={connectionQuality} />
          )}
        </Notification>
      )}
    </>
  );
};

export const SpeechIndicator = () => {
  const { participant } = useParticipantViewContext();
  const { isSpeaking, isDominantSpeaker } = participant;
  return (
    <span
      className={clsx(
        'str-video__speech-indicator',
        isSpeaking && 'str-video__speech-indicator--speaking',
        isDominantSpeaker && 'str-video__speech-indicator--dominant',
      )}
    >
      <span className="str-video__speech-indicator__bar" />
      <span className="str-video__speech-indicator__bar" />
      <span className="str-video__speech-indicator__bar" />
    </span>
  );
};
