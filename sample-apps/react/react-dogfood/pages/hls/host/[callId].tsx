import { useEffect, useMemo, useState } from 'react';
import { useRouter } from 'next/router';
import clsx from 'clsx';
import type { Call } from '@stream-io/video-react-sdk';
import {
  CallingState,
  LoadingIndicator,
  ParticipantView,
  StreamCall,
  StreamTheme,
  StreamVideo,
  StreamVideoClient,
  ToggleAudioPublishingButton,
  ToggleVideoPublishingButton,
  useCall,
  useCallCallingState,
  useCallEgress,
  useIsCallLive,
  useLocalParticipant,
  useParticipantCount,
} from '@stream-io/video-react-sdk';
import { createSessionTokenProvider } from '../../../helpers/sessionToken';
import {
  getServerSideCredentialsPropsWithOptions,
  type ServerSideCredentialsProps,
} from '../../../lib/getServerSideCredentialsProps';

/**
 * Hosts a livestream for testing HLS playback: joins as the call's creator,
 * publishes camera and microphone, and controls going live and the HLS
 * broadcast. Open the viewer link in another browser to watch it, over HLS
 * when the call type's `delivery.hls_percentage` sends the viewer there.
 */
export default function HlsHostPage(props: ServerSideCredentialsProps) {
  const { apiKey, user, userToken, tokenEnvironment } = props;
  const router = useRouter();
  const callId = router.query.callId as string;
  const callType = (router.query.type as string) || 'livestream';
  const [client, setClient] = useState<StreamVideoClient>();
  const [call, setCall] = useState<Call>();

  useEffect(() => {
    const _client = new StreamVideoClient({
      apiKey,
      user: { id: user.id!, name: user.name },
      token: userToken,
      tokenProvider: createSessionTokenProvider(user.id!, tokenEnvironment),
    });
    const _call = _client.call(callType, callId);
    setClient(_client);
    setCall(_call);
    window.call = _call;
    _call
      .join({ create: true })
      .catch((err) => console.error('Failed to join', err));

    return () => {
      _call
        .leave()
        .catch(() => {})
        .finally(() => _client.disconnectUser());
    };
  }, [apiKey, user, userToken, tokenEnvironment, callType, callId]);

  if (!client || !call) return null;

  return (
    <StreamVideo client={client}>
      <StreamCall call={call}>
        <StreamTheme className="rd__hls-host-theme">
          <Host callType={callType} callId={callId} />
        </StreamTheme>
      </StreamCall>
    </StreamVideo>
  );
}

const Host = ({ callType, callId }: { callType: string; callId: string }) => {
  const call = useCall();
  const router = useRouter();
  const callingState = useCallCallingState();
  const localParticipant = useLocalParticipant();
  const isLive = useIsCallLive();
  const egress = useCallEgress();
  const participantCount = useParticipantCount();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [copied, setCopied] = useState(false);
  const [viewerId] = useState(
    () => `hls-viewer-${Math.random().toString(36).slice(2, 8)}`,
  );

  const environment = router.query.environment as string | undefined;

  const viewerLink = useMemo(() => {
    if (typeof window === 'undefined') return '';
    const params = new URLSearchParams({ type: callType, user_id: viewerId });
    if (environment) params.set('environment', environment);
    return `${window.location.origin}${router.basePath}/hls/${callId}?${params}`;
  }, [callType, callId, viewerId, router.basePath, environment]);

  if (!call || callingState !== CallingState.JOINED) {
    return (
      <div className="rd__hls-host rd__hls-host--loading">
        <div style={{ transform: 'scale(3)' }}>
          <LoadingIndicator />
        </div>
      </div>
    );
  }

  const run = (action: () => Promise<unknown>) => async () => {
    setBusy(true);
    setError(undefined);
    try {
      await action();
    } catch (err) {
      setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  };

  const copyViewerLink = async () => {
    await navigator.clipboard.writeText(viewerLink);
    setCopied(true);
    setTimeout(() => setCopied(false), 1500);
  };

  const hls = egress?.hls;
  const hlsStatus = hls?.status ?? 'off';

  return (
    <div className="rd__hls-host">
      <section className="rd__hls-host__stage">
        <div className="rd__hls-host__video">
          {localParticipant && (
            <ParticipantView participant={localParticipant} />
          )}
          <div className="rd__hls-host__badges">
            <span
              className={clsx(
                'rd__hls-host__badge',
                isLive && 'rd__hls-host__badge--live',
              )}
            >
              {isLive ? 'Live' : 'Backstage'}
            </span>
            <span
              className={clsx(
                'rd__hls-host__badge',
                hlsStatus === 'running' && 'rd__hls-host__badge--ok',
                hlsStatus === 'starting' && 'rd__hls-host__badge--pending',
              )}
            >
              HLS {hlsStatus}
            </span>
          </div>
        </div>
        <div className="rd__hls-host__device-controls">
          <ToggleAudioPublishingButton />
          <ToggleVideoPublishingButton />
        </div>
      </section>

      <aside className="rd__hls-host__panel">
        <div className="rd__hls-host__card">
          <h2 className="rd__hls-host__title">Broadcast</h2>
          {isLive ? (
            <button
              type="button"
              className="rd__button rd__button--secondary"
              disabled={busy}
              onClick={run(() => call.stopLive())}
            >
              Stop live
            </button>
          ) : (
            <button
              type="button"
              className="rd__button rd__button--primary"
              disabled={busy}
              onClick={run(() => call.goLive({ start_hls: true }))}
            >
              Go live + start HLS
            </button>
          )}
          {hls ? (
            <button
              type="button"
              className="rd__button rd__button--secondary"
              disabled={busy}
              onClick={run(() => call.stopHLS())}
            >
              Stop HLS
            </button>
          ) : (
            <button
              type="button"
              className="rd__button rd__button--secondary"
              disabled={busy}
              onClick={run(() => call.startHLS())}
            >
              Start HLS
            </button>
          )}
          {error && <p className="rd__hls-host__error">{error}</p>}
        </div>

        <div className="rd__hls-host__card">
          <h2 className="rd__hls-host__title">Status</h2>
          <dl className="rd__hls-host__status">
            <dt>Call</dt>
            <dd>{call.cid}</dd>
            <dt>WebRTC participants</dt>
            <dd>{participantCount}</dd>
            <dt>Playlist</dt>
            <dd>{hls?.playlist_url ?? '–'}</dd>
          </dl>
        </div>

        <div className="rd__hls-host__card">
          <h2 className="rd__hls-host__title">Viewer link</h2>
          <p className="rd__hls-host__hint">
            Open it in another browser or a private window.
          </p>
          <input
            className="rd__input rd__hls-host__link"
            readOnly
            value={viewerLink}
            onFocus={(e) => e.target.select()}
          />
          <div className="rd__hls-host__link-actions">
            <button
              type="button"
              className="rd__button rd__button--secondary"
              onClick={copyViewerLink}
            >
              {copied ? 'Copied' : 'Copy'}
            </button>
            <a
              className="rd__button rd__button--secondary"
              href={viewerLink}
              target="_blank"
              rel="noreferrer"
            >
              Open
            </a>
          </div>
        </div>
      </aside>
    </div>
  );
};

export const getServerSideProps = getServerSideCredentialsPropsWithOptions({
  signInAutomatically: true,
});
