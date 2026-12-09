import './mocks/webrtc.mocks';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DispatchableMessage, Dispatcher } from '../Dispatcher';
import { StreamSfuClient } from '../../StreamSfuClient';
import { Subscriber } from '../Subscriber';
import { CallingState, CallState } from '../../store';
import { SfuEvent, SubscriberOffer } from '../../gen/video/sfu/event/events';
import { ICERestartResponse } from '../../gen/video/sfu/signal_rpc/signal';
import {
  ErrorCode,
  PeerType,
  TrackType,
  WebsocketReconnectStrategy,
} from '../../gen/video/sfu/models/models';
import { NegotiationError } from '../NegotiationError';
import { ReconnectReason } from '../types';
import { IceTrickleBuffer } from '../IceTrickleBuffer';
import { StreamClient } from '../../coordinator/connection/client';
import { fromPartial } from '@total-typescript/shoehorn';

vi.mock('../../StreamSfuClient', () => {
  console.log('MOCKING StreamSfuClient');
  return {
    StreamSfuClient: vi.fn(),
  };
});

describe('Subscriber', () => {
  let sfuClient: StreamSfuClient;
  let subscriber: Subscriber;
  let state: CallState;
  let dispatcher: Dispatcher;

  beforeEach(() => {
    state = new CallState();
    dispatcher = new Dispatcher();
    sfuClient = new StreamSfuClient({
      dispatcher,
      sessionId: 'sessionId',
      streamClient: new StreamClient('abc'),
      cid: 'test:123',
      tag: 'test',
      credentials: {
        server: {
          url: 'https://getstream.io/',
          ws_endpoint: 'https://getstream.io/ws',
          edge_name: 'sfu-1',
        },
        token: 'token',
        ice_servers: [],
      },
      enableTracing: true,
    });
    // @ts-expect-error readonly field
    sfuClient.iceTrickleBuffer = new IceTrickleBuffer();

    subscriber = new Subscriber({
      sfuClient,
      dispatcher,
      state,
      connectionConfig: { iceServers: [] },
      tag: 'test',
      enableTracing: true,
    });
  });

  afterEach(async () => {
    vi.useRealTimers();
    vi.clearAllMocks();
    vi.resetModules();
    await subscriber.dispose();
  });

  describe('Subscriber ICE restart', () => {
    it(`should drop consequent ICE restart requests`, async () => {
      sfuClient.iceRestart = vi.fn();
      // @ts-expect-error - private field
      subscriber['pc'].signalingState = 'have-remote-offer';

      await subscriber.restartIce();
      expect(sfuClient.iceRestart).not.toHaveBeenCalled();
    });

    it('should skip ICE restart when connection is still new', async () => {
      sfuClient.iceRestart = vi.fn();
      // @ts-expect-error - private field
      subscriber['pc'].connectionState = 'new';

      await subscriber.restartIce();
      expect(sfuClient.iceRestart).not.toHaveBeenCalled();
    });

    it('should ask the SFU for ICE restart', async () => {
      sfuClient.iceRestart = vi.fn().mockResolvedValue({ response: {} });
      // @ts-expect-error - private field
      subscriber['pc'].connectionState = 'connected';

      await subscriber.restartIce();
      expect(sfuClient.iceRestart).toHaveBeenCalledWith({
        peerType: PeerType.SUBSCRIBER,
      });
    });

    const simulatePriorIceConnected = () => {
      // @ts-expect-error - private field
      subscriber['pc'].iceConnectionState = 'connected';
      subscriber['onIceConnectionStateChange']();
    };

    it(`should perform ICE restart when connection state changes to 'failed'`, () => {
      simulatePriorIceConnected();
      vi.spyOn(subscriber, 'restartIce').mockResolvedValue();
      // @ts-expect-error - private field
      subscriber['pc'].iceConnectionState = 'failed';
      subscriber['onIceConnectionStateChange']();
      expect(subscriber['restartIce']).toHaveBeenCalled();
    });

    it(`should perform ICE restart when connection state changes to 'disconnected'`, () => {
      simulatePriorIceConnected();
      vi.spyOn(subscriber, 'restartIce').mockResolvedValue();
      vi.useFakeTimers();
      // @ts-expect-error - private field
      subscriber['pc'].iceConnectionState = 'disconnected';
      subscriber['onIceConnectionStateChange']();
      vi.runOnlyPendingTimers();
      expect(subscriber.restartIce).toHaveBeenCalled();
    });

    it(`does NOT perform ICE restart when ICE never connected and state goes to 'failed' — emits REJOIN with 'ice_never_connected'`, () => {
      vi.spyOn(subscriber, 'restartIce').mockResolvedValue();
      subscriber['onReconnectionNeeded'] = vi.fn();
      // @ts-expect-error - private field
      subscriber['pc'].iceConnectionState = 'failed';
      subscriber['onIceConnectionStateChange']();
      expect(subscriber.restartIce).not.toHaveBeenCalled();
      expect(subscriber['onReconnectionNeeded']).toHaveBeenCalledWith(
        WebsocketReconnectStrategy.REJOIN,
        ReconnectReason.ICE_NEVER_CONNECTED,
        PeerType.SUBSCRIBER,
      );
    });

    it(`iceHasEverConnected tracks lifetime connectivity`, () => {
      expect(subscriber['iceHasEverConnected']).toBe(false);
      simulatePriorIceConnected();
      expect(subscriber['iceHasEverConnected']).toBe(true);
      // going disconnected does not reset the flag
      // @ts-expect-error - private field
      subscriber['pc'].iceConnectionState = 'disconnected';
      subscriber['onIceConnectionStateChange']();
      expect(subscriber['iceHasEverConnected']).toBe(true);
    });

    it(`should throw NegotiationError when SFU returns an error`, async () => {
      sfuClient.iceRestart = vi.fn().mockResolvedValue({
        response: {
          error: {
            code: ErrorCode.PARTICIPANT_SIGNAL_LOST,
            message: 'Signal lost',
          },
        } as ICERestartResponse,
      });

      // @ts-expect-error - private field
      subscriber['pc'].connectionState = 'connected';

      await expect(subscriber.restartIce()).rejects.toThrowError(
        NegotiationError,
      );
      expect(sfuClient.iceRestart).toHaveBeenCalledWith({
        peerType: PeerType.SUBSCRIBER,
      });
    });
  });

  describe('Subscriber negotiation', () => {
    const subscriberOffer: SubscriberOffer = {
      sdp: 'subscriber-offer-sdp',
      iceRestart: false,
      negotiationId: 10,
    };

    beforeEach(() => {
      sfuClient.sendAnswer = vi.fn().mockResolvedValue({ response: {} });
    });

    it('resets isIceRestarting once a negotiation completes', async () => {
      subscriber['isIceRestarting'] = true;

      await subscriber['negotiate'](subscriberOffer);

      expect(sfuClient.sendAnswer).toHaveBeenCalledWith({
        peerType: PeerType.SUBSCRIBER,
        sdp: '',
        negotiationId: 10,
      });
      expect(subscriber['isIceRestarting']).toBe(false);
    });

    it('resets isIceRestarting even when the negotiation fails', async () => {
      subscriber['isIceRestarting'] = true;
      sfuClient.sendAnswer = vi
        .fn()
        .mockRejectedValue(new Error('send answer failed'));

      await expect(subscriber['negotiate'](subscriberOffer)).rejects.toThrow(
        'send answer failed',
      );
      expect(subscriber['isIceRestarting']).toBe(false);
    });

    it('rolls back the remote description when a negotiation fails mid-offer', async () => {
      const setRemoteDescription = vi.fn().mockResolvedValue({});
      subscriber['pc'].setRemoteDescription = setRemoteDescription;
      // @ts-expect-error - readonly field
      subscriber['pc'].signalingState = 'have-remote-offer';
      sfuClient.sendAnswer = vi
        .fn()
        .mockRejectedValue(new Error('send answer failed'));

      await expect(subscriber['negotiate'](subscriberOffer)).rejects.toThrow(
        'send answer failed',
      );
      expect(setRemoteDescription).toHaveBeenCalledWith({ type: 'rollback' });
    });

    it('does not roll back when the peer connection never applied the offer', async () => {
      // signalingState stays 'stable' because setRemoteDescription rejected
      subscriber['pc'].setRemoteDescription = vi
        .fn()
        .mockRejectedValue(new Error('set remote description failed'));

      await expect(subscriber['negotiate'](subscriberOffer)).rejects.toThrow(
        'set remote description failed',
      );
      expect(subscriber['pc'].setRemoteDescription).not.toHaveBeenCalledWith({
        type: 'rollback',
      });
    });

    it('propagates the original error even when the rollback itself fails', async () => {
      subscriber['pc'].setRemoteDescription = vi
        .fn()
        .mockResolvedValueOnce({}) // applying the offer succeeds
        .mockRejectedValueOnce(new Error('rollback failed')); // rollback fails
      // @ts-expect-error - readonly field
      subscriber['pc'].signalingState = 'have-remote-offer';
      sfuClient.sendAnswer = vi
        .fn()
        .mockRejectedValue(new Error('send answer failed'));

      await expect(subscriber['negotiate'](subscriberOffer)).rejects.toThrow(
        'send answer failed',
      );
    });

    it('restores the previous generation in the buffer when a negotiation rolls back', async () => {
      const sdp = (ufrag: string) =>
        `v=0\r\na=ice-ufrag:${ufrag}\r\na=ice-pwd:pwd\r\n`;
      const updateActiveGeneration = vi.spyOn(
        sfuClient.iceTrickleBuffer,
        'updateActiveGeneration',
      );
      // previously-committed generation u0; the new (failing) offer is u1
      // @ts-expect-error - overriding readonly mock field
      subscriber['pc'].currentRemoteDescription = {
        type: 'offer',
        sdp: sdp('u0'),
      };
      // @ts-expect-error - overriding readonly mock field
      subscriber['pc'].remoteDescription = { type: 'offer', sdp: sdp('u1') };
      // @ts-expect-error - readonly field
      subscriber['pc'].signalingState = 'have-remote-offer';
      sfuClient.sendAnswer = vi
        .fn()
        .mockRejectedValue(new Error('send answer failed'));

      await expect(subscriber['negotiate'](subscriberOffer)).rejects.toThrow(
        'send answer failed',
      );

      // advanced to the new generation, then restored to the rolled-back one
      expect(updateActiveGeneration).toHaveBeenCalledWith(
        PeerType.SUBSCRIBER,
        sdp('u1'),
      );
      expect(updateActiveGeneration).toHaveBeenLastCalledWith(
        PeerType.SUBSCRIBER,
        sdp('u0'),
      );
    });
  });

  describe('negotiation failure recovery', () => {
    const offer = SubscriberOffer.create({
      sdp: 'offer-sdp',
      iceRestart: false,
    });
    const dispatchOffer = () =>
      dispatcher.dispatch(
        SfuEvent.create({
          eventPayload: {
            oneofKind: 'subscriberOffer',
            subscriberOffer: offer,
          },
        }) as DispatchableMessage<'subscriberOffer'>,
        'test',
      );
    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

    it('retries via ICE restart on a single negotiation failure', async () => {
      // @ts-expect-error - private method
      subscriber.negotiate = vi.fn().mockRejectedValue(new Error('boom'));
      // @ts-expect-error - protected method
      subscriber.tryRestartIce = vi.fn();
      subscriber['onReconnectionNeeded'] = vi.fn();

      dispatchOffer();
      await flush();

      // @ts-expect-error - protected method
      expect(subscriber.tryRestartIce).toHaveBeenCalledTimes(1);
      expect(subscriber['onReconnectionNeeded']).not.toHaveBeenCalled();
    });

    it('escalates to REJOIN after repeated failures instead of looping ICE restarts', async () => {
      // @ts-expect-error - private method
      subscriber.negotiate = vi.fn().mockRejectedValue(new Error('boom'));
      // @ts-expect-error - protected method
      subscriber.tryRestartIce = vi.fn();
      subscriber['onReconnectionNeeded'] = vi.fn();

      // three consecutive failures (the configured ceiling)
      for (let i = 0; i < 3; i++) {
        dispatchOffer();
        await flush();
      }

      // the first two fall through to an ICE restart; the third gives up and rejoins
      // @ts-expect-error - protected method
      expect(subscriber.tryRestartIce).toHaveBeenCalledTimes(2);
      expect(subscriber['onReconnectionNeeded']).toHaveBeenCalledWith(
        WebsocketReconnectStrategy.REJOIN,
        ReconnectReason.SUBSCRIBER_NEGOTIATION_FAILED,
        PeerType.SUBSCRIBER,
      );
    });

    it('resets the failure counter after a successful negotiation', async () => {
      // @ts-expect-error - private method
      subscriber.negotiate = vi
        .fn()
        .mockRejectedValueOnce(new Error('boom'))
        .mockRejectedValueOnce(new Error('boom'))
        .mockResolvedValueOnce(undefined)
        .mockRejectedValueOnce(new Error('boom'))
        .mockRejectedValueOnce(new Error('boom'));
      // @ts-expect-error - protected method
      subscriber.tryRestartIce = vi.fn();
      subscriber['onReconnectionNeeded'] = vi.fn();

      for (let i = 0; i < 5; i++) {
        dispatchOffer();
        await flush();
      }

      // four failures total, but never three in a row, so no REJOIN
      expect(subscriber['onReconnectionNeeded']).not.toHaveBeenCalled();
      // @ts-expect-error - protected method
      expect(subscriber.tryRestartIce).toHaveBeenCalledTimes(4);
    });
  });

  describe('ICE candidate trickling', () => {
    const trickle = (ufrag: string, candidate: string) => ({
      peerType: PeerType.SUBSCRIBER,
      iceCandidate: JSON.stringify({ usernameFragment: ufrag, candidate }),
    });

    const sdp = (ufrag: string) =>
      `v=0\r\na=ice-ufrag:${ufrag}\r\na=ice-pwd:pwd\r\n`;

    const setRemoteUfrag = (ufrag: string) => {
      // @ts-expect-error - overriding readonly remoteDescription on the mock
      subscriber['pc'].remoteDescription = { type: 'offer', sdp: sdp(ufrag) };
    };

    const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

    it('declares the active generation from the remote description and adds emitted candidates', async () => {
      const addIceCandidate = vi
        .spyOn(subscriber['pc'], 'addIceCandidate')
        .mockResolvedValue();
      const updateActiveGeneration = vi.spyOn(
        sfuClient.iceTrickleBuffer,
        'updateActiveGeneration',
      );
      setRemoteUfrag('u1');
      sfuClient.iceTrickleBuffer.push(trickle('u1', 'c1'));

      subscriber['addTrickledIceCandidates']();
      await flush();

      expect(updateActiveGeneration).toHaveBeenCalledWith(
        PeerType.SUBSCRIBER,
        sdp('u1'),
      );
      expect(addIceCandidate).toHaveBeenCalledWith({
        usernameFragment: 'u1',
        candidate: 'c1',
      });
    });

    it('does not re-add a superseded-generation candidate after an ICE restart', async () => {
      const addIceCandidate = vi
        .spyOn(subscriber['pc'], 'addIceCandidate')
        .mockResolvedValue();

      setRemoteUfrag('u0');
      sfuClient.iceTrickleBuffer.push(trickle('u0', 'c0'));
      subscriber['addTrickledIceCandidates']();
      await flush();
      expect(addIceCandidate).toHaveBeenCalledWith({
        usernameFragment: 'u0',
        candidate: 'c0',
      });

      addIceCandidate.mockClear();

      // ICE restart -> generation u1; the old u0 candidate must not be re-added
      setRemoteUfrag('u1');
      sfuClient.iceTrickleBuffer.push(trickle('u1', 'c1'));
      subscriber['addTrickledIceCandidates']();
      await flush();

      expect(addIceCandidate).toHaveBeenCalledWith({
        usernameFragment: 'u1',
        candidate: 'c1',
      });
      expect(addIceCandidate).not.toHaveBeenCalledWith({
        usernameFragment: 'u0',
        candidate: 'c0',
      });
    });
  });

  describe('OnTrack', () => {
    const audioStreamNamed = (trackLookupPrefix: string) => {
      const stream = new MediaStream();
      // @ts-expect-error - mock
      stream.id = `${trackLookupPrefix}:TRACK_TYPE_AUDIO`;
      return stream;
    };

    const audioTrack = () => {
      const track = new MediaStreamTrack();
      // @ts-expect-error - mock
      track.kind = 'audio';
      return track;
    };

    it('replaces the local capture stream with the echoed one, leaving the capture tracks live', () => {
      const captureTrack = audioTrack();
      const captureStream = new MediaStream();
      captureStream.getTracks = () => [captureTrack];
      const echoedStream = audioStreamNamed('self-lookup');
      // @ts-expect-error - incomplete mock
      state.updateOrAddParticipant('self-session', {
        sessionId: 'self-session',
        trackLookupPrefix: 'self-lookup',
        isLocalParticipant: true,
        audioStream: captureStream,
      });

      const onTrack = subscriber['handleOnTrack'];
      // @ts-expect-error - incomplete mock
      onTrack({ streams: [echoedStream], track: audioTrack() });

      const participant = state.participants.find(
        (p) => p.sessionId === 'self-session',
      );
      expect(participant?.audioStream).toBe(echoedStream);
      // the device manager owns the capture stream and is still publishing it
      expect(captureTrack.stop).not.toHaveBeenCalled();
      expect(captureStream.removeTrack).not.toHaveBeenCalled();
    });

    it('reports streams it received as self-subscribed, and capture streams as not', () => {
      const echoedStream = audioStreamNamed('self-lookup');
      const captureStream = new MediaStream();
      // @ts-expect-error - incomplete mock
      state.updateOrAddParticipant('self-session', {
        sessionId: 'self-session',
        trackLookupPrefix: 'self-lookup',
        isLocalParticipant: true,
      });

      const onTrack = subscriber['handleOnTrack'];
      // @ts-expect-error - incomplete mock
      onTrack({ streams: [echoedStream], track: audioTrack() });

      expect(subscriber.isSelfSubscribedStream(echoedStream)).toBe(true);
      expect(subscriber.isSelfSubscribedStream(captureStream)).toBe(false);
      expect(subscriber.isSelfSubscribedStream(undefined)).toBe(false);
    });

    it('should add unknown tracks to the to the call state', () => {
      const mediaStream = new MediaStream();
      const mediaStreamTrack = new MediaStreamTrack();
      // @ts-expect-error - mock
      mediaStream.id = '123:TRACK_TYPE_VIDEO';

      const registerOrphanedTrackSpy = vi.spyOn(state, 'registerOrphanedTrack');
      const updateParticipantSpy = vi.spyOn(state, 'updateParticipant');

      const onTrack = subscriber['handleOnTrack'];
      // @ts-expect-error - incomplete mock
      onTrack({ streams: [mediaStream], track: mediaStreamTrack });

      expect(registerOrphanedTrackSpy).toHaveBeenCalledWith({
        id: mediaStream.id,
        trackLookupPrefix: '123',
        track: mediaStream,
        trackType: TrackType.VIDEO,
      });
      expect(updateParticipantSpy).not.toHaveBeenCalled();
    });

    it('should assign known tracks to the participant', () => {
      const mediaStream = new MediaStream();
      const mediaStreamTrack = new MediaStreamTrack();
      // @ts-expect-error - mock
      mediaStream.id = '123:TRACK_TYPE_VIDEO';

      const registerOrphanedTrackSpy = vi.spyOn(state, 'registerOrphanedTrack');
      const updateParticipantSpy = vi.spyOn(state, 'updateParticipant');

      // @ts-expect-error - incomplete mock
      state.updateOrAddParticipant('session-id', {
        sessionId: 'session-id',
        trackLookupPrefix: '123',
      });

      const onTrack = subscriber['handleOnTrack'];
      // @ts-expect-error - incomplete mock
      onTrack({ streams: [mediaStream], track: mediaStreamTrack });

      expect(registerOrphanedTrackSpy).not.toHaveBeenCalled();
      expect(updateParticipantSpy).toHaveBeenCalledWith('session-id', {
        videoStream: mediaStream,
      });
    });

    it('should replace participant stream when a new one arrives', () => {
      const mediaStream = new MediaStream();
      const mediaStreamTrack = new MediaStreamTrack();
      // @ts-expect-error - mock
      mediaStream.id = '123:TRACK_TYPE_VIDEO';

      const updateParticipantSpy = vi.spyOn(state, 'updateParticipant');

      const baseStream = new MediaStream();
      const baseTrack = new MediaStreamTrack();
      vi.spyOn(baseStream, 'getTracks').mockReturnValue([baseTrack]);
      // @ts-expect-error - incomplete mock
      state.updateOrAddParticipant('session-id', {
        sessionId: 'session-id',
        trackLookupPrefix: '123',
        videoStream: baseStream,
      });

      const onTrack = subscriber['handleOnTrack'];
      // @ts-expect-error - incomplete mock
      onTrack({ streams: [mediaStream], track: mediaStreamTrack });

      expect(updateParticipantSpy).toHaveBeenCalledWith('session-id', {
        videoStream: mediaStream,
      });
      expect(baseStream.getTracks).toHaveBeenCalled();
      expect(baseTrack.stop).toHaveBeenCalled();
      expect(baseStream.removeTrack).toHaveBeenCalledWith(baseTrack);
    });

    it('should store receiver in orphaned track when E2EE is enabled', () => {
      const e2eeMock = {
        encrypt: vi.fn(),
        decrypt: vi.fn(),
      };
      subscriber.dispose();
      const e2eeState = new CallState();
      subscriber = new Subscriber({
        sfuClient,
        dispatcher,
        state: e2eeState,
        connectionConfig: { iceServers: [] },
        tag: 'test',
        enableTracing: true,
        e2ee: e2eeMock,
      });

      const mediaStream = new MediaStream();
      const mediaStreamTrack = new MediaStreamTrack();
      const receiver = {};
      // @ts-expect-error - mock
      mediaStream.id = 'orphan-prefix:TRACK_TYPE_VIDEO';

      const registerOrphanedTrackSpy = vi.spyOn(
        e2eeState,
        'registerOrphanedTrack',
      );
      const onTrack = subscriber['handleOnTrack'];
      // @ts-expect-error - incomplete mock
      onTrack({ streams: [mediaStream], track: mediaStreamTrack, receiver });

      // Decrypt is NOT called immediately for orphaned tracks
      expect(e2eeMock.decrypt).not.toHaveBeenCalled();
      // Receiver is stored with the orphaned track for later reconciliation
      expect(registerOrphanedTrackSpy).toHaveBeenCalledWith({
        id: mediaStream.id,
        trackLookupPrefix: 'orphan-prefix',
        track: mediaStream,
        trackType: TrackType.VIDEO,
        receiver,
      });
    });

    it('should decrypt with userId when participant is found', () => {
      const e2eeMock = {
        encrypt: vi.fn(),
        decrypt: vi.fn(),
      };
      subscriber.dispose();
      const e2eeState = new CallState();
      subscriber = new Subscriber({
        sfuClient,
        dispatcher,
        state: e2eeState,
        connectionConfig: { iceServers: [] },
        tag: 'test',
        enableTracing: true,
        e2ee: e2eeMock,
      });

      // Register a participant whose trackLookupPrefix matches the stream
      e2eeState.updateOrAddParticipant(
        'session-id',
        fromPartial({
          sessionId: 'session-id',
          userId: 'real-user-id',
          trackLookupPrefix: '123',
        }),
      );

      const mediaStream = new MediaStream();
      const mediaStreamTrack = new MediaStreamTrack();
      const receiver = {};
      // @ts-expect-error - mock
      mediaStream.id = '123:TRACK_TYPE_VIDEO';

      const onTrack = subscriber['handleOnTrack'];
      // @ts-expect-error - incomplete mock
      onTrack({ streams: [mediaStream], track: mediaStreamTrack, receiver });

      // Uses the participant's userId (not trackLookupPrefix) for key lookup
      expect(e2eeMock.decrypt).toHaveBeenCalledWith(
        receiver,
        'real-user-id',
        'VIDEO',
      );
    });
  });

  describe('interruptedTracks', () => {
    const setup = ({ muted = false }: { muted?: boolean } = {}) => {
      const mediaStream = new MediaStream();
      const track = new MediaStreamTrack();
      // @ts-expect-error - mock
      mediaStream.id = 'lookup:TRACK_TYPE_AUDIO';
      // @ts-expect-error - mock
      track.kind = 'audio';
      Object.defineProperty(track, 'muted', {
        configurable: true,
        get: () => muted,
      });
      // @ts-expect-error - incomplete mock
      state.updateOrAddParticipant('session-id', {
        sessionId: 'session-id',
        trackLookupPrefix: 'lookup',
      });

      const onTrack = subscriber['handleOnTrack'];
      // @ts-expect-error - incomplete mock
      onTrack({ streams: [mediaStream], track });

      const calls = (track.addEventListener as ReturnType<typeof vi.fn>).mock
        .calls;
      const handlers: Record<string, () => void> = {};
      for (const [event, handler] of calls) {
        handlers[event] = handler as () => void;
      }
      return { track, handlers };
    };

    const interruptedFor = (sessionId: string) =>
      state.participants.find((p) => p.sessionId === sessionId)
        ?.interruptedTracks ?? [];

    it('adds the track type when the mute handler fires', () => {
      const { handlers } = setup();
      expect(interruptedFor('session-id')).toEqual([]);

      handlers['mute']();

      expect(interruptedFor('session-id')).toEqual([TrackType.AUDIO]);
    });

    it('removes the track type when the unmute handler fires', () => {
      const { handlers } = setup();
      handlers['mute']();
      expect(interruptedFor('session-id')).toEqual([TrackType.AUDIO]);

      handlers['unmute']();

      expect(interruptedFor('session-id')).toEqual([]);
    });

    it('seeds the track type when the track arrives already muted', () => {
      setup({ muted: true });

      expect(interruptedFor('session-id')).toEqual([TrackType.AUDIO]);
    });

    it('clears the track type when the track ends', () => {
      const { handlers } = setup();
      handlers['mute']();
      expect(interruptedFor('session-id')).toEqual([TrackType.AUDIO]);

      handlers['ended']();

      expect(interruptedFor('session-id')).toEqual([]);
    });

    it('leaves the local participant alone on a self-sub track', () => {
      const mediaStream = new MediaStream();
      const track = new MediaStreamTrack();
      // @ts-expect-error - mock
      mediaStream.id = 'self-lookup:TRACK_TYPE_AUDIO';
      // @ts-expect-error - mock
      track.kind = 'audio';
      Object.defineProperty(track, 'muted', {
        configurable: true,
        get: () => true,
      });
      // @ts-expect-error - incomplete mock
      state.updateOrAddParticipant('self-session', {
        sessionId: 'self-session',
        trackLookupPrefix: 'self-lookup',
        isLocalParticipant: true,
        interruptedTracks: [],
      });

      const onTrack = subscriber['handleOnTrack'];
      // @ts-expect-error - incomplete mock
      onTrack({ streams: [mediaStream], track });

      expect(interruptedFor('self-session')).toEqual([]);

      const handlers: Record<string, () => void> = {};
      for (const [event, handler] of (
        track.addEventListener as ReturnType<typeof vi.fn>
      ).mock.calls) {
        handlers[event] = handler as () => void;
      }

      handlers['mute']();
      expect(interruptedFor('self-session')).toEqual([]);

      state.updateParticipant('self-session', {
        interruptedTracks: [TrackType.AUDIO],
      });
      handlers['unmute']();
      expect(interruptedFor('self-session')).toEqual([TrackType.AUDIO]);
    });

    it('ignores non-audio remote tracks to avoid Dynascale false positives', () => {
      // Remote video track.muted is dominated by viewport-driven
      // SFU unsubscriptions, so we deliberately only track audio
      // interruption on remote participants.
      const mediaStream = new MediaStream();
      const track = new MediaStreamTrack();
      // @ts-expect-error - mock
      mediaStream.id = 'video-lookup:TRACK_TYPE_VIDEO';
      // @ts-expect-error - mock
      track.kind = 'video';
      Object.defineProperty(track, 'muted', {
        configurable: true,
        get: () => true,
      });
      // @ts-expect-error - incomplete mock
      state.updateOrAddParticipant('video-session', {
        sessionId: 'video-session',
        trackLookupPrefix: 'video-lookup',
      });

      const onTrack = subscriber['handleOnTrack'];
      // @ts-expect-error - incomplete mock
      onTrack({ streams: [mediaStream], track });

      // Seeded muted track is ignored.
      expect(interruptedFor('video-session')).toEqual([]);

      // Subsequent mute / unmute events are ignored too.
      const calls = (track.addEventListener as ReturnType<typeof vi.fn>).mock
        .calls;
      const handlers: Record<string, () => void> = {};
      for (const [event, handler] of calls) {
        handlers[event] = handler as () => void;
      }
      handlers['mute']();
      handlers['unmute']();
      expect(interruptedFor('video-session')).toEqual([]);
    });

    it('does not mutate state for orphaned tracks until associated', () => {
      const mediaStream = new MediaStream();
      const track = new MediaStreamTrack();
      // @ts-expect-error - mock
      mediaStream.id = 'orphan:TRACK_TYPE_AUDIO';
      // @ts-expect-error - mock
      track.kind = 'audio';

      const onTrack = subscriber['handleOnTrack'];
      // @ts-expect-error - incomplete mock
      onTrack({ streams: [mediaStream], track });

      const calls = (track.addEventListener as ReturnType<typeof vi.fn>).mock
        .calls;
      const handlers: Record<string, () => void> = {};
      for (const [event, handler] of calls) {
        handlers[event] = handler as () => void;
      }

      // Orphan: handler fires before the participant exists.
      handlers['mute']();
      expect(state.participants).toEqual([]);

      // Once the participant is registered, the next event lands.
      // @ts-expect-error - incomplete mock
      state.updateOrAddParticipant('orphan-session', {
        sessionId: 'orphan-session',
        trackLookupPrefix: 'orphan',
      });
      handlers['mute']();

      expect(interruptedFor('orphan-session')).toEqual([TrackType.AUDIO]);
    });
  });

  describe('Negotiation', () => {
    it('negotiates with the SFU', async () => {
      sfuClient.sendAnswer = vi.fn();
      subscriber['pc'].createAnswer = vi
        .fn()
        .mockResolvedValue({ sdp: 'answer-sdp' });
      vi.spyOn(subscriber['pc'], 'setRemoteDescription').mockResolvedValue();

      const offer = SubscriberOffer.create({
        sdp: 'offer-sdp',
        negotiationId: 42,
      });
      // @ts-expect-error - private method
      await subscriber.negotiate(offer);
      expect(subscriber['pc'].setRemoteDescription).toHaveBeenCalledWith({
        type: 'offer',
        sdp: 'offer-sdp',
      });

      expect(subscriber['pc'].createAnswer).toHaveBeenCalled();
      expect(sfuClient.sendAnswer).toHaveBeenCalledWith({
        peerType: PeerType.SUBSCRIBER,
        sdp: 'answer-sdp',
        negotiationId: 42,
      });
    });
  });

  describe('Event handling', () => {
    it('handles SubscriberOffer', async () => {
      // @ts-expect-error - private method
      subscriber.negotiate = vi.fn();
      const subscriberOffer = SubscriberOffer.create({
        sdp: 'offer-sdp',
        iceRestart: false,
      });
      dispatcher.dispatch(
        SfuEvent.create({
          eventPayload: {
            oneofKind: 'subscriberOffer',
            subscriberOffer,
          },
        }) as DispatchableMessage<'subscriberOffer'>,
        'test',
      );

      // @ts-expect-error - private method
      expect(subscriber.negotiate).toHaveBeenCalledWith(subscriberOffer);
    });

    it('handles SubscriberOffer when SFU tag changes', () => {
      // @ts-expect-error - private method
      subscriber.negotiate = vi.fn();
      const subscriberOffer = SubscriberOffer.create({
        sdp: 'offer-sdp',
        iceRestart: true,
      });

      const nextSfuClient = {
        ...sfuClient,
        tag: 'next-tag',
      } as StreamSfuClient;
      subscriber.setSfuClient(nextSfuClient);

      dispatcher.dispatch(
        SfuEvent.create({
          eventPayload: {
            oneofKind: 'subscriberOffer',
            subscriberOffer,
          },
        }) as DispatchableMessage<'subscriberOffer'>,
        'test',
      );
      dispatcher.dispatch(
        SfuEvent.create({
          eventPayload: {
            oneofKind: 'subscriberOffer',
            subscriberOffer,
          },
        }) as DispatchableMessage<'subscriberOffer'>,
        'next-tag',
      );

      // @ts-expect-error - private method
      expect(subscriber.negotiate).toHaveBeenCalledTimes(1);
      // @ts-expect-error - private method
      expect(subscriber.negotiate).toHaveBeenCalledWith(subscriberOffer);
    });
  });

  describe('TURN fallback and mid-call failover config', () => {
    const turnIceServers: RTCIceServer[] = [
      { urls: 'turns:turn.example.invalid:443?transport=tcp' },
    ];

    it('applyTurnConfig preserves pc.getConfiguration() fields including certificates and is one-shot', () => {
      const pc = subscriber['pc'];
      const setConfiguration = vi.fn();
      const cert = {} as RTCCertificate;
      pc.setConfiguration = setConfiguration;
      pc.getConfiguration = vi.fn().mockReturnValue({
        iceServers: [],
        iceCandidatePoolSize: 1,
        bundlePolicy: 'max-bundle',
        certificates: [cert],
      });

      const appliedFirst = subscriber.applyTurnConfig({
        iceServers: turnIceServers,
        certificates: [{} as RTCCertificate],
      });
      const appliedSecond = subscriber.applyTurnConfig({
        iceServers: turnIceServers,
      });

      expect(appliedFirst).toBe(true);
      expect(appliedSecond).toBe(false);
      expect(setConfiguration).toHaveBeenCalledTimes(1);
      expect(setConfiguration).toHaveBeenCalledWith({
        iceServers: turnIceServers,
        iceCandidatePoolSize: 1,
        bundlePolicy: 'max-bundle',
        certificates: [cert],
      });
    });

    it('silently applies TURN config without restarting ICE when direct UDP connects', () => {
      vi.useFakeTimers();
      const pc = subscriber['pc'];
      const setConfiguration = vi.fn();
      pc.setConfiguration = setConfiguration;
      pc.getConfiguration = vi.fn().mockReturnValue({
        iceServers: [],
        iceCandidatePoolSize: 1,
      });
      const restartIceSpy = vi
        .spyOn(subscriber, 'restartIce')
        .mockResolvedValue(undefined);
      const onBeforeFallback = vi.fn();

      // @ts-expect-error - test mock property
      pc.iceConnectionState = 'checking';
      subscriber.scheduleTurnFallback(
        { iceServers: turnIceServers, iceCandidatePoolSize: 1 },
        600,
        onBeforeFallback,
      );

      // Direct UDP connects before fallback timer expires
      // @ts-expect-error - test mock property
      pc.iceConnectionState = 'connected';
      for (const [ev, handler] of vi.mocked(pc.addEventListener).mock.calls) {
        if (
          ev === 'iceconnectionstatechange' &&
          typeof handler === 'function'
        ) {
          handler(new Event('iceconnectionstatechange'));
        }
      }

      expect(setConfiguration).toHaveBeenCalledTimes(1);
      expect(setConfiguration).toHaveBeenCalledWith({
        iceServers: turnIceServers,
        iceCandidatePoolSize: 1,
      });
      expect(restartIceSpy).not.toHaveBeenCalled();
      expect(onBeforeFallback).not.toHaveBeenCalled();

      // Advancing past delay must not trigger a fallback restart
      vi.advanceTimersByTime(2000);
      expect(restartIceSpy).not.toHaveBeenCalled();
    });

    it('applies TURN config, runs onBeforeFallback, and restarts ICE on fallback timeout', async () => {
      vi.useFakeTimers();
      const pc = subscriber['pc'];
      const setConfiguration = vi.fn();
      pc.setConfiguration = setConfiguration;
      pc.getConfiguration = vi.fn().mockReturnValue({
        iceServers: [],
        iceCandidatePoolSize: 1,
      });
      const restartIceSpy = vi
        .spyOn(subscriber, 'restartIce')
        .mockResolvedValue(undefined);
      const onBeforeFallback = vi.fn();

      // @ts-expect-error - test mock property
      pc.iceConnectionState = 'checking';
      subscriber.scheduleTurnFallback(
        { iceServers: turnIceServers, iceCandidatePoolSize: 1 },
        600,
        onBeforeFallback,
      );

      vi.advanceTimersByTime(600);
      expect(onBeforeFallback).toHaveBeenCalledTimes(1);
      expect(setConfiguration).toHaveBeenCalledWith({
        iceServers: turnIceServers,
        iceCandidatePoolSize: 1,
      });
      expect(restartIceSpy).toHaveBeenCalledTimes(1);
    });

    it('defers BasePeerConnection pre-connect REJOIN when TURN fallback handles early failed state', () => {
      vi.useFakeTimers();
      const onReconnectionNeeded = vi.fn();
      const subWithReconnect = new Subscriber({
        sfuClient,
        dispatcher,
        state,
        connectionConfig: { iceServers: [] },
        tag: 'test',
        enableTracing: true,
        onReconnectionNeeded,
      });
      const pc = subWithReconnect['pc'];
      const setConfiguration = vi.fn();
      pc.setConfiguration = setConfiguration;
      pc.getConfiguration = vi.fn().mockReturnValue({
        iceServers: [],
        iceCandidatePoolSize: 1,
      });
      const restartIceSpy = vi
        .spyOn(subWithReconnect, 'restartIce')
        .mockResolvedValue(undefined);

      // @ts-expect-error - test mock property
      pc.iceConnectionState = 'checking';
      subWithReconnect.scheduleTurnFallback(
        { iceServers: turnIceServers, iceCandidatePoolSize: 1 },
        600,
      );

      // Early pre-connect failure should trigger TURN fallback, not immediate REJOIN
      // @ts-expect-error - test mock property
      pc.iceConnectionState = 'failed';
      for (const [ev, handler] of vi.mocked(pc.addEventListener).mock.calls) {
        if (
          ev === 'iceconnectionstatechange' &&
          typeof handler === 'function'
        ) {
          handler(new Event('iceconnectionstatechange'));
        }
      }

      expect(onReconnectionNeeded).not.toHaveBeenCalled();
      expect(setConfiguration).toHaveBeenCalledTimes(1);
      expect(restartIceSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('pending subscriberOffer replay and REJOIN stale-restart guard', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('replays a buffered subscriberOffer on construction and on setSfuClient', async () => {
      const offer = {
        sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\n',
        negotiationId: 7,
        iceRestart: false,
      };
      const consumePendingSubscriberOffer = vi.fn().mockReturnValueOnce(offer);
      const sfuWithBufferedOffer = {
        ...sfuClient,
        tag: 'buffered-1',
        consumePendingSubscriberOffer,
      } as unknown as StreamSfuClient;

      const sub = new Subscriber({
        sfuClient: sfuWithBufferedOffer,
        dispatcher,
        state,
        connectionConfig: { iceServers: [] },
        tag: 'buffered-1',
        enableTracing: false,
      });

      await vi.waitFor(() => {
        expect(sub['pc'].setRemoteDescription).toHaveBeenCalledWith({
          type: 'offer',
          sdp: offer.sdp,
        });
      });

      const fastOffer = {
        sdp: 'v=0\r\nm=audio 9 UDP/TLS/RTP/SAVPF 111\r\na=ice-ufrag:new\r\n',
        negotiationId: 8,
        iceRestart: true,
      };
      const nextSfuClient = {
        ...sfuClient,
        tag: 'buffered-2',
        consumePendingSubscriberOffer: vi.fn().mockReturnValueOnce(fastOffer),
      } as unknown as StreamSfuClient;

      sub.setSfuClient(nextSfuClient);

      await vi.waitFor(() => {
        expect(sub['pc'].setRemoteDescription).toHaveBeenCalledWith({
          type: 'offer',
          sdp: fastOffer.sdp,
        });
      });

      await sub.dispose();
    });

    it('ignores disconnected/failed transitions on an already-connected PC while Call is JOINING during REJOIN', () => {
      vi.useFakeTimers();
      const pc = subscriber['pc'];
      const restartIceSpy = vi
        .spyOn(subscriber, 'restartIce')
        .mockResolvedValue(undefined);

      // Mark subscriber as previously connected
      // @ts-expect-error - test mock property
      pc.iceConnectionState = 'connected';
      for (const [ev, handler] of vi.mocked(pc.addEventListener).mock.calls) {
        if (
          ev === 'iceconnectionstatechange' &&
          typeof handler === 'function'
        ) {
          handler(new Event('iceconnectionstatechange'));
        }
      }

      // Simulate Call.doJoin setting CallingState.JOINING during REJOIN
      state.setCallingState(CallingState.JOINING);
      // @ts-expect-error - test mock property
      pc.iceConnectionState = 'disconnected';
      for (const [ev, handler] of vi.mocked(pc.addEventListener).mock.calls) {
        if (
          ev === 'iceconnectionstatechange' &&
          typeof handler === 'function'
        ) {
          handler(new Event('iceconnectionstatechange'));
        }
      }

      vi.advanceTimersByTime(5000);
      expect(restartIceSpy).not.toHaveBeenCalled();
    });
  });

  describe('waitForOffer', () => {
    const dispatchOffer = () =>
      dispatcher.dispatch(
        SfuEvent.create({
          eventPayload: {
            oneofKind: 'subscriberOffer',
            subscriberOffer: SubscriberOffer.create({ sdp: 'offer-sdp' }),
          },
        }) as DispatchableMessage<'subscriberOffer'>,
        'test',
      );
    const markNegotiated = () => {
      // @ts-expect-error - overriding readonly remoteDescription on the mock
      subscriber['pc'].remoteDescription = { type: 'offer', sdp: 'v=0' };
      // @ts-expect-error - private method
      subscriber.negotiate = vi.fn().mockResolvedValue(undefined);
    };

    it('resolves true right away when the subscriber was never negotiated', async () => {
      await expect(subscriber.waitForOffer()).resolves.toBe(true);
    });

    it('resolves true when an offer arrives', async () => {
      markNegotiated();
      const wait = subscriber.waitForOffer();
      dispatchOffer();
      await expect(wait).resolves.toBe(true);
    });

    it('resolves false and traces it when no offer arrives in time', async () => {
      vi.useFakeTimers();
      markNegotiated();
      const trace = vi.spyOn(subscriber.tracer!, 'trace');
      const wait = subscriber.waitForOffer();
      // no offer is dispatched: the SFU stays silent
      await vi.advanceTimersByTimeAsync(5000);
      await expect(wait).resolves.toBe(false);
      expect(trace).toHaveBeenCalledWith('subscriber.offerTimeout', 5000);
    });

    it('releases a pending wait when the handlers are detached', async () => {
      markNegotiated();
      const wait = subscriber.waitForOffer();
      subscriber.detachEventHandlers();
      await expect(wait).resolves.toBe(true);
    });
  });
});
