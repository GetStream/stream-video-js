import { useCallback, useEffect, useState } from 'react';
import type { CallRecording } from '@stream-io/video-react-sdk';
import { CallRecordingList, useCall } from '@stream-io/video-react-sdk';
import { ListErrorHint } from './ListErrorHint';

const TIMEOUT_INTERVAL = 1200000;

export const CallRecordings = () => {
  const call = useCall();
  const [callRecordings, setCallRecordings] = useState<CallRecording[]>([]);
  const [loadingCallRecordings, setLoadingCallRecordings] = useState(false);
  const [error, setError] = useState<unknown>();

  const fetchCallRecordings = useCallback(() => {
    if (!call) return;
    call
      .listRecordings()
      .then(({ recordings }) => {
        setCallRecordings(recordings);
        setLoadingCallRecordings(false);
        setError(undefined);
      })
      .catch((err) => {
        console.warn('Failed to list recordings', err);
        setError(err);
      });
  }, [call]);

  useEffect(() => {
    const timeout = setTimeout(fetchCallRecordings, TIMEOUT_INTERVAL);

    return () => {
      clearTimeout(timeout);
    };
  }, [fetchCallRecordings]);

  useEffect(() => {
    fetchCallRecordings();
  }, [fetchCallRecordings]);

  useEffect(() => {
    if (!call) return;
    const unsubscribeRecordingStopped = call.on('call.recording_stopped', () =>
      setLoadingCallRecordings(true),
    );

    const unsubscribeRecordingReady = call.on('call.recording_ready', (e) => {
      const { call_recording: recording } = e;
      setCallRecordings((prev) => [...prev, recording]);
      setLoadingCallRecordings(false);
    });

    return () => {
      unsubscribeRecordingReady();
      unsubscribeRecordingStopped();
    };
  }, [call]);

  if (error && !callRecordings.length) return <ListErrorHint error={error} />;

  return (
    <CallRecordingList
      CallRecordingListHeader={() => <div></div>}
      callRecordings={callRecordings}
      loading={loadingCallRecordings}
    />
  );
};
