import { useEffect, useState } from 'react';
import {
  StreamCall,
  StreamTheme,
  StreamVideo,
  type Call,
} from '@stream-io/video-react-sdk';
import { useSettings } from '../../context/SettingsContext';
import { PreCallTest } from './PreCallTest';
import { useVideoClient } from '../../hooks/useVideoClient';
import { meetingId } from '../../lib/idGenerators';
import type { ServerSideCredentialsProps } from '../../lib/getServerSideCredentialsProps';

export const PreCallTestApp = (props: ServerSideCredentialsProps) => {
  const { client, error } = useVideoClient(props);
  const [call, setCall] = useState<Call>();
  const {
    settings: { themeMode },
  } = useSettings();

  useEffect(() => {
    if (!client) return;

    const _call = client.call('default', `pre_call_test_${meetingId()}`);
    _call.setStatsReportingIntervalInMs(500);
    setCall(_call);
    _call.getOrCreate().catch(console.error);

    return () => {
      setCall(undefined);
      _call.leave().catch((e) => console.error('Failed to leave call', e));
    };
  }, [client]);

  if (error) return <div>Could not connect. Please reload the page.</div>;
  if (!client || !call) return null;

  return (
    <StreamTheme className="rd__pre-call-test-theme" theme={themeMode}>
      <div className="rd__pre-call-test-page">
        <StreamVideo client={client}>
          <StreamCall call={call}>
            <PreCallTest />
          </StreamCall>
        </StreamVideo>
      </div>
    </StreamTheme>
  );
};

export default PreCallTestApp;
