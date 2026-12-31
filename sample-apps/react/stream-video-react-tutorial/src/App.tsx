import { useEffect, useState } from 'react';
import type { Call } from '@stream-io/video-react-sdk';
import {
  CallControls,
  CallingState,
  SpeakerLayout,
  StreamCall,
  StreamTheme,
  StreamVideo,
  useCallCallingState,
  useCreateStreamVideoClient,
} from '@stream-io/video-react-sdk';

import '@stream-io/video-react-sdk/dist/css/styles.css';
import './style.css';

// For demo credentials, check out our video calling tutorial:
// https://getstream.io/video/sdk/react/tutorial/video-calling/
const userId = 'video-tutorial-' + Math.random().toString(16).substring(2);

// Optional URL overrides - useful for joining a specific call from a webview
// host (e.g. the iOS WKWebView sample). Currently supports ?call_id=...;
// anything else falls back to the tutorial defaults.
const params =
  typeof window !== 'undefined'
    ? new URLSearchParams(window.location.search)
    : new URLSearchParams();
const callIdOverride = params.get('call_id')?.trim() || null;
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

const user = {
  id: userId,
  name: 'Oliver',
  image: 'https://getstream.io/random_svg/?id=oliver&name=Oliver',
};

export default function App() {
  const [apiKey, setApiKey] = useState<string>();
  useEffect(() => {
    let cancelled = false;
    fetchCredentials()
      .then((res) => {
        if (!cancelled) setApiKey(res.apiKey);
      })
      .catch((err) => {
        console.error(`Failed to fetch demo credentials`, err);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!apiKey) return null;

  return <Tutorial apiKey={apiKey} />;
}

const Tutorial = ({ apiKey }: { apiKey: string }) => {
  // creates the client and connects the user; disconnects on unmount
  const { client, error } = useCreateStreamVideoClient({
    apiKey,
    userData: user,
    tokenOrProvider: tokenProvider,
  });
  const [call, setCall] = useState<Call>();
  useEffect(() => {
    if (!client) return;
    const callId =
      callIdOverride ??
      `video-tutorial-${Math.random().toString(16).substring(2)}`;
    if (callIdOverride) {
      console.info(`[tutorial] joining call from ?call_id=`, callId);
    } else {
      console.info(`[tutorial] joining newly-generated call`, callId);
    }
    // Reflect the active call id into the URL so it can be copied / shared /
    // reloaded without losing the room. Uses replaceState so the browser's
    // back button isn't affected.
    if (typeof window !== 'undefined') {
      const url = new URL(window.location.href);
      if (url.searchParams.get('call_id') !== callId) {
        url.searchParams.set('call_id', callId);
        window.history.replaceState(null, '', url.toString());
      }
    }
    const myCall = client.call('default', callId);
    myCall.join({ create: true }).catch((err) => {
      console.error(`Failed to join the call`, err);
    });
    // @ts-expect-error makes it easy to debug in the browser console
    window.call = myCall;
    setCall(myCall);

    return () => {
      setCall(undefined);
      myCall.leave().catch((err) => {
        console.error(`Failed to leave the call`, err);
      });
    };
  }, [client]);

  if (error) return <div>Could not connect. Please reload the page.</div>;
  if (!client || !call) return null;

  return (
    <StreamVideo client={client}>
      <StreamCall call={call}>
        <UILayout />
      </StreamCall>
    </StreamVideo>
  );
};

export const UILayout = () => {
  const callingState = useCallCallingState();
  if (callingState !== CallingState.JOINED) {
    return <div>Loading...</div>;
  }

  return (
    <StreamTheme>
      <SpeakerLayout participantsBarPosition="bottom" />
      <CallControls />
    </StreamTheme>
  );
};
