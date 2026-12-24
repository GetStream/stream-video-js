/**
 * The ringing push flow with the real client: the push handlers, the WS
 * events and the app all have to end up on the same call object while a ring
 * lasts, and every ring gets a call object of its own.
 */
import { Call, CallingState, StreamVideoClient } from '@stream-io/video-client';
import { processCallFromPushInBackground } from '../../src/utils/push/internal/utils';
import { mockClientWithUser } from '../mocks/client';

const TYPE = 'default';
const ID = 'ring-1';
const CID = `${TYPE}:${ID}`;
const ME = 'test-user-id';
const CALLER = 'caller-id';

const callResponse = {
  type: TYPE,
  id: ID,
  cid: CID,
  created_by: { id: CALLER },
  current_session_id: 'session-1',
  backstage: false,
  recording: false,
  transcribing: false,
  captioning: false,
  blocked_user_ids: [],
  custom: {},
  egress: { broadcasting: false, rtmps: [] },
  ingress: { rtmp: { address: '' } },
  session: {
    id: 'session-1',
    accepted_by: {},
    rejected_by: {},
    missed_by: {},
    participants: [],
    participants_count_by_role: {},
  },
  settings: {
    audio: {
      mic_default_on: false,
      speaker_default_on: true,
      default_device: 'speaker',
      access_request_enabled: true,
      opus_dtx_enabled: true,
      redundant_coding_enabled: true,
    },
    video: {
      camera_default_on: false,
      camera_facing: 'front',
      enabled: true,
      access_request_enabled: true,
      target_resolution: { width: 1280, height: 720, bitrate: 1500000 },
    },
    ring: {
      auto_cancel_timeout_ms: 30000,
      incoming_call_timeout_ms: 30000,
      missed_call_timeout_ms: 30000,
    },
  },
};

const getCallResponse = {
  duration: '1ms',
  call: callResponse,
  members: [
    { user_id: CALLER, user: { id: CALLER } },
    { user_id: ME, user: { id: ME } },
  ],
  own_capabilities: [],
};

