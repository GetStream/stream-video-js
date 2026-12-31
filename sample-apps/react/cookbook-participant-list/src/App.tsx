import createTheme from '@mui/material/styles/createTheme';
import ThemeProvider from '@mui/material/styles/ThemeProvider';
import { CallSetup } from './CallSetup';
import { useEffect, useState } from 'react';
import type { Call } from '@stream-io/video-react-sdk';
import {
  StreamCall,
  StreamTheme,
  StreamVideo,
  useCreateStreamVideoClient,
} from '@stream-io/video-react-sdk';
import { SpeakerView } from './SpeakerView';

const theme = createTheme({
  palette: {
    mode: 'dark',
  },
});

// We are going to use Vite's environment variables to store our API key and token.
// https://vitejs.dev/guide/env-and-mode.html#env-files
//
// You can use any other method to store your API key and token.
const userId = 'video-cookbook-' + Math.random().toString(16).substring(2);

// The demo token endpoint decides which app the token is for, so the client
// is created with the `apiKey` it returns instead of a hardcoded one.
const fetchCredentials = async () => {
  const provider = new URL('https://pronto.getstream.io/api/auth/create-token');
  provider.searchParams.set('environment', 'demo');
  provider.searchParams.set('user_id', userId);
  const res = await fetch(provider).then((r) => r.json());
  return res as { apiKey: string; token: string };
};

const tokenProvider = () => fetchCredentials().then((c) => c.token);

const user = { id: userId };

const App = () => {
  const [apiKey, setApiKey] = useState<string>();
  const [callId, setCallId] = useState<string>();

  useEffect(() => {
    let cancelled = false;
    fetchCredentials()
      .then((res) => {
        if (!cancelled) setApiKey(res.apiKey);
      })
      .catch((err) => console.error('Failed to fetch demo credentials', err));

    return () => {
      cancelled = true;
    };
  }, []);

  return (
    <StreamTheme as="main" className="main-container">
      <ThemeProvider theme={theme}>
        {!callId && <CallSetup onJoin={setCallId} />}
        {apiKey && <VideoCall apiKey={apiKey} callId={callId} />}
      </ThemeProvider>
    </StreamTheme>
  );
};

const VideoCall = ({ apiKey, callId }: { apiKey: string; callId?: string }) => {
  const { client, error } = useCreateStreamVideoClient({
    apiKey,
    userData: user,
    tokenOrProvider: tokenProvider,
  });
  const [call, setCall] = useState<Call | undefined>(undefined);

  useEffect(() => {
    if (!client || !callId) return;
    window.location.hash = `call_id=${callId}`;
    setCall(client.call('default', callId));
  }, [client, callId]);

  useEffect(() => {
    if (!call) {
      return;
    }
    call.join({ create: true });
  }, [call]);

  if (error) return <div>Could not connect. Please reload the page.</div>;
  if (!client || !call) return null;

  return (
    <StreamVideo client={client}>
      <StreamCall call={call}>
        <SpeakerView />
      </StreamCall>
    </StreamVideo>
  );
};

export default App;
