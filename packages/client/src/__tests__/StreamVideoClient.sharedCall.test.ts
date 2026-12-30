import '../rtc/__tests__/mocks/webrtc.mocks';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StreamVideoClient } from '../StreamVideoClient';
import { Call } from '../Call';
import { CallCreatedPayload, CallRingPayload } from './data';
import { settled, withoutConcurrency } from '../helpers/concurrency';
import { getCallInitConcurrencyTag } from '../helpers/clientUtils';
import { CallingState } from '../store';
import { dateToNs } from '../helpers/time';
import type { StreamVideoEvent } from '../coordinator/connection/types';
import type {
  CallResponse,
  ConnectedEvent,
  GetCallResponse,
  QueryCallsResponse,
} from '../gen/coordinator';

const apiKey = 'mock-api-key';
// the receiver of the CallRingPayload fixture
const userId = 'marcelo';

const callResponse = (id: string): CallResponse => ({
  ...CallRingPayload.call,
  id,
  cid: `default:${id}`,
});

const getCallResponse = (call: CallResponse): GetCallResponse => ({
  duration: '1ms',
  call,
  members: CallRingPayload.members,
  own_capabilities: [],
});

const queryCallsResponse = (...calls: CallResponse[]): QueryCallsResponse => ({
  duration: '1ms',
  calls: calls.map((call) => ({
    call,
    members: CallRingPayload.members,
    own_capabilities: [],
  })),
});

const countListeners = (client: StreamVideoClient) =>
  Object.values(client.streamClient.listeners).reduce(
    (count, listeners) => count + (listeners?.length ?? 0),
    0,
  );

const createClient = async (options = {}) => {
  const client = new StreamVideoClient(apiKey, {
    // tests run in node, so we have to fake being in browser env
    browser: true,
    ...options,
  });
  client.streamClient.connectUser = vi.fn().mockResolvedValue({
    me: { id: userId },
  } as ConnectedEvent);
  await client.connectUser({ id: userId }, 'mock-token');
  // a WS connection exists: loading a call puts it in the list of calls
  vi.spyOn(client.streamClient, '_hasConnectionID').mockReturnValue(true);
  return client;
};

