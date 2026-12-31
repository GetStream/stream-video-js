import { VideoApi } from '../gen/coordinator/video/VideoApi';
import { ApiClient } from '../coordinator/connection/api-client';
/**
 * @vitest-environment happy-dom
 */

import '../rtc/__tests__/mocks/webrtc.mocks';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fromPartial } from '@total-typescript/shoehorn';
import { Call } from '../Call';
import * as sfu from '../StreamSfuClient';
import * as rtc from '../rtc';
import { StreamClient } from '../coordinator/connection/client';
import { ErrorFromResponse } from '../coordinator/connection/types';
import { ClientEventReporter } from '../reporting';
import type { GetCallResponse, JoinCallResponse } from '../gen/coordinator';
import {
  ErrorCode,
  TrackType,
  WebsocketReconnectStrategy,
} from '../gen/video/sfu/models/models';
import { SfuJoinError } from '../errors';
import { SfuEvent } from '../gen/video/sfu/event/events';
import type { DispatchableMessage } from '../rtc/Dispatcher';
import { generateUUIDv4 } from '../coordinator/connection/utils';
import { createInboundAudioStallDetector } from '../helpers/inboundAudioStallDetector';
import { CallingState, ClientState } from '../store';
import { promiseWithResolvers } from '../helpers/promise';
import { withoutConcurrency } from '../helpers/concurrency';
import type { StreamResponse } from '../coordinator/connection/api-client';

// A controlled stand-in for the retry backoff. Unless a test installs a hook,
// the real `sleep` is used, so the rest of the suite is unaffected.
const sleepControl: { onSleep?: (ms: number) => Promise<unknown> } = {};
vi.mock('../coordinator/connection/utils', async (importOriginal) => {
  const actual =
    await importOriginal<typeof import('../coordinator/connection/utils')>();
  return {
    ...actual,
    sleep: (ms: number) =>
      sleepControl.onSleep ? sleepControl.onSleep(ms) : actual.sleep(ms),
  };
});

vi.mock('../helpers/inboundAudioStallDetector', async (importOriginal) => {
  const actual =
    await importOriginal<
      typeof import('../helpers/inboundAudioStallDetector')
    >();
  return {
    ...actual,
    createInboundAudioStallDetector: vi.fn(
      actual.createInboundAudioStallDetector,
    ),
  };
});

// the React Native globals that `join()`/`leave()` reach for when the SDK runs
// on a device. Installed only by the tests that assert on callingX behavior.
const installCallingX = () => {
  const callingX = {
    joinCall: vi.fn().mockResolvedValue(undefined),
    endCall: vi.fn(),
  };
  (globalThis as Record<string, any>).streamRNVideoSDK = {
    callingX,
    callManager: { stop: vi.fn() },
  };
  return callingX;
};

const makePeer = () => ({
  detachEventHandlers: vi.fn(),
  dispose: vi.fn().mockResolvedValue(undefined),
});

