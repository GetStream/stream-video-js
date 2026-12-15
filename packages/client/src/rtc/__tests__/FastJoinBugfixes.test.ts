import { describe, expect, it, vi } from 'vitest';
import { CallState } from '../../store/CallState';
import { StreamClient } from '../../coordinator/connection/client';
import { createSignalClient } from '../../rpc/createClient';
import { TwirpFetchTransport } from '@protobuf-ts/twirp-transport';
import { TrackType } from '../../gen/video/sfu/models/models';
import type { E2EEManager } from '../e2ee/E2EEManager';

describe('FastJoin bugfix regressions', () => {
  it('sets up connectionIdPromise before deferWs hold in connectUser so legacy callers never see undefined', async () => {
    const client = new StreamClient('test-key', { browser: false });
    const releaseHold = client.holdWsConnectionForFastJoin(500);
    const openSpy = vi
      .spyOn(client, 'openConnection')
      .mockImplementation(async () => {
        client['resolveConnectionId']?.('conn-123');
      });

    const connectPromise = client.connectUser(
      { id: 'user-1' },
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1c2VyX2lkIjoidXNlci0xIn0.sig',
      { deferWs: true },
    );

    // Immediately after calling connectUser({ deferWs: true }), connectionIdPromise
    // must already exist and be pending so legacy doAxiosRequest() and fast_join
    // watch/retry paths wait cleanly for the WS connection ID.
    expect(client.connectionIdPromise).toBeDefined();
    expect(client.isConnectionIdPromisePending).toBe(true);

    releaseHold();
    await connectPromise;

    expect(openSpy).toHaveBeenCalledTimes(1);
    await expect(client.connectionIdPromise).resolves.toBe('conn-123');
    await client.disconnectUser();
  });

  it('disconnectUser flushes deferred WS hold resolvers and rejects pending connectionIdPromise', async () => {
    const client = new StreamClient('test-key', { browser: false });
    client.holdWsConnectionForFastJoin(5000);
    const openSpy = vi.spyOn(client, 'openConnection');

    const connectPromise = client.connectUser(
      { id: 'user-1' },
      'eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJ1c2VyX2lkIjoidXNlci0xIn0.sig',
      { deferWs: true },
    );
    const connIdPromise = client.connectionIdPromise!;
    void connIdPromise.catch(() => undefined);

    await client.disconnectUser();
    await connectPromise;

    expect(openSpy).not.toHaveBeenCalled();
    await expect(connIdPromise).rejects.toThrow('User disconnected');
  });

  it('decrypts E2EE orphaned tracks reconciled during CallState.updateFromSfuCallState', () => {
    const state = new CallState();
    const fakeReceiver = {
      track: { kind: 'audio' },
    } as unknown as RTCRtpReceiver;
    const mediaStream = { id: 'stream-1' } as unknown as MediaStream;
    state.registerOrphanedTrack({
      id: 'prefix-1:TRACK_TYPE_AUDIO',
      trackLookupPrefix: 'prefix-1',
      trackType: TrackType.AUDIO,
      track: mediaStream,
      receiver: fakeReceiver,
    });

    const decrypt = vi.fn();
    const e2ee = { decrypt } as unknown as E2EEManager;

    state.updateFromSfuCallState(
      {
        participants: [
          {
            userId: 'remote-user',
            sessionId: 'remote-session',
            trackLookupPrefix: 'prefix-1',
            publishedTracks: [TrackType.AUDIO],
            roles: ['user'],
            joinedAt: undefined,
            userDetails: undefined,
            isDominantSpeaker: false,
            reaction: undefined,
          },
        ],
        participantCount: { total: 1, anonymous: 0 },
        startedAt: undefined,
        pins: [],
        e2EeEnabled: true,
        callSettings: undefined,
      },
      'local-session',
      undefined,
      e2ee,
    );

    expect(decrypt).toHaveBeenCalledTimes(1);
    expect(decrypt).toHaveBeenCalledWith(fakeReceiver, 'remote-user', 'AUDIO');
    const p = state.findParticipantBySessionId('remote-session');
    expect(p?.audioStream).toBe(mediaStream);
  });

  it('keeps default createSignalClient on standard TwirpFetchTransport for legacy calls', () => {
    const client = createSignalClient();
    // @ts-expect-error private field
    expect(client._transport.constructor).toBe(TwirpFetchTransport);
  });
});
