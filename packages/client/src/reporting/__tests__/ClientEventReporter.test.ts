import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fromPartial } from '@total-typescript/shoehorn';
import { of } from 'rxjs';
import { ClientEventReporter, CallReportContext } from '../ClientEventReporter';
import type { StreamClient } from '../../coordinator/connection/client';
import { ErrorFromResponse } from '../../coordinator/connection/types';
import { SfuTimeoutError } from '../../errors';
import type { AxiosResponse } from 'axios';
import { PeerType, TrackType } from '../../gen/video/sfu/models/models';
import type { PeerConnectionStateChangeEvent } from '../../rtc';
import { isReactNative } from '../../helpers/platforms';

const nativePermissionState = vi.hoisted(() => ({
  microphone: undefined as PermissionState | undefined,
  camera: undefined as PermissionState | undefined,
}));

vi.mock('../../helpers/platforms', () => ({
  isReactNative: vi.fn(() => false),
}));

vi.mock('../../devices', () => ({
  getAudioBrowserPermission: () => ({
    asStateObservable: () => of('granted'),
    refreshNativeState: async () => nativePermissionState.microphone,
  }),
  getVideoBrowserPermission: () => ({
    asStateObservable: () => of('granted'),
    refreshNativeState: async () => nativePermissionState.camera,
  }),
}));

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

const peerConnectionEvent = (
  peerType: PeerType,
  state: RTCPeerConnectionState,
  iceConnectionState: RTCIceConnectionState,
): PeerConnectionStateChangeEvent => ({
  peerType,
  stateType: 'peerConnection',
  state,
  iceConnectionState,
});

const iceEvent = (
  peerType: PeerType,
  state: RTCIceConnectionState,
): PeerConnectionStateChangeEvent => ({
  peerType,
  stateType: 'ice',
  state,
  iceConnectionState: state,
});

