import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import type { ServerSideCredentialsProps } from '../../../lib/getServerSideCredentialsProps';
import { getServerSideCredentialsProps } from '../../../lib/getServerSideCredentialsProps';
import { useVideoClient } from '../../../hooks/useVideoClient';

export default function MapStats(props: ServerSideCredentialsProps) {
  const { client, error } = useVideoClient(props);
  const router = useRouter();
  const cid = router.query['cid'] as string;
  const [data, setData] = useState<any>({ message: 'Loading...' });

  useEffect(() => {
    if (!client) return;
    const query = router.query;
    const callSessionId = query['call_session_id'] as string | undefined;
    const start_time = query['start_time'] as string | undefined;
    const end_time = query['end_time'] as string | undefined;
    const exclude_publishers = query['exclude_publishers'] as
      string | undefined;
    const exclude_subscribers = query['exclude_subscribers'] as
      string | undefined;
    const exclude_sfus = query['exclude_sfus'] as string | undefined;

    const [type, id] = cid.split(':');
    const _call = client.call(type, id);
    (async () => {
      try {
        await _call.get();
        const stats = await _call.getCallStatsMap({
          session: callSessionId,
          start_time: start_time ? new Date(start_time) : undefined,
          end_time: end_time ? new Date(end_time) : undefined,
          exclude_publishers: exclude_publishers === 'true',
          exclude_subscribers: exclude_subscribers === 'true',
          exclude_sfus: exclude_sfus === 'true',
        });
        console.log('Call participants stats:', stats);
        setData(stats);
      } catch (err) {
        setData({ message: 'Failed to get call stats map', err });
      }
    })();
  }, [client, cid, router.query]);

  if (error) return <div>Could not connect. Please reload the page.</div>;

  return (
    <pre style={{ height: '100%', overflow: 'scroll' }}>
      {data && JSON.stringify(data, null, 2)}
    </pre>
  );
}
export const getServerSideProps = getServerSideCredentialsProps;
