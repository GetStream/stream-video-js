/**
 * @vitest-environment happy-dom
 */

import '../rtc/__tests__/mocks/webrtc.mocks';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fromPartial } from '@total-typescript/shoehorn';
import { Call } from '../Call';
import { StreamClient } from '../coordinator/connection/client';
import { ClientEventReporter } from '../reporting';
import { generateUUIDv4 } from '../coordinator/connection/utils';
import { CallingState, StreamVideoWriteableStateStore } from '../store';
import { StreamVideoClient } from '../StreamVideoClient';
import type {
  CallRingEvent,
  GetOrCreateCallResponse,
  JoinCallRequest,
  JoinCallResponse,
  RingCallResponse,
} from '../gen/coordinator';
import { CallRingPayload } from './data';

const ME = 'jane';

const createCall = (ringing = false) => {
  const clientStore = new StreamVideoWriteableStateStore();
  clientStore.setConnectedUser(fromPartial({ id: ME }));
  const streamClient = new StreamClient('abc');
  return new Call({
    type: 'default',
    id: generateUUIDv4(),
    streamClient,
    clientEventReporter: new ClientEventReporter({
      streamClient,
      enabled: false,
    }),
    clientStore,
    ringing,
  });
};

type Endpoint = 'accept' | 'reject' | 'join' | 'ring' | 'getOrCreate';

/** Names the coordinator endpoint of a call that `url` addresses. */
const endpointOf = (url: unknown) => {
  const [, , , , endpoint = 'getOrCreate'] = String(url).split('/');
  return endpoint as Endpoint;
};

const ringEvent = (call: Call, ring_id?: string): CallRingEvent => ({
  ...CallRingPayload,
  call_cid: call.cid,
  call: {
    ...CallRingPayload.call,
    type: call.type,
    id: call.id,
    cid: call.cid,
  },
  ring_id,
});

const callResponse = (call: Call, ring_id?: string) =>
  fromPartial<GetOrCreateCallResponse & JoinCallResponse>({
    call: { ...CallRingPayload.call, type: call.type, id: call.id },
    members: [],
    own_capabilities: [],
    ...(ring_id && { ring_id }),
  });

