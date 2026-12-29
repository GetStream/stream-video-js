import { useEffect, useState } from 'react';
import { useRouter } from 'next/router';
import type { ServerSideCredentialsProps } from '../../lib/getServerSideCredentialsProps';
import { getServerSideCredentialsProps } from '../../lib/getServerSideCredentialsProps';
import { useVideoClient } from '../../hooks/useVideoClient';
import { getCoordinatorUrl } from '../../lib/coordinatorUrl';

export default function Stats(props: ServerSideCredentialsProps) {
  const { user } = props;
  const router = useRouter();
  const cid = router.query['cid'] as string;
  const coordinatorUrl = getCoordinatorUrl(router.query);
  const { client, error } = useVideoClient({ ...props, coordinatorUrl });
  const [data, setData] = useState<any>({ message: 'Loading...' });

  useEffect(() => {
    if (!client) return;
    const callSessionId = router.query['call_session_id'] as string | undefined;
    const [type, id] = cid.split(':');
    const _call = client.call(type, id);
    (async () => {
      try {
        await _call.get();
        const userId =
          (router.query['user_id'] as string | undefined) || user.id;
        const userSessionId = router.query['user_session_id'] as
          string | undefined;
        const kind =
          (router.query['kind'] as 'details' | 'timeline') || 'details';
        const stats = await _call.getCallParticipantsStats({
          userId,
          userSessionId,
          sessionId: callSessionId,
          kind,
        });
        console.log('Call participants stats:', stats);
        setData(stats);
      } catch (err) {
        setData({ message: 'Failed to get call participants stats', err });
      }
    })();
  }, [client, user.id, cid, router.query]);

  if (error) return <div>Could not connect. Please reload the page.</div>;

  return (
    <pre style={{ height: '100%', overflow: 'scroll' }}>
      {data && JSON.stringify(data, null, 2)}
    </pre>
  );
}
export const getServerSideProps = getServerSideCredentialsProps;
