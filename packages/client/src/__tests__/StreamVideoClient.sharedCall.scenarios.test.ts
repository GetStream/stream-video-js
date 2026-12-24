import '../rtc/__tests__/mocks/webrtc.mocks';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StreamVideoClient } from '../StreamVideoClient';
import { Call } from '../Call';
import { CallRingPayload } from './data';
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

/**
 * How apps use calls, end to end through the client: what each screen gets
 * from `client.call()`, and what it sees when another one leaves.
 */

const apiKey = 'mock-api-key';
// the receiver of the CallRingPayload fixture
const userId = 'marcelo';
const createdAt = dateToNs(new Date('2025-08-14T14:50:00Z'));

const callResponse = (
  id: string,
  overrides: Partial<CallResponse> = {},
): CallResponse => ({
  ...CallRingPayload.call,
  id,
  cid: `default:${id}`,
  ...overrides,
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

describe('StreamVideoClient - shared call, usage scenarios', () => {
  let client: StreamVideoClient;
  let ringingCalls: Call[];

  /** Answers every request by what it asks for. */
  const backend = (calls: Record<string, CallResponse> = {}) =>
    vi.spyOn(client.streamClient, 'doAxiosRequest').mockImplementation((async (
      method: string,
      url: string,
    ) => {
      const path = String(url);
      if (method === 'post' && path.endsWith('/calls')) {
        return { data: queryCallsResponse(...Object.values(calls)) };
      }
      if (path.endsWith('/reject') || path.endsWith('/accept')) {
        return { data: { duration: '1ms' } };
      }
      const id = path.split('/').pop()!;
      return { data: getCallResponse(calls[id] ?? callResponse(id)) };
    }) as never);

  const dispatch = async (event: { call_cid: string }) => {
    client.streamClient.dispatchEvent(event as StreamVideoEvent);
    await settled(getCallInitConcurrencyTag(event.call_cid));
  };

  const emit = (type: string, call: Call, data: Partial<CallResponse> = {}) =>
    client.streamClient.dispatchEvent({
      type,
      call_cid: call.cid,
      created_at: createdAt,
      call: callResponse(call.id, data),
      capabilities_by_role: {},
    } as StreamVideoEvent);

  const reconnect = () =>
    client.streamClient.dispatchEvent({
      type: 'connection.changed',
      online: true,
    });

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

  describe('a screen that loads the call in an effect and leaves it in the cleanup', () => {
    it('React StrictMode: the second run of the effect gets its own call', async () => {
      backend();
      // effect
      const first = client.call('default', 'room');
      const firstLoad = first.get();
      // cleanup
      const firstLeave = first.leave();
      // effect, again
      const second = client.call('default', 'room');
      await second.get();
      await Promise.all([firstLoad, firstLeave]);

      expect(second).not.toBe(first);
      expect(first.state.callingState).toBe(CallingState.LEFT);
      expect(second.state.callingState).toBe(CallingState.IDLE);
      expect(second.state.createdBy?.id).toBe(
        CallRingPayload.call.created_by.id,
      );
      expect(client.state.calls).toEqual([second]);
      expect(client.call('default', 'room')).toBe(second);
    });

    it('opening the same call again right away gets a call that is not being left', async () => {
      backend();
      const first = client.call('default', 'room');
      await first.get();

      // the leave of the screen that closes takes a while
      let finishLeave!: () => void;
      const gate = new Promise<void>((resolve) => (finishLeave = resolve));
      withoutConcurrency(first['joinLeaveConcurrencyTag'], () => gate);
      const leaving = first.leave();

      const second = client.call('default', 'room');
      const states: CallingState[] = [];
      second.state.callingState$.subscribe((state) => states.push(state));
      await second.get();
      finishLeave();
      await leaving;

      // the new screen never sees the call as left
      expect(states).toEqual([CallingState.IDLE]);
      expect(client.state.calls).toEqual([second]);
    });

    it('switching from one call to another and back', async () => {
      backend();
      const a1 = client.call('default', 'a');
      await a1.get();
      await a1.leave();
      const b = client.call('default', 'b');
      await b.get();
      await b.leave();
      const a2 = client.call('default', 'a');
      await a2.get();

      expect(a2).not.toBe(a1);
      expect(client.state.calls).toEqual([a2]);
    });
  });

  describe('a lobby and a call screen for the same call', () => {
    it('share the call, with what the lobby set up', async () => {
      backend();
      const lobby = client.call('default', 'room');
      await lobby.get();
      lobby.camera.state.setStatus('enabled');

      const screen = client.call('default', 'room');

      expect(screen).toBe(lobby);
      expect(screen.camera.state.status).toBe('enabled');
      expect(client.state.calls).toEqual([lobby]);
    });

    it('the call screen can use the call after the lobby left it', async () => {
      backend();
      const lobby = client.call('default', 'room');
      await lobby.get();
      lobby.camera.state.setStatus('disabled');
      // the call screen got the call before the lobby closed
      const screen = client.call('default', 'room');

      await lobby.leave();
      await screen.get();

      expect(screen.state.callingState).toBe(CallingState.IDLE);
      // the camera is "never touched" again: the next join applies the defaults
      expect(screen.camera.state.status).toBeUndefined();
      expect(client.call('default', 'room')).toBe(screen);
      expect(client.state.calls).toEqual([screen]);
    });

    it('leaving from one of them leaves the call for both', async () => {
      backend();
      const lobby = client.call('default', 'room');
      const screen = client.call('default', 'room');
      await screen.get();

      await screen.leave();

      expect(lobby.state.callingState).toBe(CallingState.LEFT);
      await expect(lobby.leave()).rejects.toThrow(
        'Cannot leave call that has already been left.',
      );
    });
  });

  describe('a list of calls and a call screen', () => {
    it('the row keeps following the call after the user opened and left it', async () => {
      backend({ a: callResponse('a'), b: callResponse('b') });
      const { calls: rows } = await client.queryCalls({ watch: true });
      const [rowA, rowB] = rows;

      // the user opens call "a" from the list, and leaves it
      const screen = client.call('default', 'a');
      expect(screen).toBe(rowA);
      await screen.leave();

      emit('call.updated', rowA, { recording: true });
      emit('call.updated', rowB, { recording: true });

      expect(rowA.state.recording).toBe(true);
      expect(rowB.state.recording).toBe(true);
      // the row that was left is not listed, the other one still is
      expect(client.state.calls).toEqual([rowB]);
    });

    it('opening the call again gets a new call, the row keeps its own', async () => {
      backend({ a: callResponse('a') });
      const { calls: rows } = await client.queryCalls({ watch: true });
      const [row] = rows;
      await client.call('default', 'a').leave();

      const screen = client.call('default', 'a');
      await screen.get();

      expect(screen).not.toBe(row);
      expect(screen.state.callingState).toBe(CallingState.IDLE);
      expect(row.state.callingState).toBe(CallingState.LEFT);

      // both follow the backend
      emit('call.updated', row, { recording: true });
      expect(row.state.recording).toBe(true);
      expect(screen.state.recording).toBe(true);
    });

    it('a reconnect watches the listed calls and the ones watched after a leave again', async () => {
      const request = backend({ a: callResponse('a'), b: callResponse('b') });
      const { calls: rows } = await client.queryCalls({ watch: true });
      await rows[0].leave();
      request.mockClear();

      reconnect();

      await vi.waitFor(() => expect(request).toHaveBeenCalledTimes(1));
      const [, , body] = request.mock.calls[0];
      expect(
        (
          body as { filter_conditions: { cid: { $in: string[] } } }
        ).filter_conditions.cid.$in.sort(),
      ).toEqual(['default:a', 'default:b']);
    });

    it('querying the list again returns the rows that are still in use', async () => {
      backend({ a: callResponse('a'), b: callResponse('b') });
      const first = await client.queryCalls({ watch: true });
      const second = await client.queryCalls({ watch: true });

      expect(second.calls).toEqual(first.calls);
      expect(client.state.calls).toEqual(first.calls);
    });

    it('a list that is not watched does not get in the way of the call screen', async () => {
      backend({ a: callResponse('a') });
      const { calls: rows } = await client.queryCalls();
      const listenersWithRows = countListeners(client);

      const screen = client.call('default', 'a');
      await screen.get();
      await screen.leave();

      expect(screen).not.toBe(rows[0]);
      expect(rows[0].state.callingState).toBe(CallingState.IDLE);
      expect(countListeners(client)).toBe(listenersWithRows);
    });
  });

  describe('a livestream viewer', () => {
    it('learns that the host is live again after it was taken out of the call', async () => {
      backend({ live: callResponse('live', { backstage: false }) });
      const call = client.call('default', 'live', { watchAfterLeave: true });
      await call.get();
      expect(call.state.backstage).toBe(false);

      // the host goes backstage, and the viewer is taken out of the call
      emit('call.updated', call, { backstage: true });
      await call.leave({ message: 'live ended' });
      expect(call.state.callingState).toBe(CallingState.LEFT);
      expect(call.state.backstage).toBe(true);

      // the host goes live again: the screen that still shows the call knows
      emit('call.live_started', call, { backstage: false });
      expect(call.state.backstage).toBe(false);

      // ...and joins again on the call it holds
      await call.get();
      expect(call.state.callingState).toBe(CallingState.IDLE);
      expect(client.call('default', 'live')).toBe(call);
      expect(client.state.calls).toEqual([call]);
    });

    it('without asking for it, a call that was left does not learn it', async () => {
      backend({ live: callResponse('live', { backstage: true }) });
      const call = client.call('default', 'live');
      await call.get();
      await call.leave({ message: 'live ended' });

      emit('call.live_started', call, { backstage: false });

      expect(call.state.backstage).toBe(true);
    });

    it('closing the screen ends it: stopWatching(), then leave() unless already left', async () => {
      const listenersBefore = countListeners(client);
      backend();
      const call = client.call('default', 'live', { watchAfterLeave: true });
      await call.get();
      await call.leave({ message: 'live ended' });

      // the cleanup of the screen
      call.stopWatching();
      if (call.state.callingState !== CallingState.LEFT) await call.leave();

      emit('call.live_started', call, { recording: true });
      expect(call.state.recording).toBe(false);
      expect(countListeners(client)).toBe(listenersBefore);
    });

    it('closing the screen while still in the call ends it too', async () => {
      const listenersBefore = countListeners(client);
      backend();
      const call = client.call('default', 'live', { watchAfterLeave: true });
      await call.get();

      // the cleanup of the screen
      call.stopWatching();
      if (call.state.callingState !== CallingState.LEFT) await call.leave();

      emit('call.updated', call, { recording: true });
      expect(call.state.recording).toBe(false);
      expect(countListeners(client)).toBe(listenersBefore);
      expect(client.call('default', 'live')).not.toBe(call);
    });
  });

  describe('ringing', () => {
    const ringCid = CallRingPayload.call_cid;
    const { type: ringType, id: ringId } = CallRingPayload.call;

    it('push, then the WS event, then the app opening the call: one call', async () => {
      backend({ [ringId]: CallRingPayload.call });
      const fromPush = await client.onRingingCall(ringCid);
      ringingCalls.push(fromPush);
      await dispatch(CallRingPayload);
      const fromApp = client.call(ringType, ringId);

      expect(fromApp).toBe(fromPush);
      expect(client.state.calls).toEqual([fromPush]);
      expect(fromPush.state.callingState).toBe(CallingState.RINGING);
      expect(await client.onRingingCall(ringCid)).toBe(fromPush);
    });

    it('declining sends the reject, and the next ring gets a call of its own', async () => {
      const request = backend({ [ringId]: CallRingPayload.call });
      const first = await client.onRingingCall(ringCid);
      ringingCalls.push(first);

      await first.leave({ reject: true, reason: 'decline' });

      const rejects = request.mock.calls.filter(([, url]) =>
        String(url).endsWith('/reject'),
      );
      expect(rejects).toHaveLength(1);
      expect(rejects[0][2]).toMatchObject({ reason: 'decline' });
      expect(client.state.calls).toHaveLength(0);

      const second = await client.onRingingCall(ringCid);
      ringingCalls.push(second);
      expect(second).not.toBe(first);
      expect(second.state.callingState).toBe(CallingState.RINGING);
      expect(first.state.callingState).toBe(CallingState.LEFT);
    });

    it('a ring that arrives while the previous one is still being left gets a call of its own', async () => {
      backend({ [ringId]: CallRingPayload.call });
      await dispatch(CallRingPayload);
      const [first] = client.state.calls;
      ringingCalls.push(first);

      let finishLeave!: () => void;
      const gate = new Promise<void>((resolve) => (finishLeave = resolve));
      withoutConcurrency(first['joinLeaveConcurrencyTag'], () => gate);
      const leaving = first.leave({ reject: false });

      const second = await client.onRingingCall(ringCid);
      ringingCalls.push(second);
      finishLeave();
      await leaving;

      expect(second).not.toBe(first);
      expect(second.state.callingState).toBe(CallingState.RINGING);
      expect(second.ringing).toBe(true);
      expect(client.state.calls).toEqual([second]);
    });

    it('a ringing call that ends is left, and the next ring gets a call of its own', async () => {
      backend({ [ringId]: CallRingPayload.call });
      await dispatch(CallRingPayload);
      const [first] = client.state.calls;
      ringingCalls.push(first);

      client.streamClient.dispatchEvent({
        type: 'call.ended',
        call_cid: ringCid,
        created_at: createdAt,
        call: CallRingPayload.call,
        user: CallRingPayload.call.created_by,
      } as StreamVideoEvent);
      await vi.waitFor(() =>
        expect(first.state.callingState).toBe(CallingState.LEFT),
      );

      await dispatch(CallRingPayload);
      const [second] = client.state.calls;
      ringingCalls.push(second);
      expect(second).not.toBe(first);
      expect(second.state.callingState).toBe(CallingState.RINGING);
    });

    it('the caller: the call the app rings with is the one its own events use', async () => {
      backend({ [ringId]: CallRingPayload.call });
      const outgoing = client.call(ringType, ringId);

      // the `call.created` event of the call the app is creating
      await dispatch({
        type: 'call.created',
        call_cid: ringCid,
        created_at: createdAt,
        call: CallRingPayload.call,
        members: CallRingPayload.members,
      });

      expect(client.state.calls).toEqual([outgoing]);
      expect(outgoing.state.callingState).toBe(CallingState.IDLE);
    });
  });

  describe('users and clients', () => {
    it('the next user of the client gets calls of their own', async () => {
      backend();
      // @ts-expect-error faking the minimum the guard needs
      client.streamClient.user = { id: userId };
      vi.spyOn(client.streamClient, 'disconnectUser').mockImplementation(
        async () => {
          delete client.streamClient.user;
        },
      );
      const held = client.call('default', 'held');
      const loaded = client.call('default', 'loaded');
      await loaded.get();
      const watched = client.call('default', 'watched', {
        watchAfterLeave: true,
      });
      await watched.get();
      await watched.leave();

      await client.disconnectUser();
      await client.connectUser({ id: 'another-user' }, 'mock-token');

      for (const call of [held, loaded, watched]) {
        expect(call.state.callingState).toBe(CallingState.LEFT);
        expect(client.call(call.type, call.id)).not.toBe(call);
      }
      // nothing of the previous user follows the backend anymore
      emit('call.updated', watched, { recording: true });
      emit('call.updated', loaded, { recording: true });
      expect(watched.state.recording).toBe(false);
      expect(loaded.state.recording).toBe(false);
      expect(client.state.calls).toHaveLength(0);
    });

    it('two clients each have their own call, and leave it on their own', async () => {
      backend();
      const other = await createClient();
      vi.spyOn(other.streamClient, 'doAxiosRequest').mockResolvedValue({
        data: getCallResponse(callResponse('room')),
      } as never);
      const mine = client.call('default', 'room');
      const theirs = other.call('default', 'room');
      await Promise.all([mine.get(), theirs.get()]);

      await mine.leave();

      expect(theirs.state.callingState).toBe(CallingState.IDLE);
      expect(other.call('default', 'room')).toBe(theirs);
      expect(other.state.calls).toEqual([theirs]);
    });

    it('without a WS connection the call is shared, without being listed', async () => {
      backend();
      vi.spyOn(client.streamClient, '_hasConnectionID').mockReturnValue(false);
      const call = client.call('default', 'room');
      await call.get();

      expect(client.state.calls).toHaveLength(0);
      expect(client.call('default', 'room')).toBe(call);

      await call.leave();
      expect(client.state.getCall(call.cid)).toBeUndefined();

      // the call the app holds, used again
      await call.get();
      expect(client.call('default', 'room')).toBe(call);
    });
  });

  describe('many calls', () => {
    it('leaves nothing behind once they are all left', async () => {
      backend();
      const listenersBefore = countListeners(client);
      const calls = Array.from({ length: 200 }, (_, i) =>
        client.call('default', `call-${i}`),
      );
      await Promise.all(calls.map((call) => call.get()));
      expect(client.state.getAllCalls()).toHaveLength(200);

      await Promise.all(calls.map((call) => call.leave()));

      expect(client.state.getAllCalls()).toHaveLength(0);
      expect(client.state.calls).toHaveLength(0);
      expect(countListeners(client)).toBe(listenersBefore);
    });

    it('asking for the same call many times makes one call', () => {
      const calls = new Set(
        Array.from({ length: 1000 }, () => client.call('default', 'room')),
      );
      expect(calls.size).toBe(1);
      expect(client.state.getAllCalls()).toHaveLength(1);
    });
  });
});