describe('ClientEventReporter', () => {
  const cid = 'default:call-1';
  const callContext: CallReportContext = {
    callType: 'default',
    callId: 'call-1',
    getCallSessionId: () => 'session-1',
    getSfuId: () => 'sfu-1',
  };
  let doAxiosRequest: ReturnType<typeof vi.fn>;
  let reporter: ClientEventReporter;
  let connectId: string;

  const postedEvents = (): Array<Record<string, any>> =>
    doAxiosRequest.mock.calls.map((call) => call[2].events[0]);

  const reportPeerConnectionState = (
    peerType: PeerType,
    state: RTCPeerConnectionState,
    iceConnectionState: RTCIceConnectionState,
  ) => {
    reporter.onPeerConnectionStateChange(
      cid,
      peerConnectionEvent(peerType, state, iceConnectionState),
    );
  };

  const reportIceState = (peerType: PeerType, state: RTCIceConnectionState) => {
    reporter.onPeerConnectionStateChange(cid, iceEvent(peerType, state));
  };

  beforeEach(() => {
    doAxiosRequest = vi.fn().mockResolvedValue({});
    const streamClient = fromPartial<StreamClient>({
      userID: 'user-1',
      doAxiosRequest,
      getUserAgent: () => 'test-agent',
      getSdkVersion: () => '1.0.0',
    });
    reporter = new ClientEventReporter({ streamClient });
    connectId = reporter.startCoordinatorConnection('user-1');

    reporter.registerCall(cid, callContext);
  });

  it('emits an initiated then a completed event on success', async () => {
    reporter.startCorrelation(cid, 'first-attempt');
    await reporter.track(cid, 'CoordinatorJoin', () => Promise.resolve('ok'));
    await flush();

    const events = postedEvents().filter((e) => e.stage === 'CoordinatorJoin');
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      event_type: 'initiated',
      id: 'call-1',
      user_id: 'user-1',
      coordinator_connect_id: connectId,
      join_reason: 'first-attempt',
    });
    expect(events[1]).toMatchObject({
      event_type: 'completed',
      outcome: 'success',
      retry_count_attempt: 0,
      join_reason: 'first-attempt',
    });

    expect(events[0].stage_id).toBe(events[1].stage_id);
    expect(events[0].join_attempt_id).toBeTruthy();
  });

  it('carries the join_reason given to startCorrelation', async () => {
    reporter.startCorrelation(cid, 'migration');
    await reporter.track(cid, 'CoordinatorJoin', () => Promise.resolve('ok'));
    await flush();

    const events = postedEvents().filter((e) => e.stage === 'CoordinatorJoin');
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ join_reason: 'migration' });
    expect(events[1]).toMatchObject({ join_reason: 'migration' });
  });

  it('carries the joinSource across the whole join lifecycle', async () => {
    await reporter.withJoinLifecycle(
      cid,
      { joinReason: 'first-attempt', joinSource: 'ring-poll-api' },
      () => reporter.track(cid, 'CoordinatorJoin', () => Promise.resolve('ok')),
    );
    await flush();

    const events = postedEvents().filter((e) => e.stage === 'CoordinatorJoin');
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      event_type: 'initiated',
      join_reason: 'first-attempt',
      source: 'ring-poll-api',
    });
    expect(events[1]).toMatchObject({
      event_type: 'completed',
      outcome: 'success',
      source: 'ring-poll-api',
    });
  });

  it('carries the joinSource on a failed join', async () => {
    await expect(
      reporter.withJoinLifecycle(
        cid,
        { joinReason: 'first-attempt', joinSource: 'ring-ws' },
        () =>
          reporter.track(cid, 'CoordinatorJoin', () =>
            Promise.reject(new Error('boom')),
          ),
      ),
    ).rejects.toThrow('boom');
    await flush();

    const events = postedEvents().filter((e) => e.stage === 'CoordinatorJoin');
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ source: 'ring-ws' });
    expect(events[1]).toMatchObject({
      event_type: 'completed',
      outcome: 'failure',
      source: 'ring-ws',
    });
  });

  it('omits the source key entirely when the join has none', async () => {
    await reporter.withJoinLifecycle(cid, { joinReason: 'first-attempt' }, () =>
      reporter.track(cid, 'CoordinatorJoin', () => Promise.resolve('ok')),
    );
    await flush();

    const events = postedEvents().filter((e) => e.stage === 'CoordinatorJoin');
    expect(events).toHaveLength(2);
    expect('source' in events[0]).toBe(false);
    expect('source' in events[1]).toBe(false);
  });

  // the regression that matters: a reconnect must not inherit the ring source
  // of the join that came before it
  it('does not carry a ring source into a later reconnect', async () => {
    await reporter.withJoinLifecycle(
      cid,
      { joinReason: 'first-attempt', joinSource: 'ring-ws' },
      () => reporter.track(cid, 'CoordinatorJoin', () => Promise.resolve('ok')),
    );
    doAxiosRequest.mockClear();

    await reporter.withJoinLifecycle(cid, { joinReason: 'full-rejoin' }, () =>
      reporter.track(cid, 'CoordinatorJoin', () => Promise.resolve('ok')),
    );
    await flush();

    const events = postedEvents().filter((e) => e.stage === 'CoordinatorJoin');
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ join_reason: 'full-rejoin' });
    expect('source' in events[0]).toBe(false);
    expect('source' in events[1]).toBe(false);
  });

  // `Call.join`'s retry loop restores the pre-join state between attempts, so a
  // reconnect can open its own lifecycle while the join's is still on the
  // stack. The inner one must not inherit the outer one's source.
  it('does not leak the joinSource into a nested sourceless lifecycle', async () => {
    await reporter.withJoinLifecycle(
      cid,
      { joinReason: 'first-attempt', joinSource: 'ring-ws' },
      () =>
        reporter.withJoinLifecycle(cid, { joinReason: 'full-rejoin' }, () =>
          reporter.track(cid, 'CoordinatorJoin', () => Promise.resolve('ok')),
        ),
    );
    await flush();

    const events = postedEvents().filter((e) => e.stage === 'CoordinatorJoin');
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({ join_reason: 'full-rejoin' });
    expect('source' in events[0]).toBe(false);
    expect('source' in events[1]).toBe(false);
  });

  // a fast reconnect reports CoordinatorJoin without a join lifecycle, so the
  // source has to be gone by the time the lifecycle ends
  it('does not carry the joinSource into a join reported outside the lifecycle', async () => {
    await reporter.withJoinLifecycle(
      cid,
      { joinReason: 'first-attempt', joinSource: 'ring-ws' },
      () => reporter.track(cid, 'CoordinatorJoin', () => Promise.resolve('ok')),
    );
    doAxiosRequest.mockClear();

    await reporter.track(cid, 'CoordinatorJoin', () => Promise.resolve('ok'));
    await flush();

    const events = postedEvents().filter((e) => e.stage === 'CoordinatorJoin');
    expect(events).toHaveLength(2);
    expect('source' in events[0]).toBe(false);
    expect('source' in events[1]).toBe(false);
  });

  // `Call.join` re-correlates mid-loop when it forces an SFU switch; those
  // later attempts are still the same ring-caused join
  it('keeps the joinSource across a mid-lifecycle re-correlation', async () => {
    await reporter.withJoinLifecycle(
      cid,
      { joinReason: 'first-attempt', joinSource: 'ring-ws' },
      async () => {
        await expect(
          reporter.track(cid, 'CoordinatorJoin', () =>
            Promise.reject(new Error('boom')),
          ),
        ).rejects.toThrow('boom');
        reporter.startCorrelation(cid, 'first-attempt');
        await reporter.track(cid, 'CoordinatorJoin', () =>
          Promise.resolve('ok'),
        );
      },
    );
    await flush();

    const events = postedEvents().filter((e) => e.stage === 'CoordinatorJoin');
    expect(events).toHaveLength(4);
    expect(events.every((e) => e.source === 'ring-ws')).toBe(true);
    expect(events[0].join_attempt_id).not.toBe(events[3].join_attempt_id);
  });

  it('drops the joinSource when the call is unregistered', async () => {
    await reporter.withJoinLifecycle(
      cid,
      { joinReason: 'first-attempt', joinSource: 'ring-ws' },
      () => Promise.resolve('ok'),
    );
    reporter.unregisterCall(cid);
    reporter.registerCall(cid, callContext);
    doAxiosRequest.mockClear();

    reporter.startCorrelation(cid, 'first-attempt');
    await reporter.track(cid, 'CoordinatorJoin', () => Promise.resolve('ok'));
    await flush();

    const events = postedEvents().filter((e) => e.stage === 'CoordinatorJoin');
    expect(events).toHaveLength(2);
    expect('source' in events[0]).toBe(false);
  });

  it('reports the source only on CoordinatorJoin', async () => {
    await reporter.withJoinLifecycle(
      cid,
      { joinReason: 'first-attempt', joinSource: 'ring-ws' },
      () => reporter.track(cid, 'WSJoin', () => Promise.resolve('ok')),
    );
    await flush();

    const others = postedEvents().filter((e) => e.stage !== 'CoordinatorJoin');
    expect(others.length).toBeGreaterThan(0);
    expect(others.some((e) => 'source' in e)).toBe(false);
  });

  it('folds in-stage retries into a single pair', async () => {
    reporter.startCorrelation(cid, 'first-attempt');
    await expect(
      reporter.track(cid, 'CoordinatorJoin', () =>
        Promise.reject(new Error('boom')),
      ),
    ).rejects.toThrow('boom');
    await reporter.track(cid, 'CoordinatorJoin', () => Promise.resolve('ok'));
    await flush();

    const events = postedEvents().filter((e) => e.stage === 'CoordinatorJoin');
    const initiated = events.filter((e) => e.event_type === 'initiated');
    const completed = events.filter((e) => e.event_type === 'completed');

    expect(initiated).toHaveLength(1);
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({
      outcome: 'success',
      retry_count_attempt: 1,
    });
  });

  it('reports the latest error when folded retries fail differently', async () => {
    reporter.startCorrelation(cid, 'first-attempt');
    const attempt = (err: Error) =>
      expect(
        reporter.track(cid, 'CoordinatorJoin', () => Promise.reject(err)),
      ).rejects.toThrow();

    await attempt(new Error('error A'));
    await attempt(new Error('error B'));
    await attempt(new Error('error B'));
    reporter.close(cid);
    await flush();

    const completed = postedEvents().filter(
      (e) => e.stage === 'CoordinatorJoin' && e.event_type === 'completed',
    );
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({
      outcome: 'failure',
      retry_count_attempt: 2,
      retry_failure_reason: 'error B',
    });
  });

  it('emits a failure completion on abort', async () => {
    reporter.startCorrelation(cid, 'first-attempt');
    void reporter.track(cid, 'CoordinatorJoin', () => new Promise(() => {}));
    reporter.abort(cid, { code: 'CLIENT_ABORTED', reason: 'user left' });
    await flush();

    const completed = postedEvents().filter(
      (e) => e.stage === 'CoordinatorJoin' && e.event_type === 'completed',
    );

    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({
      outcome: 'failure',
      retry_failure_code: 'CLIENT_ABORTED',
      retry_failure_reason: 'user left',
    });
  });

  it('emits a JoinInitiated event when correlation starts', async () => {
    reporter.startCorrelation(cid, 'first-attempt');
    await flush();

    const join = postedEvents().filter((e) => e.stage === 'JoinInitiated');
    expect(join).toHaveLength(1);
    expect(join[0]).toMatchObject({
      event_type: 'initiated',
      coordinator_connect_id: connectId,
    });
    expect(join[0].join_attempt_id).toBeTruthy();
  });

  it('does not retry events rejected with a 4xx', async () => {
    doAxiosRequest.mockRejectedValue({ response: { status: 400 } });
    reporter.reportFirstFrame(cid, TrackType.VIDEO, 'track-1');
    await flush();

    expect(doAxiosRequest).toHaveBeenCalledTimes(1);
  });

  it('tracks the coordinator websocket connection', async () => {
    await reporter.trackCoordinatorWs(() => Promise.resolve('ok'));
    await flush();

    const events = postedEvents().filter((e) => e.stage === 'CoordinatorWS');
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      event_type: 'initiated',
      coordinator_connect_id: connectId,
    });
    expect(events[1]).toMatchObject({
      event_type: 'completed',
      outcome: 'success',
    });
  });

  it('reports a failed coordinator websocket connection on close', async () => {
    await expect(
      reporter.trackCoordinatorWs(() => Promise.reject(new Error('ws down'))),
    ).rejects.toThrow('ws down');
    reporter.closeCoordinatorWs();
    await flush();

    const completed = postedEvents().filter(
      (e) => e.stage === 'CoordinatorWS' && e.event_type === 'completed',
    );
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({
      outcome: 'failure',
      retry_failure_code: 'SERVER_ERROR',
      retry_failure_reason: 'ws down',
    });
  });

  it('reports an API-rejected websocket connection with the backend code', async () => {
    const rejection = new Error(
      JSON.stringify({
        code: 41,
        StatusCode: 401,
        message: 'bad token',
        isWSFailure: false,
      }),
    );
    await expect(
      reporter.trackCoordinatorWs(() => Promise.reject(rejection)),
    ).rejects.toThrow();
    reporter.closeCoordinatorWs();
    await flush();

    const completed = postedEvents().filter(
      (e) => e.stage === 'CoordinatorWS' && e.event_type === 'completed',
    );
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({
      outcome: 'failure',
      retry_failure_code: '41',
      retry_failure_reason: 'bad token',
    });
  });

  it('reports a transient websocket failure with the default code', async () => {
    const failure = new Error(
      JSON.stringify({
        code: '',
        StatusCode: '',
        message: 'initial WS connection could not be established',
        isWSFailure: true,
      }),
    );
    await expect(
      reporter.trackCoordinatorWs(() => Promise.reject(failure)),
    ).rejects.toThrow();
    reporter.closeCoordinatorWs();
    await flush();

    const completed = postedEvents().filter(
      (e) => e.stage === 'CoordinatorWS' && e.event_type === 'completed',
    );
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({
      outcome: 'failure',
      retry_failure_code: 'SERVER_ERROR',
      retry_failure_reason: 'initial WS connection could not be established',
    });
  });

  it('forwards the backend error code and status on a server error', async () => {
    const err = new ErrorFromResponse({
      message: 'server boom',
      code: 16,
      status: 500,
      response: fromPartial<AxiosResponse>({}),
      unrecoverable: false,
    });
    await expect(
      reporter.trackCoordinatorWs(() => Promise.reject(err)),
    ).rejects.toBe(err);
    reporter.closeCoordinatorWs();
    await flush();

    const completed = postedEvents().filter(
      (e) => e.stage === 'CoordinatorWS' && e.event_type === 'completed',
    );
    expect(completed[0]).toMatchObject({
      outcome: 'failure',
      retry_failure_code: '16',
      retry_failure_reason: 'server boom',
    });
  });

  it('includes sfu_id and call_session_id on a WSJoin completion', async () => {
    reporter.startCorrelation(cid, 'first-attempt');
    await reporter.track(cid, 'WSJoin', () => Promise.resolve('ok'));
    await flush();

    const events = postedEvents().filter((e) => e.stage === 'WSJoin');
    expect(events).toHaveLength(2);
    expect(events[1]).toMatchObject({
      event_type: 'completed',
      outcome: 'success',
      sfu_id: 'sfu-1',
      call_session_id: 'session-1',
    });
  });

  it('folds in-stage WSJoin retries into a single pair', async () => {
    reporter.startCorrelation(cid, 'first-attempt');
    await expect(
      reporter.track(cid, 'WSJoin', () => Promise.reject(new Error('boom'))),
    ).rejects.toThrow('boom');
    await reporter.track(cid, 'WSJoin', () => Promise.resolve('ok'));
    await flush();

    const events = postedEvents().filter((e) => e.stage === 'WSJoin');
    const initiated = events.filter((e) => e.event_type === 'initiated');
    const completed = events.filter((e) => e.event_type === 'completed');

    expect(initiated).toHaveLength(1);
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({
      outcome: 'success',
      retry_count_attempt: 1,
    });
  });

  it('reports a WSJoin failure with the captured SFU error', async () => {
    reporter.startCorrelation(cid, 'first-attempt');
    void reporter.track(cid, 'WSJoin', () => new Promise(() => {}));
    reporter.captureWsError(cid, { code: 'SFU_ERROR', reason: 'sfu closed' });
    reporter.close(cid);
    await flush();

    const completed = postedEvents().filter(
      (e) => e.stage === 'WSJoin' && e.event_type === 'completed',
    );
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({
      outcome: 'failure',
      retry_failure_code: 'SFU_ERROR',
      retry_failure_reason: 'sfu closed',
    });
  });

  it('keeps the captured SFU error over CLIENT_ABORTED on abort', async () => {
    reporter.startCorrelation(cid, 'first-attempt');
    void reporter.track(cid, 'WSJoin', () => new Promise(() => {}));
    reporter.captureWsError(cid, {
      code: 'SFU_ERROR',
      reason: 'sfu disconnect',
    });
    reporter.abort(cid, {
      code: 'CLIENT_ABORTED',
      reason: 'SFU instructed to disconnect',
    });
    await flush();

    const completed = postedEvents().filter(
      (e) => e.stage === 'WSJoin' && e.event_type === 'completed',
    );
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({
      outcome: 'failure',
      retry_failure_code: 'SFU_ERROR',
      retry_failure_reason: 'sfu disconnect',
    });
  });

  it('keeps a captured SFU error over a later WSJoin timeout', async () => {
    reporter.startCorrelation(cid, 'first-attempt');
    await expect(
      reporter.track(cid, 'WSJoin', async () => {
        reporter.captureWsError(cid, {
          code: 'SFU_ERROR',
          reason: 'unauthenticated',
        });
        throw new SfuTimeoutError(
          'SFU WS connection failed to open after 5000ms',
        );
      }),
    ).rejects.toThrow();
    reporter.close(cid);
    await flush();

    const completed = postedEvents().filter(
      (e) => e.stage === 'WSJoin' && e.event_type === 'completed',
    );
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({
      outcome: 'failure',
      retry_failure_code: 'SFU_ERROR',
      retry_failure_reason: 'unauthenticated',
    });
  });

  it('lets a later WSJoin attempt override a previous attempt captured error', async () => {
    reporter.startCorrelation(cid, 'first-attempt');
    await expect(
      reporter.track(cid, 'WSJoin', async () => {
        reporter.captureWsError(cid, {
          code: 'SFU_ERROR',
          reason: 'attempt 1 sfu error',
        });
        throw new SfuTimeoutError('attempt 1 timeout');
      }),
    ).rejects.toThrow();
    await expect(
      reporter.track(cid, 'WSJoin', () =>
        Promise.reject(new SfuTimeoutError('attempt 2 timeout')),
      ),
    ).rejects.toThrow();
    reporter.close(cid);
    await flush();

    const completed = postedEvents().filter(
      (e) => e.stage === 'WSJoin' && e.event_type === 'completed',
    );
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({
      outcome: 'failure',
      retry_count_attempt: 1,
      retry_failure_code: 'REQUEST_TIMEOUT',
      retry_failure_reason: 'attempt 2 timeout',
    });
  });

  it('reports a WSJoin timeout as REQUEST_TIMEOUT', async () => {
    reporter.startCorrelation(cid, 'first-attempt');
    await expect(
      reporter.track(cid, 'WSJoin', () =>
        Promise.reject(
          new SfuTimeoutError('SFU WS connection failed to open after 5000ms'),
        ),
      ),
    ).rejects.toThrow();
    reporter.close(cid);
    await flush();

    const completed = postedEvents().filter(
      (e) => e.stage === 'WSJoin' && e.event_type === 'completed',
    );
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({
      outcome: 'failure',
      retry_failure_code: 'REQUEST_TIMEOUT',
    });
  });

  it('reports media device permission status on correlation start', async () => {
    reporter.startCorrelation(cid, 'first-attempt');
    await flush();

    const perm = postedEvents().filter(
      (e) => e.stage === 'MediaDevicePermission',
    );
    expect(perm).toHaveLength(1);
    expect(perm[0]).toMatchObject({
      event_type: 'initiated',
      microphone_permission_status: 'GRANTED',
      camera_permission_status: 'GRANTED',
    });
  });

  it('reports the native media device permission status on React Native', async () => {
    vi.mocked(isReactNative).mockReturnValue(true);
    nativePermissionState.microphone = 'denied';
    nativePermissionState.camera = 'prompt';

    reporter.startCorrelation(cid, 'first-attempt');
    await flush();
    // an unknown status is skipped, not reported as NOT_INITIATED
    nativePermissionState.camera = undefined;
    reporter.startCorrelation(cid, 'first-attempt');
    await flush();

    vi.mocked(isReactNative).mockReturnValue(false);
    const perm = postedEvents().filter(
      (e) => e.stage === 'MediaDevicePermission',
    );
    expect(perm).toHaveLength(1);
    expect(perm[0]).toMatchObject({
      microphone_permission_status: 'FAILED',
      camera_permission_status: 'NOT_INITIATED',
    });
  });

  it('reports the first video frame only once', async () => {
    reporter.startCorrelation(cid, 'first-attempt');
    reporter.reportFirstFrame(cid, TrackType.VIDEO, 'track-1');
    reporter.reportFirstFrame(cid, TrackType.VIDEO, 'track-1');
    await flush();

    const frames = postedEvents().filter((e) => e.stage === 'FirstVideoFrame');
    expect(frames).toHaveLength(1);
    expect(frames[0]).toMatchObject({
      event_type: 'initiated',
      track_id: 'track-1',
      sfu_id: 'sfu-1',
    });
  });

  it('tracks a publisher peer connection connect', async () => {
    reporter.startCorrelation(cid, 'first-attempt');
    reportPeerConnectionState(
      PeerType.PUBLISHER_UNSPECIFIED,
      'connecting',
      'checking',
    );
    reportPeerConnectionState(
      PeerType.PUBLISHER_UNSPECIFIED,
      'connected',
      'connected',
    );
    await flush();

    const events = postedEvents().filter(
      (e) => e.stage === 'PeerConnectionConnect',
    );
    expect(events).toHaveLength(2);
    expect(events[0]).toMatchObject({
      event_type: 'initiated',
      peer_connection: 'publish',
      was_previously_connected: false,
      sfu_id: 'sfu-1',
    });
    expect(events[1]).toMatchObject({
      event_type: 'completed',
      outcome: 'success',
      peer_connection: 'publish',
    });
  });

  it('reports an ICE failure on the peer connection', async () => {
    reporter.startCorrelation(cid, 'first-attempt');
    reportPeerConnectionState(PeerType.SUBSCRIBER, 'connecting', 'checking');
    reportIceState(PeerType.SUBSCRIBER, 'failed');
    await flush();

    const completed = postedEvents().filter(
      (e) =>
        e.stage === 'PeerConnectionConnect' && e.event_type === 'completed',
    );
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({
      outcome: 'failure',
      peer_connection: 'subscribe',
      retry_failure_code: 'ICE_CONNECTIVITY_FAILED',
      ice_state: 'FAILED',
    });
  });

  it('reports a DTLS failure with the real ICE state (connected)', async () => {
    reporter.startCorrelation(cid, 'first-attempt');
    reportPeerConnectionState(
      PeerType.PUBLISHER_UNSPECIFIED,
      'connecting',
      'checking',
    );
    reportIceState(PeerType.PUBLISHER_UNSPECIFIED, 'connected');
    // Aggregate connection fails while ICE stays connected -> genuine DTLS.
    reportPeerConnectionState(
      PeerType.PUBLISHER_UNSPECIFIED,
      'failed',
      'connected',
    );
    await flush();

    const completed = postedEvents().filter(
      (e) =>
        e.stage === 'PeerConnectionConnect' && e.event_type === 'completed',
    );
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({
      outcome: 'failure',
      peer_connection: 'publish',
      retry_failure_code: 'DTLS_CONNECTIVITY_FAILED',
      ice_state: 'CONNECTED',
    });
  });

  it('reports an ICE failure when the peer connection fails before ICE connected', async () => {
    reporter.startCorrelation(cid, 'first-attempt');
    reportPeerConnectionState(
      PeerType.PUBLISHER_UNSPECIFIED,
      'connecting',
      'checking',
    );
    // ICE is still `checking` when the aggregate peer-connection state fails:
    // the reported ice_state must be NOT_CONNECTED, not an assumed CONNECTED.
    reportPeerConnectionState(
      PeerType.PUBLISHER_UNSPECIFIED,
      'failed',
      'checking',
    );
    await flush();

    const completed = postedEvents().filter(
      (e) =>
        e.stage === 'PeerConnectionConnect' && e.event_type === 'completed',
    );
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({
      outcome: 'failure',
      peer_connection: 'publish',
      retry_failure_code: 'ICE_CONNECTIVITY_FAILED',
      ice_state: 'NOT_CONNECTED',
    });
  });

  it('reports the ICE state captured when the pair opened, with no ICE event', async () => {
    reporter.startCorrelation(cid, 'first-attempt');
    // The pair opens with ICE already connected (carried on the connecting
    // event); no separate ICE event is ever delivered.
    reportPeerConnectionState(
      PeerType.PUBLISHER_UNSPECIFIED,
      'connecting',
      'connected',
    );
    reportPeerConnectionState(
      PeerType.PUBLISHER_UNSPECIFIED,
      'failed',
      'connected',
    );
    await flush();

    const completed = postedEvents().filter(
      (e) =>
        e.stage === 'PeerConnectionConnect' && e.event_type === 'completed',
    );
    expect(completed).toHaveLength(1);
    expect(completed[0]).toMatchObject({
      outcome: 'failure',
      retry_failure_code: 'DTLS_CONNECTIVITY_FAILED',
      ice_state: 'CONNECTED',
    });
  });

  it('opens a fresh peer connection pair after a new correlation', async () => {
    reporter.startCorrelation(cid, 'first-attempt');
    reportPeerConnectionState(
      PeerType.PUBLISHER_UNSPECIFIED,
      'connecting',
      'checking',
    );

    reporter.startCorrelation(cid, 'full-rejoin');
    reportPeerConnectionState(
      PeerType.PUBLISHER_UNSPECIFIED,
      'connecting',
      'checking',
    );
    reportPeerConnectionState(
      PeerType.PUBLISHER_UNSPECIFIED,
      'connected',
      'connected',
    );
    await flush();

    const pc = postedEvents().filter(
      (e) => e.stage === 'PeerConnectionConnect',
    );
    const initiated = pc.filter((e) => e.event_type === 'initiated');
    const completed = pc.filter((e) => e.event_type === 'completed');

    expect(initiated).toHaveLength(2);
    // the pair superseded by the new correlation closes with a failure,
    // the fresh pair closes with a success
    expect(completed).toHaveLength(2);
    expect(completed[0]).toMatchObject({
      outcome: 'failure',
      retry_failure_code: 'CLIENT_ABORTED',
      retry_failure_reason: 'superseded by a new join attempt',
    });
    expect(completed[0].stage_id).toBe(initiated[0].stage_id);
    expect(completed[1]).toMatchObject({ outcome: 'success' });
    expect(completed[1].stage_id).toBe(initiated[1].stage_id);
  });

  it('marks a peer connection as previously connected on reconnect', async () => {
    reporter.startCorrelation(cid, 'first-attempt');
    const connect = () => {
      reportPeerConnectionState(
        PeerType.PUBLISHER_UNSPECIFIED,
        'connecting',
        'checking',
      );
      reportPeerConnectionState(
        PeerType.PUBLISHER_UNSPECIFIED,
        'connected',
        'connected',
      );
    };
    connect();
    connect();
    await flush();

    const initiated = postedEvents().filter(
      (e) =>
        e.stage === 'PeerConnectionConnect' && e.event_type === 'initiated',
    );
    expect(initiated).toHaveLength(2);
    expect(initiated[0]).toMatchObject({ was_previously_connected: false });
    expect(initiated[1]).toMatchObject({ was_previously_connected: true });
  });

  it('keeps reporting state isolated between concurrent calls', async () => {
    const cid2 = 'default:call-2';
    reporter.registerCall(cid2, {
      callType: 'default',
      callId: 'call-2',
      getCallSessionId: () => 'session-2',
      getSfuId: () => 'sfu-2',
    });

    reporter.startCorrelation(cid, 'first-attempt');
    reporter.startCorrelation(cid2, 'first-attempt');
    await reporter.track(cid, 'WSJoin', () => Promise.resolve('ok'));
    await reporter.track(cid2, 'WSJoin', () => Promise.resolve('ok'));
    await flush();

    const ws1 = postedEvents().filter(
      (e) => e.stage === 'WSJoin' && e.id === 'call-1',
    );
    const ws2 = postedEvents().filter(
      (e) => e.stage === 'WSJoin' && e.id === 'call-2',
    );
    expect(ws1).toHaveLength(2);
    expect(ws2).toHaveLength(2);
    expect(ws1.every((e) => e.sfu_id === 'sfu-1')).toBe(true);
    expect(ws2.every((e) => e.sfu_id === 'sfu-2')).toBe(true);
  });

  describe('drops events for an unregistered call', () => {
    it('does not emit stage events after the call is unregistered', async () => {
      reporter.startCorrelation(cid, 'first-attempt');
      reporter.unregisterCall(cid);
      await flush();
      doAxiosRequest.mockClear();

      await reporter.track(cid, 'WSJoin', () => Promise.resolve('ok'));
      reporter.reportFirstFrame(cid, TrackType.VIDEO, 'track-1');
      await flush();

      expect(doAxiosRequest).not.toHaveBeenCalled();
    });

    it('does not emit a stage completion when unregistered mid-flight', async () => {
      reporter.startCorrelation(cid, 'first-attempt');
      await flush();
      doAxiosRequest.mockClear();

      await reporter.track(cid, 'WSJoin', async () => {
        reporter.unregisterCall(cid);
        return 'ok';
      });
      await flush();

      const completed = postedEvents().filter(
        (e) => e.stage === 'WSJoin' && e.event_type === 'completed',
      );
      expect(completed).toHaveLength(0);
    });

    it('does not emit JoinInitiated for an unregistered call', async () => {
      reporter.unregisterCall(cid);
      reporter.startCorrelation(cid, 'first-attempt');
      await flush();

      const joinInitiated = postedEvents().filter(
        (e) => e.stage === 'JoinInitiated',
      );
      expect(joinInitiated).toHaveLength(0);
    });

    it('still emits CoordinatorWS events (connection-scoped, not call-gated)', async () => {
      reporter.unregisterCall(cid);
      await reporter.trackCoordinatorWs(() => Promise.resolve('ok'));
      await flush();

      const ws = postedEvents().filter((e) => e.stage === 'CoordinatorWS');
      expect(ws.length).toBeGreaterThan(0);
    });
  });
});

describe('ClientEventReporter (disabled)', () => {
  const cid = 'default:call-1';
  let doAxiosRequest: ReturnType<typeof vi.fn>;
  let reporter: ClientEventReporter;

  beforeEach(() => {
    doAxiosRequest = vi.fn().mockResolvedValue({});
    const streamClient = fromPartial<StreamClient>({
      userID: 'user-1',
      doAxiosRequest,
      getUserAgent: () => 'test-agent',
      getSdkVersion: () => '1.0.0',
    });
    reporter = new ClientEventReporter({ streamClient, enabled: false });
    reporter.startCoordinatorConnection('user-1');
    reporter.registerCall(cid, {
      callType: 'default',
      callId: 'call-1',
      getCallSessionId: () => 'session-1',
      getSfuId: () => 'sfu-1',
    });
  });

  it('does not post any events when disabled', async () => {
    reporter.startCorrelation(cid, 'first-attempt');
    await reporter.track(cid, 'CoordinatorJoin', () => Promise.resolve('ok'));
    await flush();

    expect(doAxiosRequest).not.toHaveBeenCalled();
  });
});
