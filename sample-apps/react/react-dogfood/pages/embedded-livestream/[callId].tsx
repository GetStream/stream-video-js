import { EmbeddedLivestream } from '@stream-io/video-react-sdk/embedded';
import { useRouter } from 'next/router';
import { createSessionTokenProvider } from '../../helpers/sessionToken';
import {
  getServerSideCredentialsProps,
  type ServerSideCredentialsProps,
} from '../../lib/getServerSideCredentialsProps';

export default function EmbeddedPage(props: ServerSideCredentialsProps) {
  const { apiKey, userToken, tokenEnvironment, user } = props;
  const router = useRouter();

  const callId = router.query.callId as string;
  const theme = router.query.theme === 'light' ? 'light' : 'dark';

  return (
    <EmbeddedLivestream
      apiKey={apiKey}
      user={{
        type: 'authenticated',
        id: user.id!,
        name: user.name,
        image: user.image,
      }}
      callId={callId}
      callType="livestream"
      token={userToken}
      tokenProvider={createSessionTokenProvider(user.id!, tokenEnvironment)}
      theme={theme}
    />
  );
}

export const getServerSideProps = getServerSideCredentialsProps;
