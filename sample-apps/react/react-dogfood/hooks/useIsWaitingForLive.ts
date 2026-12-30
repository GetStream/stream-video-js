import { useEffect, useState } from 'react';
import {
  OwnCapability,
  useCallSettings,
  useCallStartsAt,
  useHasPermissions,
  useIsCallLive,
} from '@stream-io/video-react-sdk';
import { isBackstageClosed } from '../lib/backstage';

/**
 * Whether the user has to wait for the livestream to start before joining.
 * Turns `false` on its own once the call goes live or opens for early joins.
 */
export const useIsWaitingForLive = (): boolean => {
  const backstage = useCallSettings()?.backstage;
  const isLive = useIsCallLive();
  const canJoinBackstage = useHasPermissions(OwnCapability.JOIN_BACKSTAGE);
  const startsAt = useCallStartsAt();
  const [now, setNow] = useState(() => Date.now());

  const isWaiting = isBackstageClosed(
    {
      backstageEnabled: backstage?.enabled,
      isLive,
      canJoinBackstage,
      startsAt,
      joinAheadTimeSeconds: backstage?.join_ahead_time_seconds,
    },
    now,
  );

  const isScheduled = !!startsAt;
  useEffect(() => {
    if (!isWaiting || !isScheduled) return;
    const id = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(id);
  }, [isWaiting, isScheduled]);

  return isWaiting;
};