describe('StreamVideoClient - one Call object per call in use', () => {
  let client: StreamVideoClient;
  let ringingCalls: Call[];

  const respondWith = (data: unknown) =>
    vi
      .spyOn(client.streamClient, 'doAxiosRequest')
      .mockResolvedValue({ data } as never);

  const dispatch = async (event: { call_cid: string }) => {
    client.streamClient.dispatchEvent(event as StreamVideoEvent);
    await settled(getCallInitConcurrencyTag(event.call_cid));
  };

  // the queries that (re-)watch calls
  const queryCallsRequests = (request: ReturnType<typeof respondWith>) =>
    request.mock.calls.filter(
      ([method, url]) => method === 'post' && String(url).endsWith('/calls'),
    );

  const callUpdated = (call: Call) =>
    ({
      type: 'call.updated',
      call_cid: call.cid,
      created_at: dateToNs(new Date('2025-08-14T14:50:00Z')),
      call: { ...callResponse(call.id), recording: true },
      capabilities_by_role: {},
    }) as StreamVideoEvent;

  beforeEach(async () => {
    ringingCalls = [];
    client = await createClient();
  });

  afterEach(() => {
    for (const call of [...client.state.calls, ...ringingCalls]) {
      call['cancelAutoDrop']();
      call['cancelRingStatePolling']();
    }
    vi.restoreAllMocks();
  });

  describe('client.call()', () => {
    it('returns the same object for the same call', () => {
      const call = client.call('default', 'shared');
      expect(client.call('default', 'shared')).toBe(call);
    });

    it('returns a separate object with reuseInstance: false', async () => {
      const shared = client.call('default', 'shared');
      const separate = client.call('default', 'shared', {
        reuseInstance: false,
      });
      expect(separate).not.toBe(shared);
      // the shared one stays the call of the client
      expect(client.call('default', 'shared')).toBe(shared);
      expect(client.call('default', 'shared', { reuseInstance: true })).toBe(
        shared,
      );

      respondWith(getCallResponse(callResponse('shared')));
      await separate.get();
      await shared.get();
      // both are loaded, only the shared one is listed
      expect(separate.state.createdBy).toBeDefined();
      expect(client.state.calls).toEqual([shared]);
      expect(client.call('default', 'shared')).toBe(shared);
    });

    it('a separate object never becomes the shared one', async () => {
      respondWith(getCallResponse(callResponse('shared')));
      const separate = client.call('default', 'shared', {
        reuseInstance: false,
      });
      await separate.get();

      expect(client.state.getAllCalls()).toHaveLength(0);
      expect(client.state.calls).toHaveLength(0);
      expect(client.call('default', 'shared')).not.toBe(separate);
    });

    it('returns different objects for different calls', () => {
      const call = client.call('default', 'one');
      expect(client.call('default', 'two')).not.toBe(call);
      expect(client.call('livestream', 'one')).not.toBe(call);
    });

    it('does not share calls between clients', async () => {
      const other = await createClient();
      expect(other.call('default', 'shared')).not.toBe(
        client.call('default', 'shared'),
      );
    });

    it('does not add the call to the list of calls', () => {
      const emissions: number[] = [];
      const subscription = client.state.calls$.subscribe((calls) =>
        emissions.push(calls.length),
      );
      client.call('default', 'shared');
      client.call('default', 'shared');
      subscription.unsubscribe();

      expect(client.state.calls).toHaveLength(0);
      // only the initial value
      expect(emissions).toEqual([0]);
    });

    it('publishes in creation order and refreshes without reordering', () => {
      const a = client.call('default', 'a');
      const b = client.call('default', 'b');
      const emissions: string[][] = [];
      const sub = client.state.calls$.subscribe((calls) =>
        emissions.push(calls.map((call) => call.id)),
      );
      client.state.registerCall(b);
      expect(client.state.findCall(a.type, a.id)).toBeUndefined();
      client.state.registerCall(a);
      const snapshot = client.state.calls;
      client.state.registerCall(b);
      expect(client.state.calls).toBe(snapshot);
      client.state.updateCall(b);
      expect(client.state.calls).not.toBe(snapshot);
      sub.unsubscribe();
      expect(emissions).toEqual([[], ['b'], ['a', 'b'], ['a', 'b']]);
    });

    it('keeps the snapshot stable for unregistered changes and stale instances', () => {
      const current = client.call('default', 'shared');
      client.state.registerCall(current);
      const snapshot = client.state.calls;
      const other = client.call('default', 'other');
      client.state.updateCall(other);
      client.state.removeCall(other);
      client.state.registerCall(other);
      expect(client.state.calls).toBe(snapshot);
      expect(client.state.getCall(other.cid)).toBeUndefined();
    });

    it('does not deliver a stale snapshot after a nested registration', () => {
      const a = client.call('default', 'a');
      const b = client.call('default', 'b');
      const first = client.state.calls$.subscribe((calls) => {
        if (calls.length === 1) client.state.registerCall(b);
      });
      const snapshots: Call[][] = [];
      const second = client.state.calls$.subscribe((calls) =>
        snapshots.push(calls),
      );
      client.state.registerCall(a);
      first.unsubscribe();
      second.unsubscribe();
      expect(snapshots).toEqual([[], [a, b]]);
      expect(snapshots[1]).toBe(client.state.calls);
    });

    it('returns the same object once it is loaded, and lists it once', async () => {
      respondWith(getCallResponse(callResponse('shared')));
      const call = client.call('default', 'shared');
      await call.get();

      expect(client.call('default', 'shared')).toBe(call);
      await client.call('default', 'shared').get();
      expect(client.state.calls).toEqual([call]);
    });
  });

  describe('leave()', () => {
    it('unregisters the call and keeps it cached', async () => {
      respondWith(getCallResponse(callResponse('shared')));
      const call = client.call('default', 'shared');
      await call.get();
      await call.leave();

      const next = client.call('default', 'shared');
      expect(next).toBe(call);
      expect(call.state.callingState).toBe(CallingState.LEFT);
      expect(client.state.calls).toHaveLength(0);
    });

    it('retains ownership throughout leave and queues a new get', async () => {
      respondWith(getCallResponse(callResponse('shared')));
      const call = client.call('default', 'shared');
      await call.get();
      let release!: () => void;
      const gate = new Promise<void>((resolve) => (release = resolve));
      withoutConcurrency(call['joinLeaveConcurrencyTag'], () => gate);
      const leaving = call.leave();
      const next = client.call('default', 'shared');
      expect(next).toBe(call);
      expect(client.state.calls).toEqual([call]);
      const loading = next.get();
      release();
      await Promise.all([leaving, loading]);
      expect(client.state.calls).toEqual([call]);
      expect(call.state.callingState).toBe(CallingState.IDLE);
    });

    it('still throws on a call that was already left', async () => {
      const call = client.call('default', 'shared');
      await call.leave();
      await expect(call.leave()).rejects.toThrow(
        'Cannot leave call that has already been left.',
      );
    });

    it('lets the holder use the same object again', async () => {
      respondWith(getCallResponse(callResponse('shared')));
      const call = client.call('default', 'shared');
      await call.get();
      await call.leave();

      await call.get();
      expect(call.state.callingState).toBe(CallingState.IDLE);
      // it is the call in use again
      expect(client.call('default', 'shared')).toBe(call);
      expect(client.state.calls).toEqual([call]);
    });

    it('follows the last of several requests made in one go', async () => {
      respondWith(getCallResponse(callResponse('shared')));
      const call = client.call('default', 'shared');

      // ...leave() comes last: the call is not in use
      call.get();
      call.leave();
      call.get();
      await call.leave();
      expect(call.state.callingState).toBe(CallingState.LEFT);
      expect(client.call('default', 'shared')).toBe(call);
      expect(client.state.calls).toHaveLength(0);

      // ...get() comes last: the call is in use
      call.get();
      call.leave();
      await call.get();
      expect(call.state.callingState).toBe(CallingState.IDLE);
      expect(client.call('default', 'shared')).toBe(call);
    });

    it('prevents a disposed call from reclaiming its CID', async () => {
      respondWith(getCallResponse(callResponse('shared')));
      const left = client.call('default', 'shared');
      await left.get();
      await left.leave();
      await left.dispose();

      const current = client.call('default', 'shared');
      await current.get();
      const snapshot = client.state.calls;
      await expect(left.get()).rejects.toThrow('disposed');
      await expect(left.getOrCreate()).rejects.toThrow('disposed');
      await expect(left.join()).rejects.toThrow('disposed');
      await left.dispose();
      client.state.updateCall(left);
      client.state.removeCall(left);
      expect(client.state.calls).toBe(snapshot);

      expect(client.state.calls[0]).toBe(current);
      expect(client.call('default', 'shared')).toBe(current);
    });

    it('puts a stopped camera and microphone back to "never touched"', async () => {
      const call = client.call('default', 'shared');
      call.camera.state.setStatus('disabled');
      call.microphone.state.setStatus('disabled');

      await call.leave();

      expect(call.camera.state.status).toBeUndefined();
      expect(call.camera.state.optimisticStatus).toBeUndefined();
      expect(call.microphone.state.status).toBeUndefined();
      expect(call.microphone.state.optimisticStatus).toBeUndefined();
    });

    it('keeps an independent call watching until disposal', async () => {
      const listenersBefore = countListeners(client);
      respondWith(getCallResponse(callResponse('shared')));
      const call = client.call('default', 'shared', { reuseInstance: false });
      await call.get();
      expect(countListeners(client)).toBeGreaterThan(listenersBefore);

      await call.leave();
      client.streamClient.dispatchEvent(callUpdated(call));
      expect(call.state.recording).toBe(true);
      expect(countListeners(client)).toBe(listenersBefore + 1);

      await call.dispose();
      expect(call.watching).toBe(false);
      expect(countListeners(client)).toBe(listenersBefore);
    });
  });

  describe('dispose()', () => {
    it('leaves once and publishes a single removal even with concurrent disposal', async () => {
      respondWith(getCallResponse(callResponse('shared')));
      const call = client.call('default', 'shared');
      await call.get();
      const leave = vi.spyOn(call, 'leave');
      const sizes: number[] = [];
      const sub = client.state.calls$.subscribe((calls) =>
        sizes.push(calls.length),
      );
      await Promise.all([call.dispose(), call.dispose()]);
      await call.dispose();
      sub.unsubscribe();
      expect(leave).toHaveBeenCalledOnce();
      expect(sizes).toEqual([1, 0]);
      expect(client.state.getAllCalls()).toEqual([]);
      expect(client.call(call.type, call.id)).not.toBe(call);
    });

    it('disposes a watched call after leave without leaving or emitting again', async () => {
      const before = countListeners(client);
      respondWith(getCallResponse(callResponse('shared')));
      const call = client.call('default', 'shared');
      await call.get();
      await call.leave();
      const snapshot = client.state.calls;
      await call.dispose();
      expect(client.state.calls).toBe(snapshot);
      expect(client.state.getAllCalls()).toHaveLength(0);
      expect(countListeners(client)).toBe(before);
      client.streamClient.dispatchEvent(callUpdated(call));
      expect(call.state.recording).toBe(false);
    });

    it('waits for an in-flight leave and does not start another', async () => {
      const call = client.call('default', 'shared');
      const leave = vi.spyOn(call, 'leave');
      const leaving = call.leave();
      await Promise.all([leaving, call.dispose()]);
      expect(leave).toHaveBeenCalledOnce();
      expect(client.state.getAllCalls()).toHaveLength(0);
    });

    it('frees the id even if the leave fails, and permits retry', async () => {
      const call = client.call('default', 'shared');
      vi.spyOn(call, 'leave').mockRejectedValueOnce(new Error('failed'));
      await expect(call.dispose()).rejects.toThrow('failed');
      expect(client.state.getAllCalls()).toHaveLength(0);
      await call.dispose();
      expect(call.state.callingState).toBe(CallingState.LEFT);
    });

    it('frees the id as soon as it is called, before the leave finishes', async () => {
      respondWith(getCallResponse(callResponse('shared')));
      const call = client.call('default', 'shared');
      await call.get();

      // e.g. an effect cleanup, which can't await
      const disposing = call.dispose();
      const next = client.call('default', 'shared');
      expect(next).not.toBe(call);
      await next.get();
      await disposing;

      expect(call.state.callingState).toBe(CallingState.LEFT);
      expect(next.state.callingState).toBe(CallingState.IDLE);
      expect(client.state.calls).toEqual([next]);
    });
  });

  describe('call.created and call.ring events', () => {
    it('call.created finds the call the app created, and lists it', async () => {
      const call = client.call(
        CallCreatedPayload.call.type,
        CallCreatedPayload.call.id,
      );
      await dispatch(CallCreatedPayload);

      expect(client.state.calls).toEqual([call]);
      expect(call.state.createdBy?.id).toBe(
        CallCreatedPayload.call.created_by.id,
      );
      expect(client.call(call.type, call.id)).toBe(call);
    });

    it('call.created creates the call when nobody did, and the app gets that one', async () => {
      await dispatch(CallCreatedPayload);

      const [call] = client.state.calls;
      expect(call).toBeInstanceOf(Call);
      expect(
        client.call(CallCreatedPayload.call.type, CallCreatedPayload.call.id),
      ).toBe(call);
    });

    it('publishes a ringing lobby without moving it ahead of another call', async () => {
      const other = client.call('default', 'other');
      client.state.registerCall(other);
      respondWith(getCallResponse(CallRingPayload.call));
      const lobby = client.call(
        CallRingPayload.call.type,
        CallRingPayload.call.id,
      );
      ringingCalls.push(lobby);
      await lobby.get();
      expect(client.state.calls).toEqual([other, lobby]);

      const ringing: boolean[] = [];
      const sub = client.state.calls$.subscribe(() =>
        ringing.push(lobby.ringing),
      );
      await dispatch(CallRingPayload);
      sub.unsubscribe();

      expect(ringing[0]).toBe(false);
      expect(ringing).toContain(true);
      expect(client.state.calls).toEqual([other, lobby]);
      expect(lobby.ringing).toBe(true);
      expect(lobby.state.callingState).toBe(CallingState.RINGING);
    });

    it('call.ring reuses an unloaded call', async () => {
      respondWith(getCallResponse(CallRingPayload.call));
      // created and not loaded: the client doesn't list it
      const held = client.call(
        CallRingPayload.call.type,
        CallRingPayload.call.id,
      );

      await dispatch(CallRingPayload);

      const [ringing] = client.state.calls;
      ringingCalls.push(ringing);
      expect(ringing).toBe(held);
      expect(ringing.state.callingState).toBe(CallingState.RINGING);
      expect(held.ringing).toBe(true);
      expect(client.call(held.type, held.id)).toBe(ringing);
    });

    it('call.ring finds the call that rings from a push, also when it is not listed', async () => {
      respondWith(getCallResponse(CallRingPayload.call));
      // no WS connection yet: loading the call does not list it
      vi.spyOn(client.streamClient, '_hasConnectionID').mockReturnValue(false);
      const fromPush = await client.onRingingCall(CallRingPayload.call_cid);
      ringingCalls.push(fromPush);
      expect(client.state.calls).toHaveLength(0);

      vi.spyOn(client.streamClient, '_hasConnectionID').mockReturnValue(true);
      await dispatch(CallRingPayload);

      expect(client.state.calls).toEqual([fromPush]);
    });

    it('a new ring reactivates a declined call', async () => {
      respondWith(getCallResponse(CallRingPayload.call));
      await dispatch(CallRingPayload);
      const [first] = client.state.calls;
      ringingCalls.push(first);
      await first.leave({ reject: false });
      expect(client.state.calls).toHaveLength(0);

      await dispatch(CallRingPayload);
      const [second] = client.state.calls;
      ringingCalls.push(second);

      expect(second).toBe(first);
      expect(second.state.callingState).toBe(CallingState.RINGING);
    });
  });

  describe('busy reject', () => {
    it.each([false, true])(
      'rejects a busy ring without leaving the lobby (loaded: %s)',
      async (loaded) => {
        client = await createClient({ rejectCallWhenBusy: true });
        const request = respondWith(getCallResponse(CallRingPayload.call));

        // the user is busy with another ringing call
        const busy = client.call('default', 'busy');
        ringingCalls.push(busy);
        busy['ringingSubject'].next(true);
        busy.state.setCallingState(CallingState.RINGING);
        client.state.registerCall(busy);

        // the app holds the call that rings now, e.g. in an open lobby
        const lobby = client.call(
          CallRingPayload.call.type,
          CallRingPayload.call.id,
        );
        if (loaded) await lobby.get();
        const leave = vi.spyOn(lobby, 'leave');

        await dispatch(CallRingPayload);

        expect(leave).not.toHaveBeenCalled();
        expect(lobby.state.callingState).toBe(CallingState.IDLE);
        expect(client.call(lobby.type, lobby.id)).toBe(lobby);
        const rejects = request.mock.calls.filter(([, url]) =>
          String(url).endsWith(`/${lobby.id}/reject`),
        );
        expect(rejects).toHaveLength(1);
        expect(rejects[0][2]).toMatchObject({ reason: 'busy' });
        // the rejected ring leaves no trace on the call the app holds
        expect(lobby.ringId).toBeUndefined();
      },
    );

    it.each([
      ['removes a call that only `call.created` listed', false],
      ['keeps a call the app has loaded', true],
    ])('%s when its ring is rejected', async (_, loaded) => {
      client = await createClient({ rejectCallWhenBusy: true });
      respondWith(getCallResponse(CallRingPayload.call));

      const busy = client.call('default', 'busy');
      ringingCalls.push(busy);
      busy['ringingSubject'].next(true);
      busy.state.setCallingState(CallingState.RINGING);
      client.state.registerCall(busy);

      const { type, id } = CallRingPayload.call;
      if (loaded) await client.call(type, id).get();
      await dispatch(CallCreatedPayload);
      const call = client.call(type, id);
      expect(client.state.calls).toEqual([busy, call]);

      await dispatch(CallRingPayload);

      expect(client.state.calls).toEqual(loaded ? [busy, call] : [busy]);
      expect(client.call(type, id)).toBe(call);
    });
  });

  describe('onRingingCall() - a ring that arrives as a push notification', () => {
    it('creates a ringing call, and the app gets that one', async () => {
      respondWith(getCallResponse(CallRingPayload.call));
      const call = await client.onRingingCall(CallRingPayload.call_cid);
      ringingCalls.push(call);

      expect(call.ringing).toBe(true);
      expect(call.state.callingState).toBe(CallingState.RINGING);
      expect(client.call(call.type, call.id)).toBe(call);
      expect(await client.onRingingCall(call.cid)).toBe(call);
    });

    it('returns the call that already rings from the WS event', async () => {
      respondWith(getCallResponse(CallRingPayload.call));
      await dispatch(CallRingPayload);
      const [call] = client.state.calls;
      ringingCalls.push(call);

      expect(await client.onRingingCall(call.cid)).toBe(call);
    });

    it.each([true, false])(
      'refreshes the lobby before ringing without publishing an empty list (WS connected: %s)',
      async (connected) => {
        const { type, id } = CallRingPayload.call;
        const lobby = client.call(type, id);
        respondWith(
          getCallResponse({
            ...CallRingPayload.call,
            session: {
              ...CallRingPayload.call.session!,
              ended_at: new Date().toISOString(),
            },
          }),
        );
        await lobby.get();
        expect(lobby.state.session?.ended_at).toBeTruthy();
        vi.spyOn(client.streamClient, '_hasConnectionID').mockReturnValue(
          connected,
        );
        const snapshots: boolean[][] = [];
        const sub = client.state.calls$.subscribe((calls) =>
          snapshots.push(calls.map((c) => c.ringing)),
        );
        respondWith(getCallResponse(CallRingPayload.call));
        const call = await client.onRingingCall(lobby.cid);
        ringingCalls.push(call);
        sub.unsubscribe();
        expect(call).toBe(lobby);
        expect(call.state.callingState).toBe(CallingState.RINGING);
        // with a WS connection, get() publishes the list once before the ring
        expect(snapshots).toEqual(
          connected ? [[false], [false], [true]] : [[false], [true]],
        );
        await call.leave({ reject: false });
        expect(lobby.state.callingState).toBe(CallingState.LEFT);
      },
    );

    it('reuses the instance listed by call.created', async () => {
      respondWith(getCallResponse(CallRingPayload.call));
      await dispatch({
        ...CallCreatedPayload,
        call_cid: CallRingPayload.call_cid,
        call: CallRingPayload.call,
        members: CallRingPayload.members,
      });
      const [created] = client.state.calls;
      expect(created.ringing).toBe(false);

      const call = await client.onRingingCall(created.cid);
      ringingCalls.push(call);

      expect(call).toBe(created);
      expect(call.state.callingState).toBe(CallingState.RINGING);
      expect(client.state.calls).toEqual([call]);

      // the WS event for the same ring finds the ringing call
      await dispatch(CallRingPayload);
      expect(client.state.calls).toEqual([call]);
    });

    it('keeps an unloaded call when push refresh fails', async () => {
      const lobby = client.call(
        CallRingPayload.call.type,
        CallRingPayload.call.id,
      );
      vi.spyOn(client.streamClient, 'doAxiosRequest').mockRejectedValueOnce(
        new Error('offline'),
      );

      await expect(client.onRingingCall(lobby.cid)).rejects.toThrow('offline');

      expect(client.call(lobby.type, lobby.id)).toBe(lobby);
    });

    it('keeps a registered lobby after a failed push', async () => {
      const { type, id } = CallRingPayload.call;
      const lobby = client.call(type, id);
      client.state.registerCall(lobby);
      vi.spyOn(client.streamClient, 'doAxiosRequest').mockRejectedValueOnce(
        new Error('offline'),
      );
      await expect(client.onRingingCall(lobby.cid)).rejects.toThrow('offline');
      expect(client.state.findCall(type, id)).toBe(lobby);
      expect(client.state.calls).toEqual([lobby]);
    });

    it('retries a failed push on the same idle instance', async () => {
      vi.spyOn(client.streamClient, 'doAxiosRequest').mockRejectedValueOnce(
        new Error('offline'),
      );
      await expect(
        client.onRingingCall(CallRingPayload.call_cid),
      ).rejects.toThrow('offline');

      const idle = client.state.getCall(CallRingPayload.call_cid);
      expect(idle?.ringing).toBe(false);
      respondWith(getCallResponse(CallRingPayload.call));
      const call = await client.onRingingCall(CallRingPayload.call_cid);
      ringingCalls.push(call);
      expect(call).toBe(idle);
      expect(call.state.callingState).toBe(CallingState.RINGING);
      expect(call.state.createdBy?.id).toBe(CallRingPayload.call.created_by.id);
    });
  });

  describe('watching a call after it was left', () => {
    it('keeps only the state listener after leave', async () => {
      const listenersBefore = countListeners(client);
      respondWith(getCallResponse(callResponse('shared')));
      const call = client.call('default', 'shared');
      await call.get();
      await call.leave();

      expect(call.state.callingState).toBe(CallingState.LEFT);
      // it remains cached without being listed
      expect(client.state.calls).toHaveLength(0);
      expect(client.call('default', 'shared')).toBe(call);

      client.streamClient.dispatchEvent(callUpdated(call));
      expect(call.state.recording).toBe(true);
      // only the listener that updates its state is left
      expect(countListeners(client)).toBe(listenersBefore + 1);
    });

    it('a watched call that is used again is the call in use again', async () => {
      respondWith(getCallResponse(callResponse('shared')));
      const call = client.call('default', 'shared');
      await call.get();
      await call.leave();
      const listenersWhileLeft = countListeners(client);

      await call.get();
      expect(client.call('default', 'shared')).toBe(call);
      expect(client.state.calls).toEqual([call]);

      // the state is updated once per event, not twice
      const updateFromEvent = vi.spyOn(call.state, 'updateFromEvent');
      client.streamClient.dispatchEvent(callUpdated(call));
      expect(updateFromEvent).toHaveBeenCalledTimes(1);

      await call.leave();
      expect(countListeners(client)).toBe(listenersWhileLeft);
    });

    it('re-watches a left call after a reconnect, and catches it up', async () => {
      respondWith(getCallResponse(callResponse('shared')));
      const call = client.call('default', 'shared');
      await call.get();
      await call.leave();

      const request = respondWith(
        queryCallsResponse({ ...callResponse('shared'), recording: true }),
      );
      client.streamClient.dispatchEvent({
        type: 'connection.changed',
        online: true,
      });

      await vi.waitFor(() => expect(call.state.recording).toBe(true));
      expect(queryCallsRequests(request)[0][2]).toMatchObject({
        watch: true,
        limit: 100,
        filter_conditions: { cid: { $in: [call.cid] } },
      });
      // it stays left
      expect(call.state.callingState).toBe(CallingState.LEFT);
      expect(client.state.calls).toHaveLength(0);
    });

    it('does not re-watch a disposed call', async () => {
      respondWith(getCallResponse(callResponse('shared')));
      const call = client.call('default', 'shared');
      await call.get();
      await call.leave();
      await call.dispose();

      const request = respondWith(queryCallsResponse());
      client.streamClient.dispatchEvent({
        type: 'connection.changed',
        online: true,
      });
      await Promise.resolve();

      expect(queryCallsRequests(request)).toHaveLength(0);
    });

    it('re-watches more calls than a query returns in pages', async () => {
      respondWith(queryCallsResponse());
      const calls = Array.from({ length: 150 }, (_, i) => {
        const call = client.call('default', `watched-${i}`);
        call.watching = true;
        client.state.registerCall(call);
        return call;
      });

      const request = respondWith(queryCallsResponse());
      client.streamClient.dispatchEvent({
        type: 'connection.changed',
        online: true,
      });
      await vi.waitFor(() =>
        expect(queryCallsRequests(request)).toHaveLength(2),
      );

      const pages = queryCallsRequests(request).map(
        ([, , body]) =>
          (body as { filter_conditions: { cid: { $in: string[] } } })
            .filter_conditions.cid.$in,
      );
      expect(pages.map((page) => page.length)).toEqual([100, 50]);
      expect(pages.flat()).toEqual(calls.map((call) => call.cid));
    });
  });

  describe('queryCalls()', () => {
    it('returns the call in use', async () => {
      respondWith(queryCallsResponse(callResponse('shared')));
      const call = client.call('default', 'shared');

      const { calls } = await client.queryCalls();

      expect(calls).toEqual([call]);
      // not watched: not listed
      expect(client.state.calls).toHaveLength(0);
    });

    it('caches unwatched results without subscribing or listing them', async () => {
      respondWith(queryCallsResponse(callResponse('shared')));
      const before = countListeners(client);
      const {
        calls: [row],
      } = await client.queryCalls({ watch: false });
      const second = await client.queryCalls();

      expect(second.calls[0]).toBe(row);
      expect(client.call('default', 'shared')).toBe(row);
      expect(row.watching).toBe(false);
      expect(client.state.calls).toHaveLength(0);
      expect(countListeners(client)).toBe(before);

      const watched = await client.queryCalls({ watch: true });
      expect(watched.calls[0]).toBe(row);
      expect(row.watching).toBe(true);
      expect(client.state.calls).toEqual([row]);
    });

    it('does not apply the device config to a call that is in use', async () => {
      respondWith(queryCallsResponse(callResponse('shared')));
      const call = client.call('default', 'shared');
      const applyDeviceConfig = vi.spyOn(call, 'applyDeviceConfig');

      await client.queryCalls({ watch: true });

      expect(applyDeviceConfig).not.toHaveBeenCalled();
    });

    it('returns the same object when the call is queried again', async () => {
      respondWith(queryCallsResponse(callResponse('shared')));
      const first = await client.queryCalls({ watch: true });
      const second = await client.queryCalls({ watch: true });

      expect(second.calls[0]).toBe(first.calls[0]);
      expect(client.call('default', 'shared')).toBe(first.calls[0]);
      expect(client.state.calls).toEqual(first.calls);
    });

    it('gives its members to a call that is in use and was never loaded', async () => {
      respondWith(queryCallsResponse(callResponse('shared')));
      // created, and not loaded yet: it has no members
      const call = client.call('default', 'shared');
      expect(call.state.members).toHaveLength(0);

      const { calls } = await client.queryCalls({ watch: true });

      expect(calls[0]).toBe(call);
      expect(call.state.members).toEqual(CallRingPayload.members);
      expect(call.state.members.length).toBeGreaterThan(0);
    });

    it('keeps the members of a call that is in use', async () => {
      respondWith(getCallResponse(callResponse('shared')));
      const call = client.call('default', 'shared');
      await call.get();
      const members = call.state.members;
      expect(members.length).toBeGreaterThan(0);

      respondWith({
        duration: '1ms',
        calls: [
          {
            call: { ...callResponse('shared'), recording: true },
            members: [],
            own_capabilities: [],
          },
        ],
      } as QueryCallsResponse);
      await client.queryCalls();

      expect(call.state.members).toBe(members);
      expect(call.state.recording).toBe(true);
    });

    it('a call queried with watch keeps updating after it is left', async () => {
      respondWith(queryCallsResponse(callResponse('shared')));
      const { calls } = await client.queryCalls({ watch: true });
      const [row] = calls;

      // the call screen gets the call the list shows
      const call = client.call('default', 'shared');
      expect(call).toBe(row);
      await call.leave();

      client.streamClient.dispatchEvent(callUpdated(row));
      expect(row.state.recording).toBe(true);
      expect(client.call('default', 'shared')).toBe(row);
    });

    it('get() starts watching an unwatched query result until disposal', async () => {
      respondWith(queryCallsResponse(callResponse('shared')));
      const { calls } = await client.queryCalls();
      const [row] = calls;
      respondWith(getCallResponse(callResponse('shared')));
      expect(row.watching).toBe(false);
      await row.get();
      await row.leave();

      client.streamClient.dispatchEvent(callUpdated(row));
      expect(row.state.recording).toBe(true);
      await row.dispose();
      expect(row.watching).toBe(false);
    });
  });

  describe('disconnectUser()', () => {
    beforeEach(() => {
      // @ts-expect-error faking the minimum the guard needs
      client.streamClient.user = { id: userId };
      vi.spyOn(client.streamClient, 'disconnectUser').mockImplementation(
        async () => {
          delete client.streamClient.user;
        },
      );
    });

    it('leaves the calls in use, also the ones that are not listed', async () => {
      const call = client.call('default', 'shared');
      const leave = vi.spyOn(call, 'leave');

      await client.disconnectUser();

      expect(leave).toHaveBeenCalledOnce();
      expect(call.state.callingState).toBe(CallingState.LEFT);
      expect(client.call('default', 'shared')).not.toBe(call);
    });

    it('gives the next user a new object when the leave failed', async () => {
      const call = client.call('default', 'shared');
      vi.spyOn(call, 'leave').mockRejectedValue(new Error('boom'));
      vi.spyOn(client.logger, 'error').mockImplementation(() => {});

      await client.disconnectUser();

      expect(client.call('default', 'shared')).not.toBe(call);
    });

    it('stops watching the calls that were watched after a leave', async () => {
      const listenersBefore = countListeners(client);
      respondWith(getCallResponse(callResponse('shared')));
      const call = client.call('default', 'shared');
      await call.get();
      await call.leave();

      await client.disconnectUser();

      client.streamClient.dispatchEvent(callUpdated(call));
      expect(call.state.recording).toBe(false);
      // the client removed its own handlers too
      expect(countListeners(client)).toBeLessThan(listenersBefore);
    });
  });
});
