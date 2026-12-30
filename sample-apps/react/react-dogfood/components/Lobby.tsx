import { useEffect, useState } from 'react';
import { signIn, useSession } from 'next-auth/react';
import {
  MicCaptureErrorNotification,
  ToggleAudioPreviewButton,
  ToggleVideoPreviewButton,
  useCall,
  useCallCustomData,
  useCallMembers,
  useCallSession,
  useCallSettings,
  useCameraState,
  useConnectedUser,
  useMicrophoneState,
  VideoPreview,
} from '@stream-io/video-react-sdk';
import clsx from 'clsx';
import Link from 'next/link';
import Image from 'next/image';
import { useRouter } from 'next/router';

import { isAndroid, isIOS, isSafari } from 'mobile-device-detect';

import { DisabledVideoPreview } from './DisabledVideoPreview';
import { LatencyMap } from './LatencyMap';
import { MobileAppBanner } from './MobileAppBanner';
import { ToggleSettingsTabModal } from './Settings/SettingsTabModal';
import { ToggleEffectsButton } from './ToggleEffectsButton';
import { ToggleMicButton } from './ToggleMicButton';
import { ToggleCameraButton } from './ToggleCameraButton';
import { ToggleParticipantsPreviewButton } from './ToggleParticipantsPreview';
import { ToggleHiFiButton } from './ToggleHiFiButton';
import { LobbyEncryption } from './LobbyEncryption';

import { useEdges } from '../hooks/useEdges';
import { DefaultAppHeader } from './DefaultAppHeader';
import {
  useIsWaitingForLive,
  useLayoutSwitcher,
  useSavedDisplayName,
} from '../hooks';
import {
  useAppEnvironment,
  useIsDemoEnvironment,
  useIsProntoEnvironment,
} from '../context/AppEnvironmentContext';
import { useLobbyE2EE } from '../context/LobbyE2EEContext';
import { useSettings } from '../context/SettingsContext';
import { isCallEncrypted } from '../lib/e2ee';
import { getRandomName, toDisplayName } from '../lib/names';
import { ToggleNoiseCancellationButton } from './ToggleNoiseCancellationButton';
import { useAppI18n } from '../hooks/useAppI18n';

export type UserMode = 'regular' | 'guest' | 'anon';

export type LobbyProps = {
  onJoin: (displayName?: string) => void;
  mode?: UserMode;
};

const basePath = process.env.NEXT_PUBLIC_BASE_PATH || '';

