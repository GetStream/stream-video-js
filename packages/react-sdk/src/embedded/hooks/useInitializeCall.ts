import { useEffect, useState } from 'react';
import { Call, CallingState, StreamVideoClient } from '@stream-io/video-client';

export interface UseInitializeCallProps {
  client?: StreamVideoClient;
  callType: string;
  callId: string;
  handleError: (error: any) => void;
}

/**
 * Hook to initialize and manage a Call instance.
 */
export const useInitializeCall = ({
  client,
  callType,
  callId,
  handleError,
}: UseInitializeCallProps): Call | undefined => {
  const [call, setCall] = useState<Call>();

  useEffect(() => {
    if (!client || !callId) return;

    let cancelled = false;
    const _call = client.call(callType, callId, { watchAfterLeave: true });

    _call
      .get()
      .then(() => {
        if (!cancelled) setCall(_call);
      })
      .catch((err) => {
        if (cancelled) return;

        handleError(err);
      });

    return () => {
      cancelled = true;
      setCall(undefined);
      _call.stopWatching();
      if (_call.state.callingState !== CallingState.LEFT) {
        _call
          .leave()
          .catch((err) => console.error('Failed to leave call:', err));
      }
    };
  }, [client, callType, callId, handleError]);

  return call;
};
