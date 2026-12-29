import type { Call } from '@stream-io/video-react-sdk';
import {
  Notification,
  StreamCall,
  StreamVideo,
} from '@stream-io/video-react-sdk';
import { useRouter } from 'next/router';
import type {
  ChangeEvent,
  ClipboardEvent,
  FormEvent,
  KeyboardEvent,
} from 'react';
import { useCallback, useState } from 'react';
import { useIsProntoEnvironment } from '../../context/AppEnvironmentContext';
import { useSettings } from '../../context/SettingsContext';
import { useAppClient } from '../../hooks/useAppClient';
import { getCoordinatorUrl } from '../../lib/coordinatorUrl';
import type { ServerSideCredentialsProps } from '../../lib/getServerSideCredentialsProps';
import { meetingId } from '../../lib/idGenerators';
import appTranslations from '../../translations';
import { DefaultAppHeader } from '../DefaultAppHeader';
import { DialingCallNotification } from './DialingCallNotification';
import { RingStateDebugPane } from './RingStateDebugPane';
import { useAppI18n } from '../../hooks/useAppI18n';

function findLastIndex<T>(
  arr: readonly T[],
  predicate: (value: T) => boolean,
): number {
  for (let i = arr.length - 1; i >= 0; i--) {
    if (predicate(arr[i])) return i;
  }
  return -1;
}