describe('ringing push flow with the real client', () => {
  let client: StreamVideoClient;
  let request: jest.SpyInstance;
  let calls: Call[];
  const pushConfig = () =>
    ({ createStreamVideoClient: async () => client }) as never;

  /** What the "push received" handlers do first. */
  const ringFromPush = async () => {
    const call = await client.onRingingCall(CID);
    calls.push(call);
    return call;
  };

  beforeEach(() => {
    calls = [];
    client = mockClientWithUser({ id: ME });
    client.state.setConnectedUser({ id: ME } as never);
    jest.spyOn(client.streamClient, '_hasConnectionID').mockReturnValue(true);
    request = jest
      .spyOn(client.streamClient, 'doAxiosRequest')
      .mockImplementation((async (_method: string, url: string) =>
        String(url).endsWith('/reject') || String(url).endsWith('/accept')
          ? { data: { duration: '1ms' } }
          : { data: getCallResponse }) as never);
  });

  afterEach(() => {
    for (const call of [...calls, ...client.state.calls]) {
      (call as any).cancelAutoDrop();
      (call as any).cancelRingStatePolling();
    }
    jest.restoreAllMocks();
  });

  it('the push, the accept from the native UI and the app use one call', async () => {
    const fromPush = await ringFromPush();
    expect(fromPush.ringing).toBe(true);
    expect(fromPush.state.callingState).toBe(CallingState.RINGING);
    expect(client.state.calls).toEqual([fromPush]);
    // the app opening the call screen gets the ringing call
    expect(client.call(TYPE, ID)).toBe(fromPush);

    const join = jest.spyOn(fromPush, 'join').mockResolvedValue(undefined);
    const fulfilled = jest.fn();
    await processCallFromPushInBackground(
      pushConfig(),
      CID,
      'accept',
      fulfilled,
    );

    expect(join).toHaveBeenCalledTimes(1);
    expect(fulfilled).toHaveBeenCalledWith(false);
    // no second call object was made for the accept
    expect(client.state.calls).toEqual([fromPush]);
  });

  it('declining from the native UI rejects the ring and leaves that call', async () => {
    const fromPush = await ringFromPush();
    const fulfilled = jest.fn();

    await processCallFromPushInBackground(
      pushConfig(),
      CID,
      'decline',
      fulfilled,
    );

    const rejects = request.mock.calls.filter(([, url]) =>
      String(url).endsWith(`/${ID}/reject`),
    );
    expect(rejects).toHaveLength(1);
    expect(rejects[0][2]).toMatchObject({ reason: 'decline' });
    expect(fulfilled).toHaveBeenCalledWith(false);
    expect(fromPush.state.callingState).toBe(CallingState.LEFT);
    expect(client.state.calls).toHaveLength(0);
  });

  it('a ring after a declined one gets a call of its own', async () => {
    const first = await ringFromPush();
    await processCallFromPushInBackground(
      pushConfig(),
      CID,
      'decline',
      jest.fn(),
    );

    const second = await ringFromPush();

    expect(second).not.toBe(first);
    expect(second.ringing).toBe(true);
    expect(second.state.callingState).toBe(CallingState.RINGING);
    expect(first.state.callingState).toBe(CallingState.LEFT);
    expect(client.state.calls).toEqual([second]);
    expect(client.call(TYPE, ID)).toBe(second);
  });

  it('accepting when the app started after the push: one call, joined once', async () => {
    // cold start: the answer action is delivered before any other handler ran
    const fulfilled = jest.fn();
    const joins: Call[] = [];
    // `join` is not what is under test: record which call object it runs on
    const onRingingCall = client.onRingingCall;
    jest.spyOn(client, 'onRingingCall').mockImplementation(async (cid) => {
      const call = await onRingingCall(cid);
      if (!jest.isMockFunction(call.join)) {
        jest.spyOn(call, 'join').mockImplementation(async () => {
          joins.push(call);
        });
      }
      return call;
    });

    await processCallFromPushInBackground(
      pushConfig(),
      CID,
      'accept',
      fulfilled,
    );
    const fromPush = await ringFromPush();

    expect(joins).toEqual([fromPush]);
    expect(client.state.calls).toEqual([fromPush]);
    expect(fulfilled).toHaveBeenCalledWith(false);
  });

  it('a ring for a call the app holds in a lobby does not touch the lobby call', async () => {
    const lobby = client.call(TYPE, ID);
    await lobby.get();
    expect(lobby.state.callingState).toBe(CallingState.IDLE);
    const lobbyLeave = jest.spyOn(lobby, 'leave');
    const lobbyJoin = jest.spyOn(lobby, 'join');

    const fromPush = await ringFromPush();
    expect(fromPush).not.toBe(lobby);
    expect(fromPush.state.callingState).toBe(CallingState.RINGING);

    const join = jest.spyOn(fromPush, 'join').mockResolvedValue(undefined);
    await processCallFromPushInBackground(
      pushConfig(),
      CID,
      'accept',
      jest.fn(),
    );

    expect(join).toHaveBeenCalledTimes(1);
    expect(lobbyJoin).not.toHaveBeenCalled();
    expect(lobbyLeave).not.toHaveBeenCalled();
    expect(lobby.ringing).toBe(false);
    expect(lobby.state.callingState).toBe(CallingState.IDLE);
  });

  it('declining a ring for a call the user is already in leaves that call, as before', async () => {
    // an ongoing call that does not ring
    const ongoing = client.call(TYPE, ID);
    await ongoing.get();
    ongoing.state.setCallingState(CallingState.JOINED);
    const leave = jest.spyOn(ongoing, 'leave').mockResolvedValue(undefined);

    await processCallFromPushInBackground(
      pushConfig(),
      CID,
      'decline',
      jest.fn(),
    );

    // the listed, live call is the one that is left, without a reject
    expect(leave).toHaveBeenCalledWith({ reject: false, reason: 'decline' });
    ongoing.state.setCallingState(CallingState.IDLE);
  });
});