describe('Call ring id', () => {
  let call: Call;

  beforeEach(() => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      headers: { get: () => 'AMS1-P2' },
    } as unknown as Response);
    // the speaker watches for device changes; happy-dom has no mediaDevices
    vi.stubGlobal('navigator', {
      ...navigator,
      mediaDevices: {
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
        enumerateDevices: vi.fn().mockResolvedValue([]),
      },
    });
    call = createCall(true);
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /**
   * Mocks the coordinator requests of a call. Returns the bodies sent to an
   * endpoint, and lets a test set what an endpoint answers.
   */
  const mockRequests = (target: Call) => {
    const answers: Partial<Record<Endpoint, unknown>> = {
      join: callResponse(target),
      getOrCreate: callResponse(target),
    };
    const request = vi
      .spyOn(target.streamClient, 'doAxiosRequest')
      .mockImplementation(
        async (_method, url) =>
          answers[endpointOf(url)] ?? fromPartial({ duration: '1ms' }),
      );
    return {
      sent: (endpoint: Endpoint) =>
        request.mock.calls
          .filter(([, url]) => endpointOf(url) === endpoint)
          .map(([, , body]) => body),
      answer: (endpoint: Endpoint, response: unknown) => {
        answers[endpoint] = response;
      },
    };
  };

  describe('sources', () => {
    it('is unknown on a new call', () => {
      expect(call.ringId).toBeUndefined();
    });

    it('takes it from the call.ring event before anything is awaited', async () => {
      const update = call.updateFromRingingEvent(ringEvent(call, 'ring-1'));
      expect(call.ringId).toBe('ring-1');
      await update;
    });

    it('takes it from the ring() response', async () => {
      mockRequests(call).answer(
        'ring',
        fromPartial<RingCallResponse>({ members_ids: [], ring_id: 'ring-2' }),
      );
      await call.ring();
      expect(call.ringId).toBe('ring-2');
    });

    it('takes it from getOrCreate() when the request rang', async () => {
      mockRequests(call).answer('getOrCreate', callResponse(call, 'ring-3'));
      await call.getOrCreate({ ring: true });
      expect(call.ringId).toBe('ring-3');
    });

    it('ignores a ring id in getOrCreate() when the request did not ring', async () => {
      mockRequests(call).answer('getOrCreate', callResponse(call, 'ring-3'));
      await call.getOrCreate();
      expect(call.ringId).toBeUndefined();
    });

    it('takes it from the join response when the join rang', async () => {
      const caller = createCall();
      mockRequests(caller).answer('join', callResponse(caller, 'ring-4'));
      await caller.doJoinRequest({ ring: true });
      expect(caller.ringId).toBe('ring-4');
    });

    it('takes it from setRingId()', () => {
      call.setRingId('ring-5');
      expect(call.ringId).toBe('ring-5');
    });

    it('lets a newer ring replace an older one', async () => {
      await call.updateFromRingingEvent(ringEvent(call, 'ring-old'));
      await call.updateFromRingingEvent(ringEvent(call, 'ring-new'));
      expect(call.ringId).toBe('ring-new');

      call.setRingId('ring-from-push');
      expect(call.ringId).toBe('ring-from-push');
    });

    it('clears it on a newer ring event without a ring id', async () => {
      const { sent } = mockRequests(call);
      await call.updateFromRingingEvent(ringEvent(call, 'ring-1'));
      await call.updateFromRingingEvent(ringEvent(call));
      expect(call.ringId).toBeUndefined();
      // an older ring's id is never sent for the newer ring
      await call.accept();
      expect(sent('accept')).toEqual([undefined]);
    });

    it('clears it on setRingId() with no ring id', () => {
      call.setRingId('ring-1');
      call.setRingId(undefined);
      expect(call.ringId).toBeUndefined();
      call.setRingId('ring-2');
      call.setRingId('');
      expect(call.ringId).toBeUndefined();
    });

    it('keeps it when a response carries none', async () => {
      call.setRingId('ring-1');
      mockRequests(call).answer(
        'ring',
        fromPartial<RingCallResponse>({ members_ids: [] }),
      );

      await call.ring();
      await call.getOrCreate({ ring: true });
      await call.doJoinRequest({ ring: true });

      expect(call.ringId).toBe('ring-1');
    });

    it('does not keep a getOrCreate() ring id that arrives after a leave', async () => {
      let late!: (r: GetOrCreateCallResponse) => void;
      const { sent, answer } = mockRequests(call);
      answer('getOrCreate', new Promise((resolve) => (late = resolve)));
      const creating = call.getOrCreate({ ring: true });
      await vi.waitFor(() => expect(sent('getOrCreate')).toHaveLength(1));
      await call.leave();
      late(callResponse(call, 'ring-late'));
      await creating;
      expect(call.ringId).toBeUndefined();
    });

    it('does not keep a ring id that arrives after a leave', async () => {
      let late!: (r: RingCallResponse) => void;
      mockRequests(call).answer(
        'ring',
        new Promise((resolve) => (late = resolve)),
      );
      const ringing = call.ring();
      await call.leave();
      late(fromPartial({ members_ids: [], ring_id: 'ring-late' }));
      await ringing;
      expect(call.ringId).toBeUndefined();
    });
  });

  describe('requests', () => {
    it('sends it on accept', async () => {
      const { sent } = mockRequests(call);
      call.setRingId('ring-1');
      await call.accept();
      expect(sent('accept')).toEqual([{ ring_id: 'ring-1' }]);
    });

    it('sends it on reject, next to the reason', async () => {
      const { sent } = mockRequests(call);
      call.setRingId('ring-1');
      await call.reject('busy');
      expect(sent('reject')).toEqual([{ reason: 'busy', ring_id: 'ring-1' }]);
    });

    it('sends it on the join request', async () => {
      const { sent } = mockRequests(call);
      call.setRingId('ring-1');
      await call.doJoinRequest();
      const [request] = sent('join') as JoinCallRequest[];
      expect(request.ring_id).toBe('ring-1');
    });

    it('sends the newest ring id', async () => {
      const { sent } = mockRequests(call);
      await call.updateFromRingingEvent(ringEvent(call, 'ring-old'));
      await call.updateFromRingingEvent(ringEvent(call, 'ring-new'));
      await call.accept();
      expect(sent('accept')).toEqual([{ ring_id: 'ring-new' }]);
    });

    it('sends it on the join and on the accept that the join makes', async () => {
      const { sent } = mockRequests(call);
      await call.updateFromRingingEvent(ringEvent(call, 'ring-1'));
      await call.doJoinRequest();
      const [request] = sent('join') as JoinCallRequest[];
      expect(request.ring_id).toBe('ring-1');
      expect(sent('accept')).toEqual([{ ring_id: 'ring-1' }]);
    });

    it('sends nothing when no ring id is known', async () => {
      const { sent } = mockRequests(call);
      await call.accept();
      await call.reject();
      await call.doJoinRequest();
      // the join of a ringing call accepts it too
      expect(sent('accept')).toEqual([undefined, undefined]);
      expect(sent('reject')).toEqual([{ reason: 'decline' }]);
      expect(sent('join')[0]).not.toHaveProperty('ring_id');
    });
  });

  describe('leave', () => {
    it('clears it', async () => {
      mockRequests(call);
      await call.updateFromRingingEvent(ringEvent(call, 'ring-1'));
      await call.leave();
      expect(call.state.callingState).toBe(CallingState.LEFT);
      expect(call.ringId).toBeUndefined();
    });

    it('still sends it on the reject that leave() makes', async () => {
      const { sent } = mockRequests(call);
      await call.updateFromRingingEvent(ringEvent(call, 'ring-1'));
      expect(call.state.callingState).toBe(CallingState.RINGING);
      await call.leave({ reject: true, reason: 'decline' });
      await vi.waitFor(() =>
        expect(sent('reject')).toEqual([
          { reason: 'decline', ring_id: 'ring-1' },
        ]),
      );
      expect(call.ringId).toBeUndefined();
    });
  });

  describe('busy reject of an incoming ring', () => {
    /** Mocks the client's requests and returns the bodies of its rejects. */
    const mockRejects = (client: StreamVideoClient) => {
      const request = vi
        .spyOn(client.streamClient, 'doAxiosRequest')
        .mockResolvedValue(fromPartial({ duration: '1ms' }));
      return () =>
        request.mock.calls
          .filter(([, url]) => endpointOf(url) === 'reject')
          .map(([, , body]) => body);
    };

    it('sends the ring id when the rung call is already in the store', async () => {
      const client = new StreamVideoClient({
        apiKey: 'abc',
        options: { rejectCallWhenBusy: true },
      });
      const store = client['writeableStateStore'];
      store.setConnectedUser(fromPartial({ id: ME }));
      const ongoing = fromPartial<Call>({
        cid: 'default:ongoing',
        ringing: true,
        state: { callingState: CallingState.JOINED },
      });
      const [type, id] = CallRingPayload.call_cid.split(':');
      const stored = new Call({
        type,
        id,
        streamClient: client.streamClient,
        clientEventReporter: new ClientEventReporter({
          streamClient: client.streamClient,
          enabled: false,
        }),
        clientStore: store,
      });
      stored.setRingId('ring-earlier');
      store.setCalls([ongoing, stored]);
      const rejected = mockRejects(client);

      await client['initCallFromEvent']({
        ...CallRingPayload,
        ring_id: 'ring-busy',
      });

      expect(rejected()).toEqual([{ reason: 'busy', ring_id: 'ring-busy' }]);
    });

    it('sends no older ring id when the rejected ring carries none', async () => {
      const client = new StreamVideoClient({
        apiKey: 'abc',
        options: { rejectCallWhenBusy: true },
      });
      const store = client['writeableStateStore'];
      store.setConnectedUser(fromPartial({ id: ME }));
      const ongoing = fromPartial<Call>({
        cid: 'default:ongoing',
        ringing: true,
        state: { callingState: CallingState.JOINED },
      });
      const [type, id] = CallRingPayload.call_cid.split(':');
      const stored = new Call({
        type,
        id,
        streamClient: client.streamClient,
        clientEventReporter: new ClientEventReporter({
          streamClient: client.streamClient,
          enabled: false,
        }),
        clientStore: store,
      });
      stored.setRingId('ring-earlier');
      store.setCalls([ongoing, stored]);
      const rejected = mockRejects(client);

      await client['initCallFromEvent']({ ...CallRingPayload });

      expect(rejected()).toEqual([{ reason: 'busy' }]);
    });

    it('sends the ring id of the ring it rejects', async () => {
      const client = new StreamVideoClient({
        apiKey: 'abc',
        options: { rejectCallWhenBusy: true },
      });
      const store = client['writeableStateStore'];
      store.setConnectedUser(fromPartial({ id: ME }));
      // a ringing call in progress makes the user busy
      const ongoing = fromPartial<Call>({
        cid: 'default:ongoing',
        ringing: true,
        state: { callingState: CallingState.JOINED },
      });
      store.setCalls([ongoing]);
      const rejected = mockRejects(client);

      await client['initCallFromEvent']({
        ...CallRingPayload,
        ring_id: 'ring-busy',
      });

      expect(rejected()).toEqual([{ reason: 'busy', ring_id: 'ring-busy' }]);
    });
  });

  describe('ring push (React Native)', () => {
    /** Installs the RN bridge with a push ring id store holding `pushRingId`. */
    const install = (
      pushRingId?: string,
      callingX: Record<string, unknown> = {},
    ) => {
      const getPushRingId = vi.fn<(cid: string) => string | undefined>(
        () => pushRingId,
      );
      const releasePushRingId = vi.fn();
      globalThis.streamRNVideoSDK = {
        callingX: {
          joinCall: vi.fn(),
          endCall: vi.fn(),
          registerOutgoingCall: vi.fn(),
          getPushRingId,
          releasePushRingId,
          ...callingX,
        },
        // `leave()` reaches this unconditionally
        callManager: { start: vi.fn(), stop: vi.fn() },
      } as any;
      return { getPushRingId, releasePushRingId };
    };

    afterEach(() => {
      globalThis.streamRNVideoSDK = undefined;
    });

    it('sends the push ring id of an incoming ring on accept, reject and join', async () => {
      const { getPushRingId } = install('ring-push');
      const { sent } = mockRequests(call);

      await call.accept();
      await call.reject();
      await call.doJoinRequest();

      expect(getPushRingId).toHaveBeenCalledWith(call.cid);
      expect(sent('accept')).toContainEqual({ ring_id: 'ring-push' });
      expect(sent('reject')).toContainEqual({
        reason: 'decline',
        ring_id: 'ring-push',
      });
      const [request] = sent('join') as JoinCallRequest[];
      expect(request.ring_id).toBe('ring-push');
      expect(call.ringId).toBe('ring-push');
    });

    it('sends it on the reject that leave() makes', async () => {
      install('ring-push');
      const { sent } = mockRequests(call);
      await call.updateFromRingingEvent(ringEvent(call));
      expect(call.state.callingState).toBe(CallingState.RINGING);

      await call.leave({ reject: true, reason: 'decline' });

      await vi.waitFor(() =>
        expect(sent('reject')).toContainEqual({
          reason: 'decline',
          ring_id: 'ring-push',
        }),
      );
    });

    it('keeps the call its own ring id', async () => {
      const { getPushRingId } = install('ring-push');
      const { sent } = mockRequests(call);
      await call.updateFromRingingEvent(ringEvent(call, 'ring-ws'));

      await call.accept();

      expect(sent('accept')).toContainEqual({ ring_id: 'ring-ws' });
      expect(getPushRingId).not.toHaveBeenCalled();
    });

    it('takes no push ring id for a ringing call this user created', async () => {
      const { getPushRingId } = install('ring-push');
      const { sent } = mockRequests(call);
      call.state.updateFromCallResponse({
        ...CallRingPayload.call,
        created_by: { ...CallRingPayload.call.created_by, id: ME },
      });
      expect(call.isCreatedByMe).toBeTruthy();

      await call.reject('cancel');

      expect(sent('reject')).toContainEqual({ reason: 'cancel' });
      expect(getPushRingId).not.toHaveBeenCalled();
    });

    it('takes no push ring id for a call that is not ringing', async () => {
      const { getPushRingId } = install('ring-push');
      const notRinging = createCall(false);
      const { sent } = mockRequests(notRinging);

      await notRinging.doJoinRequest();

      expect(sent('join')[0]).not.toHaveProperty('ring_id');
      expect(getPushRingId).not.toHaveBeenCalled();
    });

    it('takes no push ring id for a join that rings', async () => {
      // e.g. calling back from the call history on a cid that rang before:
      // join() marks the call ringing before `createdBy` is loaded
      const { getPushRingId } = install('ring-push');
      const { sent, answer } = mockRequests(call);
      answer('join', callResponse(call, 'ring-new'));

      await call.doJoinRequest({ ring: true });

      expect(sent('join')[0]).not.toHaveProperty('ring_id');
      expect(call.ringId).toBe('ring-new');
      expect(getPushRingId).not.toHaveBeenCalled();
    });

    it('sends nothing when the push carried no ring id', async () => {
      install(undefined);
      const { sent } = mockRequests(call);

      await call.accept();

      expect(sent('accept')).toEqual([undefined]);
      expect(call.ringId).toBeUndefined();
    });

    it('releases the push ring id as soon as it adopts it', async () => {
      const { releasePushRingId } = install('ring-push');
      mockRequests(call);

      await call.accept();

      expect(releasePushRingId).toHaveBeenCalledWith(call.cid, 'ring-push');
      expect(call.ringId).toBe('ring-push');
    });

    it('does not read the push store on leave()', async () => {
      // a ring that was never answered: the store may already hold the id of
      // a newer ring of this cid, which leave() must not release
      const { getPushRingId, releasePushRingId } = install('ring-newer');
      mockRequests(call);

      await call.leave();

      expect(getPushRingId).not.toHaveBeenCalled();
      expect(releasePushRingId).not.toHaveBeenCalled();
      expect(call.ringId).toBeUndefined();
    });

    it('releases the ring id the call used', async () => {
      const { releasePushRingId } = install('ring-push');
      mockRequests(call);
      await call.updateFromRingingEvent(ringEvent(call, 'ring-ws'));

      await call.leave();

      expect(releasePushRingId).toHaveBeenCalledWith(call.cid, 'ring-ws');
    });

    it('takes no push ring id for a reject after leave()', async () => {
      install('ring-push');
      const { sent } = mockRequests(call);
      await call.leave();

      await call.reject('busy');

      expect(sent('reject')).toContainEqual({ reason: 'busy' });
    });

    it('works with an RN SDK that has no push ring ids', async () => {
      install('ring-push', {
        getPushRingId: undefined,
        releasePushRingId: undefined,
      });
      const { sent } = mockRequests(call);

      await call.accept();
      await call.leave();

      expect(sent('accept')).toEqual([undefined]);
      expect(call.state.callingState).toBe(CallingState.LEFT);
    });
  });
});