export const DialerPage = (props: ServerSideCredentialsProps) => {
  const {
    settings: { language },
  } = useSettings();
  const [error, setError] = useState<Error | undefined>();
  const router = useRouter();
  // `call_type` and `call_id` pin the ring to one call instance, so repeated
  // rings reuse it. `type` is the name the rest of the app uses.
  const callType =
    (router.query['call_type'] as string) ||
    (router.query['type'] as string) ||
    'default';
  const pinnedCallId = router.query['call_id'] as string | undefined;
  const coordinatorUrl = getCoordinatorUrl(router.query);
  const videoClient = useAppClient({ ...props, coordinatorUrl });
  const [userIds, setUserIds] = useState(['']);
  const [ringingCall, setRingingCall] = useState<Call | undefined>(undefined);
  const isProntoEnvironment = useIsProntoEnvironment();
  const { t } = useAppI18n();

  const handleUserIdChange = useCallback(
    (e: ChangeEvent<HTMLInputElement>, index: number) => {
      const value = e.currentTarget.value;
      setUserIds((prevUserIds) => {
        const nextUserIds = [...prevUserIds];
        nextUserIds[index] = value;
        nextUserIds.splice(
          findLastIndex(nextUserIds, (uid) => uid !== '') + 1,
          Number.POSITIVE_INFINITY,
          '',
        );
        return nextUserIds;
      });
    },
    [],
  );

  const handleUserIdKeyDown = useCallback(
    (e: KeyboardEvent<HTMLInputElement>, index: number) => {
      if (e.key === 'Enter' && e.currentTarget.value !== '') {
        e.preventDefault();
        document
          .querySelector<HTMLInputElement>(
            `.rd__dialer-input[data-index="${index + (e.shiftKey ? -1 : +1)}"]`,
          )
          ?.select();
      }
    },
    [],
  );

  const handleUserIdPaste = (
    e: ClipboardEvent<HTMLInputElement>,
    index: number,
  ) => {
    const pastedUserIds = e.clipboardData.getData('text').split(/\s*,\s*/);
    if (pastedUserIds.length > 1) {
      e.preventDefault();
      const replaceCurrent = e.currentTarget.value ? 0 : 1;
      setUserIds((prevUserIds) => {
        const nextUserIds = [...prevUserIds];
        nextUserIds.splice(
          index + 1 - replaceCurrent,
          replaceCurrent,
          ...pastedUserIds,
        );
        nextUserIds.splice(
          findLastIndex(nextUserIds, (uid) => uid !== '') + 1,
          Number.POSITIVE_INFINITY,
          '',
        );
        return nextUserIds;
      });
    }
  };

  const handleDeleteUserId = useCallback((index: number) => {
    setUserIds((prevUserIds) => prevUserIds.filter((_, i) => i !== index));
  }, []);

  const handleRing = async (e: FormEvent<HTMLFormElement>) => {
    e.preventDefault();

    if (!videoClient) {
      return;
    }

    const call = videoClient.call(callType, pinnedCallId || meetingId());
    const members = userIds
      .filter((uid) => uid !== '')
      .map((uid) => ({ user_id: uid }));

    const currentUser = videoClient.state.connectedUser?.id;
    if (currentUser) {
      members.push({ user_id: currentUser });
    }

    try {
      setRingingCall(call);
      await call.getOrCreate({
        ring: true,
        // the backend rejects ring requests with `video: true` on call types
        // that have video disabled (e.g. `audio_call`):
        // "Video is not enabled for this call"
        video: callType !== 'audio_call',
        data: {
          members,
          settings_override: {
            ring: {
              auto_cancel_timeout_ms: 60_000,
              incoming_call_timeout_ms: 60_000,
              missed_call_timeout_ms: 60_000,
            },
          },
        },
      });
    } catch (err) {
      if (err instanceof Error) {
        setError(err);
        setRingingCall(undefined);
      }
    }
  };

  const handleJoin = () => {
    if (ringingCall) {
      const params = new URLSearchParams(
        router.query as Record<string, string>,
      );
      // the join page reads `type`, so carry over whichever alias was used
      params.set('type', callType);
      params.set('skip_lobby', 'true');
      router.push(`/join/${ringingCall.id}?${params.toString()}`);
    }
  };

  const handleLeave = () => {
    setRingingCall(undefined);
  };

  const handleClearError = useCallback(() => setError(undefined), []);

  if (!videoClient) {
    return null;
  }

  return (
    <StreamVideo
      client={videoClient}
      translations={appTranslations}
      language={language}
    >
      <DefaultAppHeader />
      {ringingCall && (
        <StreamCall call={ringingCall}>
          <DialingCallNotification onJoin={handleJoin} onLeave={handleLeave} />
        </StreamCall>
      )}
      <div className="rd__dialer-page">
        <form className="rd__dialer-form" onSubmit={handleRing}>
          {userIds.map((userId, index) => (
            <div key={index} className="rd__dialer-ringee">
              <input
                className="rd__input rd__dialer-input"
                name={`user-id-${index}`}
                type="text"
                placeholder={t('ringing.dialer.userId.placeholder', 'User ID')}
                value={userId}
                data-index={index}
                data-1p-ignore
                data-testid={`callee-user-id-${index}-input`}
                disabled={!!ringingCall}
                onChange={(e) => handleUserIdChange(e, index)}
                onPaste={(e) => handleUserIdPaste(e, index)}
                onKeyDown={(e) => handleUserIdKeyDown(e, index)}
              />
              {(index !== userIds.length - 1 || userId !== '') && (
                <button
                  className="rd__button"
                  type="button"
                  aria-label={t(
                    'ringing.dialer.deleteUser.ariaLabel',
                    'Delete user',
                  )}
                  data-testid={`callee-user-id-${index}-delete`}
                  onClick={() => handleDeleteUserId(index)}
                >
                  &times;
                </button>
              )}
            </div>
          ))}
          <button
            type="submit"
            className="rd__button rd__button--primary"
            disabled={!!ringingCall}
            data-testid="ring-button"
          >
            {t('ringing.dialer.ring.label', 'Ring')}
          </button>
          <div className="rd__dialer-notifications">
            <Notification
              state="error"
              isVisible={!!error}
              close={handleClearError}
              message={<div>{error?.message}</div>}
              placement="top-end"
            />
          </div>
        </form>
        {isProntoEnvironment && <RingStateDebugPane call={ringingCall} />}
      </div>
    </StreamVideo>
  );
};
