import './mocks/webrtc.mocks';

import { fromPartial } from '@total-typescript/shoehorn';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Call } from '../../Call';
import { ApiClient } from '../../coordinator/connection/api-client';
import { StreamClient } from '../../coordinator/connection/client';
import * as connectionUtils from '../../coordinator/connection/utils';
import { VideoApi } from '../../gen/coordinator/video/VideoApi';
import {
  type JoinRequest,
  SfuEvent,
  SfuRequest,
} from '../../gen/video/sfu/event/events';
import { WebsocketReconnectStrategy } from '../../gen/video/sfu/models/models';
import { promiseWithResolvers } from '../../helpers/promise';
import { ClientEventReporter } from '../../reporting';
import { CallingState, ClientState } from '../../store';
import type { StreamSfuClient } from '../../StreamSfuClient';

vi.mock('../codecs', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../codecs')>()),
  getGenericSdp: vi.fn().mockResolvedValue('sdp'),
}));

/** An SFU socket that either accepts the join request or never answers it. */
class FakeSfuSocket {
  static CONNECTING = 0;
  static OPEN = 1;
  static CLOSING = 2;
  static CLOSED = 3;
  static instances: FakeSfuSocket[] = [];
  /** Whether the n-th created socket answers its join request. */
  static answersJoin: boolean[] = [];

  readyState = FakeSfuSocket.CONNECTING;
  joinRequest?: JoinRequest;
  sentLeave = false;
  private readonly answersJoin: boolean;
  private listeners = new Map<string, Set<(e: unknown) => void>>();

  constructor() {
    const { instances, answersJoin } = FakeSfuSocket;
    this.answersJoin = answersJoin[instances.length] ?? true;
    instances.push(this);
    setTimeout(() => {
      if (this.readyState !== FakeSfuSocket.CONNECTING) return;
      this.readyState = FakeSfuSocket.OPEN;
      this.emit('open', {});
    }, 0);
  }

  addEventListener = (event: string, listener: (e: unknown) => void) => {
    if (!this.listeners.has(event)) this.listeners.set(event, new Set());
    this.listeners.get(event)!.add(listener);
  };

  removeEventListener = (event: string, listener: (e: unknown) => void) => {
    this.listeners.get(event)?.delete(listener);
  };

  send = (data: Uint8Array) => {
    const { requestPayload } = SfuRequest.fromBinary(data);
    if (requestPayload.oneofKind === 'leaveCallRequest') this.sentLeave = true;
    if (requestPayload.oneofKind !== 'joinRequest') return;
    this.joinRequest = requestPayload.joinRequest;
    if (!this.answersJoin) return;
    const response = SfuEvent.toJsonString({
      eventPayload: {
        oneofKind: 'joinResponse',
        joinResponse: {
          reconnected: true,
          fastReconnectDeadlineSeconds: 10,
          publishOptions: [],
        },
      },
    });
    setTimeout(() => this.emit('message', { data: response }), 0);
  };

  close = (code = 1000, reason = '') => {
    this.readyState = FakeSfuSocket.CLOSED;
    setTimeout(() => this.emit('close', { code, reason }), 0);
  };

  private emit = (event: string, payload: unknown) => {
    this.listeners.get(event)?.forEach((listener) => listener(payload));
  };
}