describe('Call lifecycle wiring', () => {
  let call: Call;
  let internalCall: {
    doJoin: Call['join'];
    reconnectFast: () => Promise<void>;
    restorePublishedTracks: () => Promise<void>;
    restoreSubscribedTracks: () => void;
    applyDeviceConfig: () => Promise<void>;
    ensureMediaFactory: Call['ensureMediaFactory'];
  };

  beforeEach(() => {
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      headers: { get: () => 'AMS1-P2' },
    } as Response);
    const streamClient = new StreamClient('abc');
    call = new Call({
      type: 'test',
      id: generateUUIDv4(),
      streamClient,
      videoApi: new VideoApi(new ApiClient(streamClient)),
      clientEventReporter: new ClientEventReporter({
        streamClient,
        enabled: false,
      }),
      clientState: new ClientState(),
    });
    internalCall = call as unknown as typeof internalCall;
  });

  afterEach(() => {
    vi.restoreAllMocks();
    delete sleepControl.onSleep;
    delete (globalThis as Record<string, any>).streamRNVideoSDK;
  });

  const mockJoin = () => {
    vi.spyOn(call, 'setup').mockResolvedValue(undefined);
    return vi.spyOn(internalCall, 'doJoin').mockResolvedValue(undefined);
  };

  // Regression guard for the Call-owned helper teardown chain. Each of
  // these helpers holds a resource (timer, listener, AudioContext) that
  // leaks across calls if teardown is dropped during a refactor.
  // Covers trackSubscriptionManager, audioBindingsWatchdog, and
  // dynascaleManager. SFU-lifecycle disposables (publisher/subscriber/
  // sfuStatsReporter) require a real join and are out of scope.
  it('call.leave() tears down all Call-owned helpers exactly once', async () => {
    const trackSubDispose = vi.spyOn(call.trackSubscriptionManager, 'dispose');
    const audioBindingsDispose = vi.spyOn(
      call.audioBindingsWatchdog!,
      'dispose',
    );
    const dynascaleDispose = vi.spyOn(call.dynascaleManager!, 'dispose');

    await call.leave();

    expect(trackSubDispose).toHaveBeenCalledTimes(1);
    expect(audioBindingsDispose).toHaveBeenCalledTimes(1);
    expect(dynascaleDispose).toHaveBeenCalledTimes(1);
  });

  // Order matters: the SFU subscription pump must finish tearing down
  // before DynascaleManager closes its AudioContext, otherwise helpers
  // can run on a closed context (logged as warnings or thrown by
  // happy-dom). This is the contract the leave() teardown chain encodes.
  it('call.leave() tears down helpers in the documented order', async () => {
    const trackSubDispose = vi.spyOn(call.trackSubscriptionManager, 'dispose');
    const audioBindingsDispose = vi.spyOn(
      call.audioBindingsWatchdog!,
      'dispose',
    );
    const dynascaleDispose = vi.spyOn(call.dynascaleManager!, 'dispose');

    await call.leave();

    const trackSubOrder = trackSubDispose.mock.invocationCallOrder[0];
    const audioBindingsOrder = audioBindingsDispose.mock.invocationCallOrder[0];
    const dynascaleOrder = dynascaleDispose.mock.invocationCallOrder[0];

    expect(trackSubOrder).toBeLessThan(audioBindingsOrder);
    expect(audioBindingsOrder).toBeLessThan(dynascaleOrder);
  });

  it('call.leave() sends the leave request while a quality change is stuck in setParameters', async () => {
    const publisher = new rtc.Publisher(
      {
        sfuClient: fromPartial({}),
        dispatcher: call['dispatcher'],
        state: call.state,
        tag: 'test',
      },
      [fromPartial({ id: 1, trackType: TrackType.VIDEO })],
    );
    const transceiver = new RTCRtpTransceiver();
    vi.spyOn(transceiver.sender, 'getParameters').mockReturnValue(
      fromPartial({ codecs: [], encodings: [{ rid: 'q', active: true }] }),
    );
    // Chromium never settles a setParameters() that is still pending when
    // its peer connection closes
    const setParameters = vi
      .spyOn(transceiver.sender, 'setParameters')
      .mockReturnValue(new Promise(() => {}));
    publisher['transceiverCache'].add({
      publishOption: publisher['publishOptions'][0],
      transceiver,
      options: {},
    });
    const leaveAndClose = vi.fn().mockResolvedValue(undefined);
    call['sfuClient'] = fromPartial({ leaveAndClose });
    call['publisher'] = publisher;
    call.state.setCallingState(CallingState.JOINED);

    call['dispatcher'].dispatch(
      SfuEvent.create({
        eventPayload: {
          oneofKind: 'changePublishQuality',
          changePublishQuality: {
            audioSenders: [],
            videoSenders: [
              fromPartial({
                publishOptionId: 1,
                trackType: TrackType.VIDEO,
                layers: [],
              }),
            ],
          },
        },
      }) as DispatchableMessage<'changePublishQuality'>,
      'test',
    );
    expect(setParameters).toHaveBeenCalled();

    await call.leave();

    expect(leaveAndClose).toHaveBeenCalled();
    expect(call.state.callingState).toBe(CallingState.LEFT);
  });

  // `joinSource` is reporting-only: it must reach the event reporter and never
  // the coordinator's join request.
  it('call.join() reports joinSource without putting it on the wire', async () => {
    const doJoin = mockJoin();
    const withJoinLifecycle = vi.spyOn(
      call.clientEventReporter,
      'withJoinLifecycle',
    );

    await call.join({ joinSource: 'ring-poll-api', ring: true });

    expect(withJoinLifecycle).toHaveBeenCalledWith(
      call.cid,
      { joinReason: 'first-attempt', joinSource: 'ring-poll-api' },
      expect.any(Function),
    );
    expect(doJoin).toHaveBeenCalledTimes(1);
    expect('joinSource' in doJoin.mock.calls[0][0]!).toBe(false);
  });

  it('call.join() shares an in-flight join flow', async () => {
    const joinTask = promiseWithResolvers<void>();
    const doJoin = mockJoin().mockReturnValue(joinTask.promise);

    const firstJoin = call.join();
    const secondJoin = call.join();

    await Promise.resolve();
    expect(doJoin).toHaveBeenCalledTimes(1);

    joinTask.resolve();
    await expect(Promise.all([firstJoin, secondJoin])).resolves.toEqual([
      undefined,
      undefined,
    ]);
  });

  // Cover both a retryable attempt and the last allowed attempt.
  it.each([3, 1])(
    'leave() cancels an in-flight join with maxJoinRetries=%s',
    async (maxJoinRetries) => {
      const callingX = installCallingX();
      const pending = promiseWithResolvers<void>();
      const doJoin = mockJoin().mockImplementationOnce(async () => {
        await pending.promise;
        throw new Error('join response timeout');
      });

      const task = call.join({ maxJoinRetries });
      await vi.waitFor(() => expect(doJoin).toHaveBeenCalledTimes(1));
      await call.leave();
      expect(call.state.callingState).toBe(CallingState.LEFT);
      pending.resolve();

      await expect(task).resolves.toBeUndefined();
      expect(doJoin).toHaveBeenCalledTimes(1);
      expect(call.state.callingState).toBe(CallingState.LEFT);
      expect(callingX.endCall).not.toHaveBeenCalledWith(call, 'error');
    },
  );

  it('call.join() stops retrying when leave() lands during the backoff', async () => {
    const backoff = promiseWithResolvers<void>();
    sleepControl.onSleep = () => backoff.promise;
    const doJoin = mockJoin().mockRejectedValue(new Error('transient failure'));

    const joinTask = call.join({ maxJoinRetries: 3 });
    await vi.waitFor(() => expect(doJoin).toHaveBeenCalledTimes(1));

    // the user leaves while the retry loop waits out its backoff
    await call.leave();
    backoff.resolve();

    await expect(joinTask).resolves.toBeUndefined();
    expect(doJoin).toHaveBeenCalledTimes(1);
    expect(call.state.callingState).toBe(CallingState.LEFT);
  });

  it.each(['callingX.joinCall', 'setup'] as const)(
    'call.join() stops before registration when leave() lands during %s',
    async (phase) => {
      const pending = promiseWithResolvers<void>();
      const callingX = installCallingX();
      // Keep real setup for the native-join case to detect reinitialization.
      const setup = vi.spyOn(call, 'setup');
      const paused = phase === 'setup' ? setup : callingX.joinCall;
      paused.mockReturnValue(pending.promise);
      const registerCall = vi.spyOn(call.clientEventReporter, 'registerCall');
      const doJoin = vi
        .spyOn(internalCall, 'doJoin')
        .mockResolvedValue(undefined);

      const task = call.join();
      await vi.waitFor(() => expect(paused).toHaveBeenCalled());
      await call.leave();
      expect(call.state.callingState).toBe(CallingState.LEFT);
      pending.resolve();

      await expect(task).resolves.toBeUndefined();
      if (phase === 'callingX.joinCall') expect(setup).not.toHaveBeenCalled();
      expect(registerCall).not.toHaveBeenCalled();
      expect(doJoin).not.toHaveBeenCalled();
      expect(call.state.callingState).toBe(CallingState.LEFT);
      expect(callingX.endCall).not.toHaveBeenCalledWith(call, 'error');
    },
  );

  it.each([
    'media factory',
    'location hint',
    'coordinator request',
    'coordinator rejection',
    'acceptance',
    'generic SDP',
    'SFU join',
    'SFU rejection',
  ] as const)('call.join() stops after leave() during %s', async (phase) => {
    const pending = promiseWithResolvers<void>();
    const stage =
      phase === 'coordinator rejection'
        ? 'coordinator request'
        : phase === 'SFU rejection'
          ? 'SFU join'
          : phase;
    const responseAt = async <T>(step: typeof stage, response: T) => {
      if (stage === step) {
        await pending.promise;
        if (phase.endsWith('rejection')) throw new Error('Join failed');
      }
      return response;
    };
    vi.spyOn(call, 'setup').mockResolvedValue(undefined);
    const mediaFactory = vi.spyOn(call, 'ensureMediaFactory');
    const callingX =
      phase === 'media factory' || phase === 'SFU rejection'
        ? installCallingX()
        : undefined;
    if (phase === 'media factory') {
      mediaFactory.mockImplementation(() =>
        responseAt('media factory', fromPartial<rtc.CallMediaEngine>({})),
      );
    }
    const locationHint = vi
      .spyOn(call.streamClient, 'getLocationHint')
      .mockImplementation(() => responseAt('location hint', 'AMS'));
    vi.spyOn(call.streamClient, '_hasConnectionID').mockReturnValue(true);
    const updateState = vi.spyOn(call.state, 'updateFromCallResponse');
    const accept = vi
      .spyOn(call, 'accept')
      .mockImplementation(() =>
        responseAt('acceptance', fromPartial({ duration: '0ms' })),
      );
    const registerCall = vi.spyOn(call.clientState, 'registerOrUpdateCall');
    const request = vi
      .spyOn(call.streamClient, 'doAxiosRequest')
      .mockImplementation(() =>
        responseAt(
          'coordinator request',
          fromPartial({
            data: fromPartial<JoinCallResponse>({
              call: {
                egress: {},
                custom: {},
                created_by: { id: 'other-user' },
              },
              members: [],
              own_capabilities: [],
              credentials: { server: { edge_name: 'sfu-1' }, ice_servers: [] },
              stats_options: { enable_rtc_stats: false },
            }),
          }),
        ),
      ) as never;
    const genericSdp = vi
      .spyOn(rtc, 'getGenericSdp')
      .mockImplementation(() => responseAt('generic SDP', 'sdp'));
    const updateSfuState = vi
      .spyOn(call.state, 'updateFromSfuCallState')
      .mockImplementation(() => {});
    const joinSfu = vi.fn(() =>
      responseAt('SFU join', {
        callState: {},
        publishOptions: [],
        fastReconnectDeadlineSeconds: 123,
      }),
    );
    const closeSfu = vi.fn();
    const createSfu = vi
      .spyOn(sfu, 'StreamSfuClient')
      .mockImplementation(function () {
        return fromPartial<sfu.StreamSfuClient>({
          sessionId: 'test-session',
          join: joinSfu,
          close: closeSfu,
          leaveAndClose: vi.fn().mockResolvedValue(undefined),
        });
      });

    const joinTask = call.join({ ring: true, maxJoinRetries: 1 });
    const pausedOperation = {
      'media factory': mediaFactory,
      'location hint': locationHint,
      'coordinator request': request,
      acceptance: accept,
      'generic SDP': genericSdp,
      'SFU join': joinSfu,
    }[stage];
    await vi.waitFor(() => expect(pausedOperation).toHaveBeenCalled());
    expect(call.state.callingState).toBe(CallingState.JOINING);
    await call.leave();
    const publishOptions = call['currentPublishOptions'];
    const reconnectDeadline = call['fastReconnectDeadlineSeconds'];
    pending.resolve();

    await expect(joinTask).resolves.toBeUndefined();
    if (phase === 'location hint') {
      expect(request).not.toHaveBeenCalled();
    }
    if (phase === 'coordinator request' || phase === 'location hint') {
      expect(createSfu).not.toHaveBeenCalled();
      expect(updateState).not.toHaveBeenCalled();
      expect(accept).not.toHaveBeenCalled();
      expect(registerCall).not.toHaveBeenCalled();
    }
    // the media factory comes after the coordinator join, before the SFU
    if (phase === 'media factory') {
      expect(request).toHaveBeenCalled();
      expect(createSfu).not.toHaveBeenCalled();
    }
    if (phase === 'acceptance') expect(registerCall).not.toHaveBeenCalled();
    expect(joinSfu).toHaveBeenCalledTimes(
      phase === 'SFU join' || phase === 'SFU rejection' ? 1 : 0,
    );
    expect(updateSfuState).not.toHaveBeenCalled();
    expect(call['currentPublishOptions']).toBe(publishOptions);
    expect(call['fastReconnectDeadlineSeconds']).toBe(reconnectDeadline);
    expect(call['sfuClient']).toBeUndefined();
    expect(call.clientState.calls).not.toContain(call);
    expect(call.ringing).toBe(false);
    expect(call.state.callingState).toBe(CallingState.LEFT);
    if (phase === 'SFU rejection') {
      expect(closeSfu).not.toHaveBeenCalled();
      expect(callingX!.endCall).not.toHaveBeenCalledWith(call, 'error');
    }
  });

  it.each([
    ['FAST', 'join'],
    ['REJOIN', 'join'],
    ['MIGRATE', 'join'],
    ['MIGRATE', 'migration'],
  ] as const)(
    'stops %s reconnect after leave during %s',
    async (strategy, phase) => {
      const pending = promiseWithResolvers<void>();
      const doJoin = vi
        .spyOn(internalCall, 'doJoin')
        .mockImplementation(async () => {
          if (phase === 'join') await pending.promise;
        });
      const get = vi.spyOn(call, 'get').mockResolvedValue(fromPartial({}));
      const restorePublished = vi
        .spyOn(internalCall, 'restorePublishedTracks')
        .mockResolvedValue(undefined);
      const restoreSubscribed = vi
        .spyOn(internalCall, 'restoreSubscribedTracks')
        .mockImplementation(() => {});
      const oldSfu = fromPartial<sfu.StreamSfuClient>({
        enterMigration: vi.fn().mockReturnValue(pending.promise),
        leaveAndClose: vi.fn().mockResolvedValue(undefined),
        close: vi.fn(),
      });
      const oldSubscriber = fromPartial<rtc.Subscriber>(makePeer());
      const oldPublisher = fromPartial<rtc.Publisher>(makePeer());
      call['sfuClient'] = oldSfu;
      call['subscriber'] = oldSubscriber;
      call['publisher'] = oldPublisher;
      call.clientState.registerOrUpdateCall(call);
      const task = call['reconnect'](
        WebsocketReconnectStrategy[strategy],
        'test',
      );
      await vi.waitFor(() =>
        expect(
          phase === 'join' ? doJoin : restoreSubscribed,
        ).toHaveBeenCalled(),
      );
      await call.leave();
      vi.mocked(oldSubscriber.dispose).mockClear();
      vi.mocked(oldPublisher.dispose).mockClear();
      restoreSubscribed.mockClear();
      pending.resolve();
      await task;

      expect(call.state.callingState).toBe(CallingState.LEFT);
      expect(call.clientState.calls).not.toContain(call);
      expect(get).not.toHaveBeenCalled();
      expect(restoreSubscribed).not.toHaveBeenCalled();
      if (phase === 'join') expect(restorePublished).not.toHaveBeenCalled();
      if (strategy === 'MIGRATE') {
        expect(oldSubscriber.dispose).toHaveBeenCalledOnce();
        expect(oldPublisher.dispose).toHaveBeenCalledOnce();
        expect(oldSfu.close).toHaveBeenCalledOnce();
      }
    },
  );

  it.each(['reconnect failure', 'failure refresh', 'backoff'] as const)(
    'preserves LEFT when leave happens during %s',
    async (phase) => {
      const pending = promiseWithResolvers<void>();
      const backoff = vi.fn(() => pending.promise);
      if (phase === 'backoff') sleepControl.onSleep = backoff;
      const reconnect = vi
        .spyOn(internalCall, 'reconnectFast')
        .mockImplementation(async () => {
          if (phase === 'reconnect failure') await pending.promise;
          throw new ErrorFromResponse(
            fromPartial({ unrecoverable: phase !== 'backoff' }),
          );
        });
      const get = vi.spyOn(call, 'get').mockImplementation(async () => {
        await pending.promise;
        return fromPartial<StreamResponse<GetCallResponse>>({});
      });
      const task = call['reconnect'](WebsocketReconnectStrategy.FAST, 'test');
      const paused = {
        'reconnect failure': reconnect,
        'failure refresh': get,
        backoff,
      }[phase];
      await vi.waitFor(() => expect(paused).toHaveBeenCalled());
      await call.leave();
      pending.resolve();
      await task;

      expect(call.state.callingState).toBe(CallingState.LEFT);
      expect(call.clientState.calls).not.toContain(call);
      expect(get).toHaveBeenCalledTimes(phase === 'failure refresh' ? 1 : 0);
      expect(reconnect).toHaveBeenCalledOnce();
      expect(call['reconnectStrategy']).toBe(
        WebsocketReconnectStrategy.UNSPECIFIED,
      );
    },
  );

  describe('rejoinForAudioEngineRecovery()', () => {
    const spyReconnect = () =>
      vi
        .spyOn(call as unknown as { reconnect: Call['leave'] }, 'reconnect')
        .mockResolvedValue(undefined);

    it('rejoins with the audio engine reason when JOINED', () => {
      call.state.setCallingState(CallingState.JOINED);
      const reconnect = spyReconnect();

      expect(call.rejoinForAudioEngineRecovery()).toBe(true);
      expect(reconnect).toHaveBeenCalledExactlyOnceWith(
        WebsocketReconnectStrategy.REJOIN,
        'audio_engine_dead',
      );
    });

    it.each(['short', 'long'] as const)(
      'skips the rejoin without leaving when the %s window limiter is full',
      (window) => {
        call.state.setCallingState(CallingState.JOINED);
        const limiter =
          window === 'short'
            ? call['rejoinRateLimiter']
            : call['rejoinLongWindowRateLimiter']!;
        while (limiter.tryRegister()) {
          // fill the window
        }
        const reconnect = spyReconnect();
        const leave = vi.spyOn(call, 'leave');

        expect(call.rejoinForAudioEngineRecovery()).toBe(false);
        expect(reconnect).not.toHaveBeenCalled();
        expect(leave).not.toHaveBeenCalled();
        expect(call.state.callingState).toBe(CallingState.JOINED);
      },
    );

    it('skips the rejoin while a reconnect is pending', async () => {
      call.state.setCallingState(CallingState.JOINED);
      const pending = promiseWithResolvers<void>();
      const running = withoutConcurrency(
        call['reconnectConcurrencyTag'],
        () => pending.promise,
      );
      const reconnect = spyReconnect();

      expect(call.rejoinForAudioEngineRecovery()).toBe(false);
      expect(reconnect).not.toHaveBeenCalled();
      pending.resolve();
      await running;
    });

    it.each([
      CallingState.JOINING,
      CallingState.RECONNECTING,
      CallingState.LEFT,
    ])('skips the rejoin when the call is %s', (state) => {
      call.state.setCallingState(state);
      const reconnect = spyReconnect();

      expect(call.rejoinForAudioEngineRecovery()).toBe(false);
      expect(reconnect).not.toHaveBeenCalled();
    });
  });

  it.each([false, true])(
    'get() respects leave during fetch: %s',
    async (leaveDuringFetch) => {
      const pending = promiseWithResolvers<{ data: GetCallResponse }>();
      const response = fromPartial<GetCallResponse>({ call: { settings: {} } });
      const request = vi
        .spyOn(call.streamClient, 'doAxiosRequest')
        .mockReturnValue(pending.promise as never);
      vi.spyOn(call.streamClient, '_hasConnectionID').mockReturnValue(true);
      const update = vi
        .spyOn(call, 'updateFromCallStateResponse')
        .mockImplementation(() => {});
      const configure = vi
        .spyOn(internalCall, 'applyDeviceConfig')
        .mockResolvedValue(undefined);
      await call.leave();
      const task = call.get(); // deliberate reuse must still work
      await vi.waitFor(() => expect(request).toHaveBeenCalled());
      if (leaveDuringFetch) await call.leave();
      pending.resolve(fromPartial({ data: response }));
      await expect(task).resolves.toMatchObject(response);

      expect(call.clientState.calls.includes(call)).toBe(!leaveDuringFetch);
      expect(update).toHaveBeenCalledTimes(leaveDuringFetch ? 0 : 1);
      expect(configure).toHaveBeenCalledTimes(leaveDuringFetch ? 0 : 1);
      expect(call.state.callingState).toBe(
        leaveDuringFetch ? CallingState.LEFT : CallingState.IDLE,
      );
      if (!leaveDuringFetch) await call.leave();
    },
  );

  it.each([
    'stats flush',
    'subscriber disposal',
    'publisher disposal',
  ] as const)(
    'call.join() does not recreate peers after leave() during %s',
    async (phase) => {
      const pending = promiseWithResolvers<void>();
      vi.spyOn(call, 'setup').mockResolvedValue(undefined);
      call['credentials'] = fromPartial({
        server: { edge_name: 'sfu-1' },
        ice_servers: [],
      });
      call['lastStatsOptions'] = fromPartial({ reporting_interval_ms: 0 });
      call['sfuClient'] = fromPartial({
        isHealthy: true,
        sessionId: 'test-session',
        leaveAndClose: vi.fn().mockResolvedValue(undefined),
      });
      const flush = vi.fn().mockResolvedValue(undefined);
      const disposeSubscriber = vi.fn().mockResolvedValue(undefined);
      const disposePublisher = vi.fn().mockResolvedValue(undefined);
      call['sfuStatsReporter'] = fromPartial({ flush, stop: vi.fn() });
      call['subscriber'] = fromPartial({
        ...makePeer(),
        dispose: disposeSubscriber,
      });
      call['publisher'] = fromPartial({ dispose: disposePublisher });
      const pause = {
        'stats flush': flush,
        'subscriber disposal': disposeSubscriber,
        'publisher disposal': disposePublisher,
      }[phase];
      // Only pause initialization; leave's own cleanup must remain able to finish.
      pause.mockReturnValueOnce(pending.promise);
      const createSubscriber = vi
        .spyOn(rtc, 'Subscriber')
        .mockImplementation(function () {
          return fromPartial<rtc.Subscriber>(makePeer());
        });
      const createPublisher = vi
        .spyOn(rtc, 'Publisher')
        .mockImplementation(function () {
          return fromPartial<rtc.Publisher>(makePeer());
        });
      const logInfo = vi.spyOn(call['logger'], 'info');

      const joinTask = call.join();
      await vi.waitFor(() => expect(pause).toHaveBeenCalledTimes(1));
      const subscriberCount = createSubscriber.mock.calls.length;
      const publisherCount = createPublisher.mock.calls.length;
      await call.leave();
      pending.resolve();

      await expect(joinTask).resolves.toBeUndefined();
      expect(createSubscriber).toHaveBeenCalledTimes(subscriberCount);
      expect(createPublisher).toHaveBeenCalledTimes(publisherCount);
      expect(call['subscriber']).toBeUndefined();
      expect(call['publisher']).toBeUndefined();
      expect(call['sfuStatsReporter']).toBeUndefined();
      expect(call.state.callingState).toBe(CallingState.LEFT);
      expect(logInfo).not.toHaveBeenCalledWith(`Joined call ${call.cid}`);
    },
  );

  // The SFU sends the subscriber offer right after the join response and the
  // dispatcher drops events nobody listens to, so the new subscriber must exist
  // (and listen) while the previous reporter's final flush is still pending.
  it('call.join() creates the subscriber before awaiting the stats flush', async () => {
    const pending = promiseWithResolvers<void>();
    vi.spyOn(call, 'setup').mockResolvedValue(undefined);
    call['credentials'] = fromPartial({
      server: { edge_name: 'sfu-1' },
      ice_servers: [],
    });
    call['lastStatsOptions'] = fromPartial({ reporting_interval_ms: 0 });
    call['sfuClient'] = fromPartial({
      isHealthy: true,
      sessionId: 'test-session',
      leaveAndClose: vi.fn().mockResolvedValue(undefined),
    });
    const flush = vi.fn().mockReturnValueOnce(pending.promise);
    const stop = vi.fn();
    const oldSubscriber = makePeer();
    call['sfuStatsReporter'] = fromPartial({ flush, stop });
    call['subscriber'] = fromPartial(oldSubscriber);
    call['publisher'] = fromPartial(makePeer());
    const newSubscriber = makePeer();
    const createSubscriber = vi
      .spyOn(rtc, 'Subscriber')
      .mockImplementation(function () {
        return fromPartial<rtc.Subscriber>(newSubscriber);
      });
    vi.spyOn(rtc, 'Publisher').mockImplementation(function () {
      return fromPartial<rtc.Publisher>(makePeer());
    });

    const joinTask = call.join();
    await vi.waitFor(() => expect(flush).toHaveBeenCalledOnce());
    expect(createSubscriber).toHaveBeenCalledOnce();
    expect(call['subscriber']).toBe(newSubscriber);
    // the previous peers stay alive until their final sample is taken
    expect(oldSubscriber.dispose).not.toHaveBeenCalled();
    expect(stop).not.toHaveBeenCalled();

    pending.resolve();
    await joinTask;
    expect(stop).toHaveBeenCalledOnce();
    expect(oldSubscriber.dispose).toHaveBeenCalledOnce();
    expect(newSubscriber.dispose).not.toHaveBeenCalled();
    expect(call['subscriber']).toBe(newSubscriber);
    await call.leave();
  });

  /** A joinable call with mocked peers and an RN call manager installed. */
  const setupRNJoin = (
    callManager: { start: () => void; stop: () => void },
    settings: Record<string, unknown> = { audio: {} },
  ) => {
    vi.spyOn(call, 'setup').mockResolvedValue(undefined);
    call['credentials'] = fromPartial({
      server: { edge_name: 'sfu-1' },
      ice_servers: [],
    });
    call['lastStatsOptions'] = fromPartial({ reporting_interval_ms: 0 });
    call['sfuClient'] = fromPartial({
      isHealthy: true,
      sessionId: 'test-session',
      leaveAndClose: vi.fn().mockResolvedValue(undefined),
    });
    call.state['settingsSubject'].next(
      fromPartial({ screensharing: {}, video: {}, ...settings }),
    );
    vi.spyOn(rtc, 'Subscriber').mockImplementation(function () {
      return fromPartial<rtc.Subscriber>(makePeer());
    });
    vi.spyOn(rtc, 'Publisher').mockImplementation(function () {
      return fromPartial<rtc.Publisher>(makePeer());
    });
    (globalThis as Record<string, any>).streamRNVideoSDK = { callManager };
  };

  it('call.join() starts the RN call manager once, with the settings default, before the first publish', async () => {
    const order: string[] = [];
    const start = vi.fn(() => order.push('start'));
    const stop = vi.fn();
    setupRNJoin({ start, stop }, { audio: { speaker_default_on: true } });
    const configure = vi
      .spyOn(internalCall, 'applyDeviceConfig')
      .mockImplementation(async () => {
        order.push('publish');
      });

    await call.join();

    expect(order).toEqual(['start', 'publish']);
    expect(start).toHaveBeenCalledOnce();
    expect(start).toHaveBeenCalledWith({
      isRingingTypeCall: false,
      cid: call.cid,
      defaultDevice: 'speaker',
    });
    expect(configure).toHaveBeenCalledWith(expect.anything(), {
      publish: true,
    });
    expect(call.state.callingState).toBe(CallingState.JOINED);

    await call.leave();
    expect(stop).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledWith(
      expect.objectContaining({ shouldStopCallManager: true }),
    );
  });

  it('call.join() does not start the RN call manager when leave() lands before the join flow reaches it', async () => {
    const start = vi.fn();
    const stop = vi.fn();
    setupRNJoin({ start, stop });
    // leave() during the (mocked) ensureMediaFactory step, before the call manager start
    const pending = promiseWithResolvers<void>();
    vi.spyOn(internalCall, 'ensureMediaFactory').mockImplementation(
      () => pending.promise,
    );
    const configure = vi
      .spyOn(internalCall, 'applyDeviceConfig')
      .mockResolvedValue(undefined);

    const joinTask = call.join();
    await vi.waitFor(() =>
      expect(internalCall.ensureMediaFactory).toHaveBeenCalledOnce(),
    );
    await call.leave();
    expect(stop).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledWith(
      expect.objectContaining({ shouldStopCallManager: false }),
    );
    pending.resolve();
    await joinTask;

    // the join continuation must not start (nor stop again: it could hit a newer call)
    expect(start).not.toHaveBeenCalled();
    expect(stop).toHaveBeenCalledOnce();
    expect(configure).not.toHaveBeenCalled();
    expect(call.state.callingState).toBe(CallingState.LEFT);
  });

  it('call.leave() stops the RN call manager as a ringing call when it was started as one', async () => {
    const start = vi.fn();
    const stop = vi.fn();
    setupRNJoin({ start, stop });
    vi.spyOn(internalCall, 'applyDeviceConfig').mockResolvedValue(undefined);
    call['ringingSubject'].next(true);

    await call.join();
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ isRingingTypeCall: true }),
    );

    // leave() clears `ringing` before it stops the call manager
    await call.leave();
    expect(stop).toHaveBeenCalledWith({
      isRingingTypeCall: true,
      shouldStopCallManager: true,
    });
  });

  it('call.leave() stops the RN call manager as a regular call when the call is rung mid-call', async () => {
    const start = vi.fn();
    const stop = vi.fn();
    setupRNJoin({ start, stop });
    vi.spyOn(internalCall, 'applyDeviceConfig').mockResolvedValue(undefined);

    await call.join();
    expect(start).toHaveBeenCalledWith(
      expect.objectContaining({ isRingingTypeCall: false }),
    );
    call['ringingSubject'].next(true);

    await call.leave();
    expect(stop).toHaveBeenCalledWith({
      isRingingTypeCall: false,
      shouldStopCallManager: true,
    });
  });

  it('call.join() after leave() starts the RN call manager again', async () => {
    const start = vi.fn();
    const stop = vi.fn();
    setupRNJoin({ start, stop });
    vi.spyOn(internalCall, 'applyDeviceConfig').mockResolvedValue(undefined);

    await call.join();
    await call.leave();
    expect(start).toHaveBeenCalledOnce();
    expect(stop).toHaveBeenCalledOnce();

    // leave() drops what setupRNJoin seeded for the first join
    call['credentials'] = fromPartial({ ice_servers: [] });
    call['lastStatsOptions'] = fromPartial({ reporting_interval_ms: 0 });
    call['sfuClient'] = fromPartial({
      isHealthy: true,
      sessionId: 'test-session-2',
      leaveAndClose: vi.fn().mockResolvedValue(undefined),
    });
    await call.join();
    expect(start).toHaveBeenCalledTimes(2);
    await call.leave();
    expect(stop).toHaveBeenLastCalledWith(
      expect.objectContaining({ shouldStopCallManager: true }),
    );
  });

  it('ignores old subscriber tracks while flushing stats during replacement', async () => {
    // Use real event dispatch so detaching a listener prevents late delivery.
    vi.spyOn(globalThis, 'RTCPeerConnection').mockImplementation(function () {
      const events = new EventTarget();
      return fromPartial<RTCPeerConnection>({
        addEventListener: events.addEventListener.bind(events),
        removeEventListener: events.removeEventListener.bind(events),
        dispatchEvent: events.dispatchEvent.bind(events),
        close: vi.fn(),
      });
    });
    vi.spyOn(rtc, 'Publisher').mockImplementation(function () {
      return fromPartial<rtc.Publisher>(makePeer());
    });
    call['statsReportingIntervalInMs'] = 0;
    call.state.setParticipants([
      fromPartial({
        sessionId: 'remote-session',
        userId: 'remote',
        trackLookupPrefix: 'remote-prefix',
        publishedTracks: [],
      }),
    ]);
    const oldSubscriber = new rtc.Subscriber({
      sfuClient: fromPartial({ tag: 'old' }),
      dispatcher: call['dispatcher'],
      state: call.state,
      tag: 'old',
      connectionConfig: {},
      enableTracing: false,
    });
    call['subscriber'] = oldSubscriber;
    const pending = promiseWithResolvers<void>();
    const flush = vi.fn(() => pending.promise);
    call['sfuStatsReporter'] = fromPartial({ flush, stop: vi.fn() });
    const init = call['initPublisherAndSubscriber']({
      sfuClient: fromPartial({ tag: 'new' }),
      connectionConfig: {},
      statsOptions: fromPartial({
        enable_rtc_stats: false,
        reporting_interval_ms: 0,
      }),
      clientDetails: fromPartial({}),
      publishOptions: [],
      closePreviousInstances: true,
      unifiedSessionId: 'test-session',
    });

    const emitTrack = (subscriber: rtc.Subscriber) => {
      const track = fromPartial<MediaStreamTrack>({
        id: generateUUIDv4(),
        kind: 'audio',
        addEventListener: vi.fn(),
        stop: vi.fn(),
      });
      const stream = fromPartial<MediaStream>({
        id: 'remote-prefix:TRACK_TYPE_AUDIO',
        getTracks: () => [track],
        removeTrack: vi.fn(),
      });
      subscriber['pc'].dispatchEvent(
        Object.assign(new Event('track'), { track, streams: [stream] }),
      );
      return { track, stream };
    };

    try {
      await vi.waitFor(() => expect(flush).toHaveBeenCalledOnce());
      const replacement = emitTrack(call['subscriber']!);
      expect(call.state.participants[0].audioStream).toBe(replacement.stream);
      // An in-flight negotiation on the old connection completes during flush.
      emitTrack(oldSubscriber);
      expect(replacement.track.stop).not.toHaveBeenCalled();
      expect(call.state.participants[0].audioStream).toBe(replacement.stream);
      expect(oldSubscriber['pc'].close).not.toHaveBeenCalled();
    } finally {
      pending.resolve();
      await init;
      await call.leave();
    }
    expect(oldSubscriber['pc'].close).toHaveBeenCalledOnce();
  });

  describe('stalled audio playout', () => {
    const ANDROID_CHROME_UA =
      'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/157.0.0.0 Mobile Safari/537.36';

    const initPeers = async (enableTracing: boolean) => {
      vi.spyOn(rtc, 'Publisher').mockImplementation(function () {
        return fromPartial<rtc.Publisher>(makePeer());
      });
      vi.spyOn(rtc, 'Subscriber').mockImplementation(function () {
        return fromPartial<rtc.Subscriber>(makePeer());
      });
      call['statsReportingIntervalInMs'] = 0;
      vi.mocked(createInboundAudioStallDetector).mockClear();

      await call['initPublisherAndSubscriber']({
        sfuClient: fromPartial({ tag: 'sfu' }),
        connectionConfig: {},
        statsOptions: fromPartial({
          enable_rtc_stats: enableTracing,
          reporting_interval_ms: 0,
        }),
        clientDetails: fromPartial({}),
        publishOptions: [],
        closePreviousInstances: false,
        unifiedSessionId: 'test-session',
      });
    };

    afterEach(() => {
      Reflect.deleteProperty(navigator, 'userAgent');
    });

    it('recovers it on Android Chromium even when tracing is disabled', async () => {
      Object.defineProperty(navigator, 'userAgent', {
        value: ANDROID_CHROME_UA,
        configurable: true,
      });
      await initPeers(false);

      expect(createInboundAudioStallDetector).toHaveBeenCalledOnce();
      const [opts] = vi.mocked(createInboundAudioStallDetector).mock.calls[0];
      expect(opts.onPlayoutStalled).toBe(
        call.dynascaleManager!.recoverStalledAudio,
      );
      expect(opts.shouldCheck).toBe(
        call.dynascaleManager!.hasPlayingAudioElements,
      );
      expect(opts.canPlayOut).toBe(
        call.dynascaleManager!.hasPlayingAudioElements,
      );
      await call.leave();
    });

    it('judges it only while audio plays on Android Chromium with tracing', async () => {
      Object.defineProperty(navigator, 'userAgent', {
        value: ANDROID_CHROME_UA,
        configurable: true,
      });
      await initPeers(true);

      const [opts] = vi.mocked(createInboundAudioStallDetector).mock.calls[0];
      expect(opts.shouldCheck).toBeUndefined();
      expect(opts.canPlayOut).toBe(
        call.dynascaleManager!.hasPlayingAudioElements,
      );
      await call.leave();
    });

    it('only traces it on other platforms', async () => {
      await initPeers(true);

      expect(createInboundAudioStallDetector).toHaveBeenCalledOnce();
      const [opts] = vi.mocked(createInboundAudioStallDetector).mock.calls[0];
      expect(opts.onPlayoutStalled).toBeUndefined();
      expect(opts.canPlayOut).toBeUndefined();
      await call.leave();
    });

    it('does not watch it on other platforms when tracing is disabled', async () => {
      await initPeers(false);

      expect(createInboundAudioStallDetector).not.toHaveBeenCalled();
      await call.leave();
    });
  });

  // Controls: without a leave, the retry loop must behave exactly as before.
  it('call.join() still retries a recoverable failure', async () => {
    sleepControl.onSleep = () => Promise.resolve();
    const doJoin = mockJoin()
      .mockRejectedValueOnce(new Error('transient failure'))
      .mockResolvedValue(undefined);

    await expect(call.join({ maxJoinRetries: 3 })).resolves.toBeUndefined();
    expect(doJoin).toHaveBeenCalledTimes(2);
  });

  describe('call.join() retries: SFU failure attribution', () => {
    type Exclusions = [from?: string, list?: string[]];
    const noServerAvailable = () =>
      new ErrorFromResponse({
        message: 'Stream error code 101: could not find any available server',
        code: 101,
        status: 500,
        response: {} as never,
        unrecoverable: null,
      });
    const networkError = () => new TypeError('Network Error');
    const sfuDown = () => new Error('SFU WS connection failed');
    const sfuFull = () =>
      new SfuJoinError({
        error: { code: ErrorCode.SFU_FULL, message: 'SFU is full' },
        reconnectStrategy: WebsocketReconnectStrategy.REJOIN,
      } as never);

    /**
     * Fakes only the coordinator and the SFU, so the real `performJoin` decides
     * when to send a JoinCall and when to reuse the stored credentials.
     *
     * `joinCalls` scripts one outcome per JoinCall: the SFU to place the call
     * on, or an error. `sfuErrors` lists the errors each SFU answers with, in
     * order; an SFU with none left accepts the join. A promise holds the answer
     * back until it settles.
     */
    const fakeBackend = (
      joinCalls: Array<string | Error | Promise<string>>,
      sfuErrors: Record<string, Array<Error | Promise<void>>> = {},
    ) => {
      const exclusions: Exclusions[] = [];
      const sfuJoins: string[] = [];
      sleepControl.onSleep = () => Promise.resolve();
      vi.spyOn(call, 'setup').mockResolvedValue(undefined);
      vi.spyOn(call['streamClient'], 'getLocationHint').mockResolvedValue(
        'AMS',
      );
      vi.spyOn(rtc, 'getGenericSdp').mockResolvedValue('sdp');
      vi.spyOn(
        call as unknown as { initPublisherAndSubscriber: () => Promise<void> },
        'initPublisherAndSubscriber',
      ).mockResolvedValue(undefined);
      vi.spyOn(call.api, 'join').mockImplementation(async (request) => {
        const { migrating_from, migrating_from_list } = request;
        exclusions.push([
          migrating_from,
          migrating_from_list && [...migrating_from_list],
        ]);
        const outcome = await joinCalls[exclusions.length - 1];
        if (outcome instanceof Error) throw outcome;
        if (!outcome) throw new Error('unexpected JoinCall');
        return fromPartial<StreamResponse<JoinCallResponse>>({
          call: { custom: {}, egress: {} },
          members: [],
          own_capabilities: [],
          credentials: {
            server: {
              url: 'https://getstream.io/',
              ws_endpoint: 'https://getstream.io/ws',
              edge_name: outcome,
            },
            token: 'token',
            ice_servers: [],
          },
          stats_options: { enable_rtc_stats: false, reporting_interval_ms: 0 },
        });
      });
      vi.spyOn(sfu, 'StreamSfuClient').mockImplementation(function ({
        credentials,
      }) {
        const edgeName = credentials.server.edge_name;
        return fromPartial<sfu.StreamSfuClient>({
          edgeName,
          sessionId: 'session-id',
          isHealthy: false,
          close: vi.fn(),
          leaveAndClose: vi.fn().mockResolvedValue(undefined),
          join: async () => {
            sfuJoins.push(edgeName);
            const error = await sfuErrors[edgeName]?.shift();
            if (error) throw error;
            return fromPartial({
              publishOptions: [],
              fastReconnectDeadlineSeconds: 0,
              reconnected: false,
            });
          },
        });
      });
      return { exclusions, sfuJoins };
    };

    it('excludes an SFU after two failures, also when the retry reused its credentials', async () => {
      const { exclusions, sfuJoins } = fakeBackend(['sfu-a', 'sfu-b'], {
        'sfu-a': [sfuDown(), sfuDown()],
      });

      await call.join({ maxJoinRetries: 3 });

      // the second attempt sends no JoinCall and goes back to sfu-a
      expect(sfuJoins).toEqual(['sfu-a', 'sfu-a', 'sfu-b']);
      expect(exclusions).toEqual([
        [undefined, undefined],
        ['sfu-a', ['sfu-a']],
      ]);
      expect(call.state.callingState).toBe(CallingState.JOINED);
      // a later JoinCall must not inherit the exclusions
      expect(call['joinCallData']).not.toHaveProperty('migrating_from');
      expect(call['joinCallData']).not.toHaveProperty('migrating_from_list');
    });

    it('keeps an SFU that failed once', async () => {
      const { exclusions, sfuJoins } = fakeBackend(['sfu-a'], {
        'sfu-a': [sfuDown()],
      });

      await call.join({ maxJoinRetries: 3 });

      expect(sfuJoins).toEqual(['sfu-a', 'sfu-a']);
      expect(exclusions).toEqual([[undefined, undefined]]);
    });

    it('excludes the replacement SFU too once it fails twice', async () => {
      const { exclusions, sfuJoins } = fakeBackend(
        ['sfu-a', 'sfu-b', 'sfu-b', 'sfu-c'],
        {
          'sfu-a': [sfuDown(), sfuDown()],
          'sfu-b': [sfuDown(), sfuDown()],
        },
      );

      await call.join({ maxJoinRetries: 5 });

      expect(sfuJoins).toEqual(['sfu-a', 'sfu-a', 'sfu-b', 'sfu-b', 'sfu-c']);
      expect(exclusions).toEqual([
        [undefined, undefined],
        ['sfu-a', ['sfu-a']],
        ['sfu-a', ['sfu-a']],
        ['sfu-b', ['sfu-a', 'sfu-b']],
      ]);
    });

    it('does not count a failed JoinCall against the SFU of an earlier session', async () => {
      // what a previous join and leave on this instance leave behind
      call['credentials'] = fromPartial({ server: { edge_name: 'sfu-old' } });
      const { exclusions, sfuJoins } = fakeBackend([
        networkError(),
        networkError(),
        'sfu-a',
      ]);

      await call.join({ maxJoinRetries: 3 });

      expect(sfuJoins).toEqual(['sfu-a']);
      expect(exclusions).toEqual([
        [undefined, undefined],
        [undefined, undefined],
        [undefined, undefined],
      ]);
    });

    // `reconnect()` can give up without a `leave()`, which keeps its strategy,
    // the credentials and the stats options for the next `join()`
    const giveUpReconnecting = async (strategy: WebsocketReconnectStrategy) => {
      await call.join({ maxJoinRetries: 1 });
      call['reconnectStrategy'] = strategy;
      call.state.setCallingState(CallingState.RECONNECTING_FAILED);
    };

    it.each([
      ['REJOIN', WebsocketReconnectStrategy.REJOIN],
      ['MIGRATE', WebsocketReconnectStrategy.MIGRATE],
    ])(
      'does not count a failed JoinCall against the old SFU when joining after a failed %s',
      async (_, strategy) => {
        const { exclusions, sfuJoins } = fakeBackend([
          'sfu-old',
          networkError(),
          networkError(),
          'sfu-a',
        ]);
        await giveUpReconnecting(strategy);

        await call.join({ maxJoinRetries: 3 });

        expect(sfuJoins).toEqual(['sfu-old', 'sfu-a']);
        expect(exclusions).toEqual(Array(4).fill([undefined, undefined]));
      },
    );

    it('excludes an SFU that fails twice when joining after a failed REJOIN', async () => {
      const { exclusions, sfuJoins } = fakeBackend(
        ['sfu-old', 'sfu-a', 'sfu-a', 'sfu-b'],
        { 'sfu-a': [sfuDown(), sfuDown()] },
      );
      await giveUpReconnecting(WebsocketReconnectStrategy.REJOIN);

      await call.join({ maxJoinRetries: 3 });

      expect(sfuJoins).toEqual(['sfu-old', 'sfu-a', 'sfu-a', 'sfu-b']);
      expect(exclusions.at(-1)).toEqual(['sfu-a', ['sfu-a']]);
    });

    it('counts failures at the stored SFU when a new join() reuses it', async () => {
      const { exclusions, sfuJoins } = fakeBackend(['sfu-a', 'sfu-b'], {
        'sfu-a': [sfuDown(), sfuDown(), sfuDown()],
      });
      await expect(call.join({ maxJoinRetries: 1 })).rejects.toThrow();

      await call.join({ maxJoinRetries: 3 });

      expect(sfuJoins).toEqual(['sfu-a', 'sfu-a', 'sfu-a', 'sfu-b']);
      expect(exclusions).toEqual([
        [undefined, undefined],
        ['sfu-a', ['sfu-a']],
      ]);
    });

    it('keeps the credentials of a reconnect that overlaps with join()', async () => {
      const backoff = promiseWithResolvers<void>();
      const joinCall = promiseWithResolvers<string>();
      const sfuAnswer = promiseWithResolvers<void>();
      const { exclusions, sfuJoins } = fakeBackend(
        [
          'sfu-old',
          networkError(), // the first REJOIN attempt
          joinCall.promise, // join() during the backoff
          'sfu-a', // the second REJOIN attempt
          new Promise<string>(() => {}), // the next attempt of join()
        ],
        { 'sfu-a': [sfuAnswer.promise] },
      );
      await call.join({ maxJoinRetries: 1 });
      call['fastReconnectDeadlineSeconds'] = -1;
      sleepControl.onSleep = () => backoff.promise;
      const reconnecting = call['reconnect'](
        WebsocketReconnectStrategy.REJOIN,
        'test',
      );
      await vi.waitFor(() =>
        expect(call.state.callingState).toBe(CallingState.RECONNECTING),
      );
      await vi.waitFor(() => expect(exclusions).toHaveLength(2));

      call.join({ maxJoinRetries: 2 }).catch(() => {});
      await vi.waitFor(() => expect(exclusions).toHaveLength(3));
      backoff.resolve();
      await vi.waitFor(() => expect(sfuJoins).toEqual(['sfu-old', 'sfu-a']));
      sleepControl.onSleep = () => Promise.resolve();
      joinCall.reject(networkError());
      await vi.waitFor(() => expect(exclusions).toHaveLength(5));
      sfuAnswer.resolve();
      await reconnecting;

      expect(exclusions).toHaveLength(5);
      expect(call['credentials']?.server.edge_name).toBe('sfu-a');
      expect(call.state.callingState).toBe(CallingState.JOINED);
    });

    it('keeps the exclusion list through a network error', async () => {
      const { exclusions, sfuJoins } = fakeBackend(
        ['sfu-a', networkError(), 'sfu-b'],
        { 'sfu-a': [sfuFull()] },
      );

      await call.join({ maxJoinRetries: 3 });

      expect(sfuJoins).toEqual(['sfu-a', 'sfu-b']);
      expect(exclusions).toEqual([
        [undefined, undefined],
        ['sfu-a', ['sfu-a']],
        ['sfu-a', ['sfu-a']],
      ]);
    });

    it('sends a new JoinCall without the exclusion list when the coordinator returns 101 for it', async () => {
      const { exclusions, sfuJoins } = fakeBackend(
        ['sfu-a', noServerAvailable(), 'sfu-b'],
        { 'sfu-a': [sfuFull()] },
      );

      await call.join({ maxJoinRetries: 3 });

      expect(sfuJoins).toEqual(['sfu-a', 'sfu-b']);
      expect(exclusions).toEqual([
        [undefined, undefined],
        ['sfu-a', ['sfu-a']],
        [undefined, undefined],
      ]);
    });

    it('allows one extra attempt when that 101 answers the last retry', async () => {
      const { exclusions } = fakeBackend(
        ['sfu-a', noServerAvailable(), noServerAvailable()],
        { 'sfu-a': [sfuFull()] },
      );

      await expect(call.join({ maxJoinRetries: 2 })).rejects.toThrow(
        'could not find any available server',
      );

      // 2 retries + 1 without the list; a 101 without a list is final
      expect(exclusions).toEqual([
        [undefined, undefined],
        ['sfu-a', ['sfu-a']],
        [undefined, undefined],
      ]);
    });

    it('drops the exclusion list every time the coordinator returns 101 for it', async () => {
      const { exclusions, sfuJoins } = fakeBackend(
        ['sfu-a', noServerAvailable(), 'sfu-a', noServerAvailable(), 'sfu-b'],
        { 'sfu-a': [sfuFull(), sfuFull()] },
      );

      await call.join({ maxJoinRetries: 5 });

      expect(sfuJoins).toEqual(['sfu-a', 'sfu-a', 'sfu-b']);
      expect(exclusions.map(([, list]) => list)).toEqual([
        undefined,
        ['sfu-a'],
        undefined,
        ['sfu-a'],
        undefined,
      ]);
    });

    it('allows no extra attempt for a 101 without an exclusion list', async () => {
      const { exclusions } = fakeBackend(Array(5).fill(noServerAvailable()));

      await expect(call.join({ maxJoinRetries: 3 })).rejects.toThrow(
        'could not find any available server',
      );

      expect(exclusions).toEqual(Array(3).fill([undefined, undefined]));
    });

    it('keeps the exclusion list when 101 comes with HTTP 400', async () => {
      const badRequest = new ErrorFromResponse({
        message: 'bad request',
        code: 101,
        status: 400,
        response: {} as never,
        unrecoverable: null,
      });
      const { exclusions } = fakeBackend(['sfu-a', badRequest, 'sfu-b'], {
        'sfu-a': [sfuFull()],
      });

      await call.join({ maxJoinRetries: 3 });

      expect(exclusions.map(([, list]) => list)).toEqual([
        undefined,
        ['sfu-a'],
        ['sfu-a'],
      ]);
    });

    it('applies the same rules when a joined call has to rejoin', async () => {
      const sfuErrors: Record<string, Error[]> = {};
      const { exclusions, sfuJoins } = fakeBackend(
        [
          'sfu-a', // the initial join
          networkError(), // nothing to blame
          'sfu-a',
          'sfu-a',
          noServerAvailable(), // sfu-a was the only SFU left to pick
          'sfu-b',
        ],
        sfuErrors,
      );
      await call.join({ maxJoinRetries: 1 });
      sfuErrors['sfu-a'] = [sfuDown(), sfuDown()];
      // always pick REJOIN over FAST after a failure
      call['fastReconnectDeadlineSeconds'] = -1;

      await call['reconnect'](WebsocketReconnectStrategy.REJOIN, 'test');

      expect(sfuJoins).toEqual(['sfu-a', 'sfu-a', 'sfu-a', 'sfu-b']);
      expect(exclusions).toEqual([
        [undefined, undefined],
        [undefined, undefined],
        [undefined, undefined],
        [undefined, undefined],
        ['sfu-a', ['sfu-a']],
        [undefined, undefined],
      ]);
      expect(call.state.callingState).toBe(CallingState.JOINED);
    });
  });

  it('call.join() rejects and ends the call once retries are exhausted', async () => {
    const callingX = installCallingX();
    sleepControl.onSleep = () => Promise.resolve();
    const doJoin = mockJoin().mockRejectedValue(new Error('transient failure'));

    await expect(call.join({ maxJoinRetries: 2 })).rejects.toThrow(
      'transient failure',
    );
    expect(doJoin).toHaveBeenCalledTimes(2);
    expect(callingX.endCall).toHaveBeenCalledWith(call, 'error');
  });

  it('call.join() keeps an accepted ring in joining while it waits to retry', async () => {
    const backoff = promiseWithResolvers<void>();
    let waiting = false;
    sleepControl.onSleep = () => {
      waiting = true;
      return backoff.promise;
    };
    const doJoin = vi
      .spyOn(internalCall, 'doJoin')
      .mockRejectedValueOnce(new Error('transient failure'))
      .mockResolvedValue(undefined);
    const leave = vi.spyOn(call, 'leave');
    call['clientState'].setConnectedUser(fromPartial({ id: 'callee' }));
    call['ringingSubject'].next(true);

    const joinTask = call.join({ maxJoinRetries: 3 });
    await vi.waitFor(() => expect(waiting).toBe(true));
    expect(call.state.callingState).toBe(CallingState.JOINING);
    call.state.updateFromCallResponse(
      fromPartial({
        blocked_user_ids: [],
        egress: {},
        session: {
          accepted_by: { callee: 1 },
          rejected_by: {},
          participants: [],
          participants_count_by_role: {},
        },
      }),
    );
    backoff.resolve();
    await joinTask;

    expect(leave).not.toHaveBeenCalled();
    expect(doJoin).toHaveBeenCalledTimes(2);
    await call.leave();
  });

  it.each([CallingState.RINGING, CallingState.IDLE])(
    'call.join() goes back to %s once retries are exhausted',
    async (stateBeforeJoin) => {
      sleepControl.onSleep = () => Promise.resolve();
      mockJoin().mockRejectedValue(new Error('transient failure'));
      call.state.setCallingState(stateBeforeJoin);

      await expect(call.join({ maxJoinRetries: 2 })).rejects.toThrow(
        'transient failure',
      );

      expect(call.state.callingState).toBe(stateBeforeJoin);
    },
  );

  it('call.join() keeps a state that changed while it was joining', async () => {
    mockJoin().mockImplementation(async () => {
      call.state.setCallingState(CallingState.OFFLINE);
      throw new Error('transient failure');
    });

    await expect(call.join({ maxJoinRetries: 1 })).rejects.toThrow(
      'transient failure',
    );

    expect(call.state.callingState).toBe(CallingState.OFFLINE);
  });

  it('call.leave() runs each setup hook once, also when the call is reused', async () => {
    const on = call.on;
    const unsubscribes: Array<ReturnType<typeof vi.fn>> = [];
    vi.spyOn(call, 'on').mockImplementation(((
      ...args: Parameters<Call['on']>
    ) => {
      const unsubscribe = vi.fn(on(...args));
      unsubscribes.push(unsubscribe);
      return unsubscribe;
    }) as Call['on']);

    await call.setup();
    const firstCycle = [...unsubscribes];
    expect(firstCycle.length).toBeGreaterThan(0);
    await call.leave();
    for (const unsubscribe of firstCycle) {
      expect(unsubscribe).toHaveBeenCalledTimes(1);
    }

    await call.setup();
    const secondCycle = unsubscribes.slice(firstCycle.length);
    expect(secondCycle.length).toBe(firstCycle.length);
    const audioElement = document.createElement('audio');
    call.blockedAudioTracker.markBlocked(audioElement, true);
    expect(call.blockedAudioTracker.isBlocked(audioElement)).toBe(true);
    await call.leave();

    for (const unsubscribe of firstCycle) {
      expect(unsubscribe).toHaveBeenCalledTimes(1);
    }
    for (const unsubscribe of secondCycle) {
      expect(unsubscribe).toHaveBeenCalledTimes(1);
    }
    expect(call.blockedAudioTracker.isBlocked(audioElement)).toBe(false);
  });

  it('call.join() is still allowed after a completed leave()', async () => {
    const doJoin = mockJoin();

    await call.leave();
    await expect(call.join()).resolves.toBeUndefined();
    expect(doJoin).toHaveBeenCalledTimes(1);
  });

  describe('device status after leave()', () => {
    const devices = ['camera', 'microphone'] as const;

    // what a join does with the devices once it has the call settings
    const applyDefaults = async (device: (typeof devices)[number]) => {
      // saved preferences would win over the defaults
      localStorage.clear();
      vi.spyOn(call.permissionsContext, 'canPublish').mockReturnValue(true);
      const enable = vi.spyOn(call[device], 'enable').mockResolvedValue();
      if (device === 'camera') {
        await call.camera.apply(
          fromPartial({
            enabled: true,
            camera_default_on: true,
            target_resolution: { width: 1280, height: 720 },
          }),
          false,
        );
      } else {
        await call.microphone.apply(
          fromPartial({ mic_default_on: true }),
          false,
        );
      }
      return enable;
    };

    it.each(devices)('applies the %s defaults again', async (device) => {
      call[device].state.setStatus('enabled');
      call[device].state.setPendingStatus('enabled');

      await call.leave();

      expect(call[device].state.status).toBeUndefined();
      expect(call[device].state.optimisticStatus).toBeUndefined();
      const enable = await applyDefaults(device);
      expect(enable).toHaveBeenCalledTimes(1);
    });

    it.each(devices)(
      'keeps the %s off when it is turned off after the leave',
      async (device) => {
        await call.leave();
        await call[device].disable();

        const enable = await applyDefaults(device);
        expect(enable).not.toHaveBeenCalled();
      },
    );

    it.each(devices)(
      'keeps the %s status when it is not stopped on leave',
      async (device) => {
        call[device].stopOnLeave = false;
        call[device].state.setStatus('enabled');
        call[device].state.setPendingStatus('enabled');

        await call.leave();

        expect(call[device].state.status).toBe('enabled');
        expect(call[device].state.optimisticStatus).toBe('enabled');
      },
    );
  });

  describe('microphone release (the iOS silent audio element)', () => {
    const setup = () => {
      const onReleased = vi.spyOn(
        call.dynascaleManager!,
        'onMicrophoneReleased',
      );
      call['registerEffects']();
      const { state } = call.microphone;
      state.setPendingStatus('enabled');
      state.setMediaStream(new MediaStream(), undefined);
      return { onReleased, state };
    };

    it('reports a mute', () => {
      const { onReleased, state } = setup();

      // disable(): the pending status changes first, then the stream is cleared
      state.setPendingStatus('disabled');
      expect(onReleased).not.toHaveBeenCalled();
      state.setMediaStream(undefined, undefined);

      expect(onReleased).toHaveBeenCalledTimes(1);
    });

    it('does not report a restart', () => {
      const { onReleased, state } = setup();

      // applySettingsToStream(): the stream is replaced, the mic stays enabled
      state.setMediaStream(undefined, undefined);
      state.setMediaStream(new MediaStream(), undefined);

      expect(onReleased).not.toHaveBeenCalled();
    });

    it('reports a restart whose new stream fails to start', () => {
      const { onReleased, state } = setup();

      state.setMediaStream(undefined, undefined);
      expect(onReleased).not.toHaveBeenCalled();
      state.setPendingStatus('disabled');

      expect(onReleased).toHaveBeenCalledTimes(1);
    });

    it('reports each release once', () => {
      const { onReleased, state } = setup();
      state.setPendingStatus('disabled');
      state.setMediaStream(undefined, undefined);
      state.setPendingStatus(undefined);
      state.setPendingStatus('disabled');
      expect(onReleased).toHaveBeenCalledTimes(1);

      state.setPendingStatus('enabled');
      state.setMediaStream(new MediaStream(), undefined);
      state.setPendingStatus('disabled');
      state.setMediaStream(undefined, undefined);

      expect(onReleased).toHaveBeenCalledTimes(2);
    });
  });
});