export const Lobby = ({ onJoin, mode = 'regular' }: LobbyProps) => {
  const call = useCall();
  const { data: session, status } = useSession();
  const { hasBrowserPermission: hasMicPermission } = useMicrophoneState();
  const { hasBrowserPermission: hasCameraPermission, isMute: isCameraMute } =
    useCameraState();
  const callSession = useCallSession();
  const members = useCallMembers();
  const settings = useCallSettings();
  const {
    settings: { speakingDetectionEnabled },
  } = useSettings();
  const currentUser = useConnectedUser();
  const isProntoEnvironment = useIsProntoEnvironment();
  const isDemoEnvironment = useIsDemoEnvironment();
  const e2ee = useLobbyE2EE();
  // An `auto-on` call requires E2EE of every participant, so the backend rejects
  // a non-e2ee join: gate the Join button until a key is provided.
  const needsEncryptionKey = isCallEncrypted(settings) && !e2ee?.encryptionKey;
  // Anonymous users get no call events, so they would never see the call go live.
  const isWaitingForLive = useIsWaitingForLive() && mode !== 'anon';
  const { savedDisplayName } = useSavedDisplayName();
  const [displayNameOverride, setDisplayNameOverride] = useState<string | null>(
    null,
  );
  const isProntoSales = useAppEnvironment() === 'pronto-sales';
  const [randomName] = useState(() => (isProntoSales ? '' : getRandomName()));
  const router = useRouter();
  const displayName =
    displayNameOverride ??
    savedDisplayName ??
    (router.query['user_id'] as string | undefined) ??
    randomName;
  const custom = useCallCustomData();

  const { t } = useAppI18n();
  const edges = useEdges();

  const skipLobby =
    !!router.query['skip_lobby'] ||
    process.env.NEXT_PUBLIC_SKIP_LOBBY === 'true';

  const { layout, setLayout } = useLayoutSwitcher();

  useEffect(() => {
    if (status === 'unauthenticated') {
      void signIn();
    }
  }, [status]);

  useEffect(() => {
    if (!skipLobby || isWaitingForLive) return;
    const id = setTimeout(() => {
      onJoin();
    }, 500);
    return () => {
      clearTimeout(id);
    };
  }, [onJoin, skipLobby, isWaitingForLive]);

  const [shouldRenderMobileAppBanner, setShouldRenderMobileAppBanner] =
    useState(isDemoEnvironment && (isAndroid || (isIOS && !isSafari)));

  const [isRequestToJoinCallSent, setIsRequestToJoinCallSent] = useState(false);
  const isCurrentUserCallMember = members.some(
    (m) => m.user_id === currentUser?.id,
  );

  if (!session) {
    return null;
  }

  const hasBrowserMediaPermission = hasCameraPermission && hasMicPermission;
  const hasOtherParticipants = callSession?.participants.length;
  return (
    <>
      <DefaultAppHeader transparent />
      <div className="rd__lobby">
        <LatencyMap sourceData={edges} />
        <div className="rd__lobby-container">
          <div className="rd__lobby-content">
            {mode !== 'anon' && (
              <>
                {custom.name ? (
                  <>
                    <h1 className="rd__lobby-heading">{custom.name}</h1>
                    <p className="rd__lobby-heading__description">
                      {t(
                        'lobby.setUpYourCallEdgeNetwork.title',
                        'Set up your call before joining, while our Edge Network is selecting the best server for your call...',
                      )}
                    </p>
                  </>
                ) : (
                  <>
                    <h1 className="rd__lobby-heading">
                      {t(
                        'lobby.setUpYourCall.title',
                        'Set up your call before joining',
                      )}
                    </h1>
                    <p className="rd__lobby-heading__description">
                      {t(
                        'lobby.edgeNetworkSelecting.text',
                        'while our Edge Network is selecting the best server for your call...',
                      )}
                    </p>
                  </>
                )}
                <div
                  className={clsx(
                    'rd__lobby-camera',
                    isCameraMute && 'rd__lobby-camera--off',
                  )}
                >
                  <div className="rd__lobby-video-preview">
                    {settings?.video.enabled ? (
                      <VideoPreview
                        speakingIndicatorVisible={speakingDetectionEnabled}
                        DisabledVideoPreview={
                          hasBrowserMediaPermission
                            ? DisabledVideoPreview
                            : AllowBrowserPermissions
                        }
                      />
                    ) : (
                      <DisabledVideoPreview />
                    )}
                    <div className="rd__lobby-media-toggle">
                      <MicCaptureErrorNotification placement="top">
                        <ToggleAudioPreviewButton Menu={null} />
                        {settings?.video.enabled && (
                          <ToggleVideoPreviewButton Menu={null} />
                        )}
                      </MicCaptureErrorNotification>
                    </div>
                  </div>
                  <div className="rd__lobby-controls">
                    <div className="rd__lobby-media">
                      <ToggleMicButton />
                      {settings?.video.enabled && <ToggleCameraButton />}
                    </div>

                    <div className="rd__lobby-settings">
                      {!isWaitingForLive && (
                        <ToggleParticipantsPreviewButton onJoin={onJoin} />
                      )}
                      <ToggleHiFiButton />
                      <ToggleNoiseCancellationButton />
                      <ToggleEffectsButton inMeeting={false} />
                      <ToggleSettingsTabModal
                        layoutProps={{
                          selectedLayout: layout,
                          onMenuItemClick: setLayout,
                        }}
                        tabModalProps={{
                          inMeeting: false,
                        }}
                      />
                    </div>
                  </div>
                </div>
              </>
            )}

            {isDemoEnvironment && (
              <div className="rd__lobby-edge-network">
                <Image
                  src={`${
                    process.env.NEXT_PUBLIC_BASE_PATH || ''
                  }/lock-person.svg`}
                  alt={t('common.streamLogo.ariaLabel', 'Stream logo')}
                  priority={false}
                  width={36}
                  height={24}
                />
                <p>
                  You are about to {hasOtherParticipants ? 'join' : 'start '} a
                  private test call via Stream. Once you{' '}
                  {hasOtherParticipants ? 'join' : 'start '} the call, you can
                  invite other participants.
                </p>
              </div>
            )}

            <div className="rd__display-name">
              <div className="rd__display-name-label">
                {t('lobby.chooseDisplayName.title', 'Choose display name')}
              </div>
              <input
                className="rd__display-name-input rd__input"
                type="text"
                value={displayName}
                maxLength={25}
                autoFocus
                onChange={(e) => setDisplayNameOverride(e.currentTarget.value)}
              />

              {call &&
              call.type === 'restricted' &&
              !isCurrentUserCallMember ? (
                <button
                  className="rd__button rd__button--primary rd__lobby-join"
                  type="button"
                  data-testid="request-join-call-button"
                  disabled={isRequestToJoinCallSent}
                  onClick={async () => {
                    // TODO OL: replace with a call action
                    await call?.sendCustomEvent({
                      type: 'pronto.request-to-join-call',
                    });
                    setIsRequestToJoinCallSent(true);
                  }}
                >
                  Request to join
                </button>
              ) : (
                <button
                  className="rd__button rd__button--primary rd__lobby-join"
                  type="button"
                  disabled={
                    !toDisplayName(displayName) ||
                    needsEncryptionKey ||
                    isWaitingForLive
                  }
                  data-testid="join-call-button"
                  title={
                    needsEncryptionKey
                      ? t(
                          'lobby.enterEncryptionKey.text',
                          'Enter the shared encryption key to join',
                        )
                      : undefined
                  }
                  onClick={() => onJoin(displayName)}
                >
                  {isWaitingForLive
                    ? t(
                        'lobby.waitingForLive.label',
                        'Waiting for the livestream to start...',
                      )
                    : hasOtherParticipants
                      ? t('lobby.join.label', 'Join')
                      : t('lobby.startCall.label', 'Start Call')}
                </button>
              )}
            </div>

            {isProntoEnvironment && mode !== 'anon' && <LobbyEncryption />}

            {isProntoEnvironment && (
              <div className="rd__lobby__user-modes">
                {mode === 'regular' && (
                  <Link
                    href={`${basePath}/guest/?callId=${call?.id}`}
                    className="rd__link  rd__link--faux-button"
                    children="Continue as Guest or Anonymous"
                  />
                )}
                {(mode === 'guest' || mode === 'anon') && (
                  <Link
                    href={`${basePath}/join/${call?.id}`}
                    className="rd__link  rd__link--faux-button"
                    children="Continue with Regular User"
                  />
                )}
              </div>
            )}
          </div>
          {shouldRenderMobileAppBanner && call && (
            <MobileAppBanner
              callId={call.id}
              platform={isAndroid ? 'android' : 'ios'}
              onDismiss={() => setShouldRenderMobileAppBanner(false)}
            />
          )}
        </div>
      </div>
    </>
  );
};

const AllowBrowserPermissions = () => {
  return (
    <p className="rd__lobby__no-permission">
      Please grant your browser a permission to access your camera and
      microphone.
    </p>
  );
};