describe('Call closes the SFU clients that a reconnect replaced', () => {
  let call: Call;
  let originalClient: StreamSfuClient;

  /** Joins the call; `answers` tells which of the later joins the SFU accepts. */
  const joinCall = async (...answers: boolean[]) => {
    FakeSfuSocket.answersJoin = [true, ...answers];
    await call['doJoin']({});
    originalClient = call['sfuClient']!;
    // a broken peer connection makes every retry a REJOIN
    call['publisher'] = fromPartial({
      isHealthy: () => false,
      getAnnouncedTracksForReconnect: () => [],
      dispose: vi.fn().mockResolvedValue(undefined),
    });
  };

  const isDisposed = (client: StreamSfuClient) =>
    client['abortController'].signal.aborted;

  beforeEach(async () => {
    FakeSfuSocket.instances = [];
    vi.stubGlobal('WebSocket', FakeSfuSocket);
    vi.spyOn(connectionUtils, 'sleep').mockResolvedValue(undefined);

    const streamClient = new StreamClient('test-key');
    call = new Call({
      type: 'default',
      id: 'test-call',
      streamClient,
      videoApi: new VideoApi(new ApiClient(streamClient)),
      clientEventReporter: new ClientEventReporter({
        streamClient,
        enabled: false,
      }),
      clientState: new ClientState(),
      ringing: false,
      watching: false,
    });
    call['joinResponseTimeout'] = 50;
    call['deviceSettingsAppliedOnce'] = true;
    let sfuCount = 0;
    vi.spyOn(call, 'doJoinRequest').mockImplementation(async () =>
      fromPartial({
        credentials: {
          server: {
            url: 'https://test.invalid',
            ws_endpoint: 'wss://test.invalid/ws',
            edge_name: `sfu-${sfuCount++}`,
          },
          token: 'token',
          ice_servers: [],
        },
        stats_options: {},
      }),
    );
    vi.spyOn(call, 'get').mockResolvedValue(fromPartial({}));
    vi.spyOn(
      call as unknown as { initPublisherAndSubscriber: () => Promise<void> },
      'initPublisherAndSubscriber',
    ).mockResolvedValue(undefined);
    vi.spyOn(
      call as unknown as { restoreICE: () => Promise<void> },
      'restoreICE',
    ).mockResolvedValue(undefined);
    await call['setup']();
  });

  afterEach(async () => {
    if (call.state.callingState !== CallingState.LEFT) await call.leave();
    vi.restoreAllMocks();
  });

  it('closes the original client when the first REJOIN succeeds', async () => {
    await joinCall(true);

    await call['reconnect'](WebsocketReconnectStrategy.REJOIN, 'test');

    const [original, second] = FakeSfuSocket.instances;
    expect(original.sentLeave).toBe(true);
    expect(original.readyState).toBe(FakeSfuSocket.CLOSED);
    expect(second.readyState).toBe(FakeSfuSocket.OPEN);
  });

  it('closes the original client when REJOIN succeeds after failed attempts', async () => {
    await joinCall(false, false, true);

    await call['reconnect'](WebsocketReconnectStrategy.REJOIN, 'test');

    expect(call.state.callingState).toBe(CallingState.JOINED);
    const [original, ...others] = FakeSfuSocket.instances;
    expect(original.sentLeave).toBe(true);
    expect(isDisposed(originalClient)).toBe(true);
    expect(original.readyState).toBe(FakeSfuSocket.CLOSED);
    expect(others.map((s) => s.readyState)).toEqual([
      FakeSfuSocket.CLOSED,
      FakeSfuSocket.CLOSED,
      FakeSfuSocket.OPEN,
    ]);
  });

  it('retries with FAST after a failed REJOIN using one session, then closes the original client', async () => {
    await joinCall(false, true);
    // healthy peer connections make the loop fall back to FAST
    call['publisher'] = undefined;

    await call['reconnect'](WebsocketReconnectStrategy.REJOIN, 'test');

    expect(call.state.callingState).toBe(CallingState.JOINED);
    const [original, failed, retry] = FakeSfuSocket.instances;
    expect(retry.joinRequest?.fastReconnect).toBe(true);
    // the session and the SFU it lives on must come from the same attempt
    expect(retry.joinRequest?.sessionId).toBe(failed.joinRequest?.sessionId);
    expect(retry.joinRequest?.reconnectDetails?.fromSfuId).toBe('sfu-1');
    expect(original.sentLeave).toBe(true);
    expect(original.readyState).toBe(FakeSfuSocket.CLOSED);
    expect(retry.sentLeave).toBe(false);
  });

  it('keeps only the original client while attempts keep failing', async () => {
    await joinCall(false, false, false);

    for (let i = 0; i < 3; i++) {
      await expect(call['reconnectRejoin']()).rejects.toThrow();
    }

    expect(Array.from(call['replacedSfuClients'])).toEqual([originalClient]);
  });

  it('closes the original client when the user leaves after a failed REJOIN', async () => {
    await joinCall(false);
    await expect(call['reconnectRejoin']()).rejects.toThrow();

    await call.leave();

    const [original] = FakeSfuSocket.instances;
    expect(original.sentLeave).toBe(true);
    expect(original.readyState).toBe(FakeSfuSocket.CLOSED);
  });

  it('closes the original client when the user leaves during a REJOIN', async () => {
    await joinCall(false);
    const reconnect = call['reconnect'](
      WebsocketReconnectStrategy.REJOIN,
      'test',
    );
    await vi.waitFor(() =>
      expect(FakeSfuSocket.instances[1]?.joinRequest).toBeDefined(),
    );

    await call.leave();
    await reconnect;

    expect(FakeSfuSocket.instances.map((s) => s.readyState)).toEqual([
      FakeSfuSocket.CLOSED,
      FakeSfuSocket.CLOSED,
    ]);
  });

  it('keeps the replaced client open while its replacement joins, also when an earlier join finishes meanwhile', async () => {
    FakeSfuSocket.answersJoin = [true, false, true];
    // the call is JOINED before its peer connections are set up, so a
    // reconnect can start while the first join is still running
    const peerConnections = promiseWithResolvers<void>();
    vi.mocked(call['initPublisherAndSubscriber']).mockReturnValueOnce(
      peerConnections.promise,
    );
    const firstJoin = call['doJoin']({});
    await vi.waitFor(() =>
      expect(call.state.callingState).toBe(CallingState.JOINED),
    );
    const reconnect = call['reconnect'](
      WebsocketReconnectStrategy.REJOIN,
      'test',
    );
    await vi.waitFor(() =>
      expect(FakeSfuSocket.instances[1]?.joinRequest).toBeDefined(),
    );

    peerConnections.resolve();
    await firstJoin;

    const [original, replacement] = FakeSfuSocket.instances;
    expect(original.readyState).toBe(FakeSfuSocket.OPEN);
    expect(replacement.readyState).toBe(FakeSfuSocket.OPEN);

    await reconnect;
    expect(original.readyState).toBe(FakeSfuSocket.CLOSED);
    expect(FakeSfuSocket.instances.at(-1)?.readyState).toBe(FakeSfuSocket.OPEN);
  });

  it('disposes a client whose socket dropped, without ending the resumed session', async () => {
    await joinCall(true);
    const [original] = FakeSfuSocket.instances;
    original.readyState = FakeSfuSocket.CLOSED;

    await call['reconnect'](WebsocketReconnectStrategy.FAST, 'test');

    const resumed = FakeSfuSocket.instances[1].joinRequest;
    expect(resumed?.sessionId).toBe(originalClient.sessionId);
    expect(isDisposed(originalClient)).toBe(true);
    expect(original.sentLeave).toBe(false);
  });
});
