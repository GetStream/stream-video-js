import { VideoApi } from '../gen/coordinator/video/VideoApi';
import { ApiClient } from '../coordinator/connection/api-client';
import '../rtc/__tests__/mocks/webrtc.mocks';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { fromPartial } from '@total-typescript/shoehorn';
import { Call } from '../Call';
import { StreamClient } from '../coordinator/connection/client';
import { ClientEventReporter } from '../reporting';
import { generateUUIDv4 } from '../coordinator/connection/utils';
import { CallingState, ClientState } from '../store';
import type { CallSettingsResponse } from '../gen/coordinator';
import { CallRingPayload } from './data';

const TIMEOUT_MS = 30_000;

// The timeout's own behaviour is covered by `ringing/__tests__/RingTimeout`.
// This file covers the wiring: that a ringing call arms one and that leaving
// cancels it.
describe('Auto drop ringing calls', () => {
  const userId = 'jane';
  let call: Call;

  const ringSettings = () =>
    fromPartial<CallSettingsResponse>({
      ring: {
        auto_cancel_timeout_ms: TIMEOUT_MS,
        incoming_call_timeout_ms: TIMEOUT_MS,
        missed_call_timeout_ms: TIMEOUT_MS,
      },
      screensharing: {
        enabled: false,
        target_resolution: { width: 100, height: 100 },
      },
    });

  const ringingCall = ({
    createdById = userId,
    withSettings = true,
  }: { createdById?: string; withSettings?: boolean } = {}) => {
    const clientState = new ClientState();
    const streamClient = new StreamClient('abc');
    const newCall = new Call({
      type: 'test',
      id: generateUUIDv4(),
      streamClient,
      videoApi: new VideoApi(new ApiClient(streamClient)),
      clientEventReporter: new ClientEventReporter({ streamClient }),
      clientState,
      ringing: true,
    });

    clientState.setConnectedUser(fromPartial({ id: userId }));
    newCall.state['createdBySubject'].next(fromPartial({ id: createdById }));
    // a call built from a push notification has no settings until `get()`
    // resolves
    if (withSettings) newCall.state['settingsSubject'].next(ringSettings());
    newCall.state['sessionSubject'].next(
      fromPartial({
        id: 'session-1',
        accepted_by: {},
        rejected_by: {},
        missed_by: {},
      }),
    );
    newCall.state['callingStateSubject'].next(CallingState.RINGING);

    vi.spyOn(newCall, 'leave').mockResolvedValue(undefined);
    return newCall;
  };

  beforeEach(() => {
    vi.useFakeTimers();
    call = ringingCall();
  });

  afterEach(() => {
    call['cancelAutoDrop']();
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('is armed when a call starts ringing', async () => {
    call.state['callingStateSubject'].next(CallingState.IDLE);

    call['handleRingingCall']();

    expect(call['ringTimeout']).toBeDefined();
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
    expect(call.leave).toHaveBeenCalledWith({
      reject: true,
      reason: 'timeout',
      message: 'ringing timeout - no one accepted',
    });
  });

  // A callee's call built from a push notification starts ringing
  // before its settings load. If nothing else ends the ring (no answer, and no
  // `call.rejected` from the caller), the callee's own timeout must end it.
  it('hangs up after the ring timeout when the settings arrive late', async () => {
    call = ringingCall({ createdById: 'the-caller', withSettings: false });
    call.state['callingStateSubject'].next(CallingState.IDLE);

    call['handleRingingCall']();

    expect(call.state.callingState).toBe(CallingState.RINGING);
    expect(call['ringTimeout']!['timeoutId']).toBeUndefined();
    await vi.advanceTimersByTimeAsync(5_000);

    // e.g. when `call.get()` resolves
    call.state['settingsSubject'].next(ringSettings());

    await vi.advanceTimersByTimeAsync(TIMEOUT_MS - 1);
    expect(call.leave).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(call.leave).toHaveBeenCalledWith({
      reject: true,
      reason: 'timeout',
      message: `ringing timeout - user didn't interact with incoming call screen`,
    });
  });

  // `updateFromRingingEvent` runs `setup()`, which starts the
  // timeout, before it applies the event's settings. That matters when
  // `call.ring` is the first event the app gets for the call: `call.created`
  // usually comes first and brings the settings, but an app in the background
  // can miss it.
  it('hangs up after the ring timeout for a call created from a call.ring event', async () => {
    const clientState = new ClientState();
    const streamClient = new StreamClient('abc');
    clientState.setConnectedUser(fromPartial({ id: 'the-callee' }));
    // how `StreamVideoClient.initCallFromEvent` builds a new ringing call
    call = new Call({
      type: CallRingPayload.call.type,
      id: CallRingPayload.call.id,
      streamClient,
      videoApi: new VideoApi(new ApiClient(streamClient)),
      clientEventReporter: new ClientEventReporter({ streamClient }),
      clientState,
      members: CallRingPayload.members,
      ringing: true,
    });
    vi.spyOn(call, 'leave').mockResolvedValue(undefined);
    const { incoming_call_timeout_ms } = CallRingPayload.call.settings.ring;

    await call.updateFromRingingEvent(CallRingPayload);

    expect(call.state.callingState).toBe(CallingState.RINGING);
    await vi.advanceTimersByTimeAsync(incoming_call_timeout_ms - 1);
    expect(call.leave).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1);
    expect(call.leave).toHaveBeenCalledWith({
      reject: true,
      reason: 'timeout',
      message: `ringing timeout - user didn't interact with incoming call screen`,
    });
  });

  it('unsubscribes from settings$ when the call is left', async () => {
    call = ringingCall({ createdById: 'the-caller', withSettings: false });
    call['handleRingingCall']();
    const timeout = call['ringTimeout']!;
    expect(timeout['settingsWait']).toHaveLength(2);
    vi.spyOn(call, 'leave').mockRestore();
    vi.spyOn(call, 'reject').mockResolvedValue(fromPartial({}));

    const leaving = call.leave({ reject: true });
    // unsubscribed before the first await, so settings that load during the
    // leave can't start the timeout
    expect(timeout['settingsWait']).toHaveLength(0);
    await leaving;

    call.state['settingsSubject'].next(ringSettings());
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
    expect(timeout['timeoutId']).toBeUndefined();
  });

  it('is cancelled by cancelAutoDrop', async () => {
    call['scheduleAutoDrop']();

    call['cancelAutoDrop']();

    expect(call['ringTimeout']).toBeUndefined();
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
    expect(call.leave).not.toHaveBeenCalled();
  });

  // the calling state stays RINGING well into teardown, so the watchdogs have
  // to be paused before `leave` awaits anything
  it('pauses the watchdogs synchronously when leave starts', async () => {
    call['scheduleAutoDrop']();
    call['scheduleRingStatePolling']();
    const timeout = call['ringTimeout'];
    vi.spyOn(call, 'leave').mockRestore();
    vi.spyOn(call, 'reject').mockResolvedValue(fromPartial({}));

    const poller = call['ringStatePoller'];

    const leaving = call.leave({ reject: false });

    // paused, not cancelled: both keep the window this leave is ending
    expect(call['ringTimeout']).toBe(timeout);
    expect(call['ringStatePoller']).toBe(poller);
    expect(timeout!['timeoutId']).toBeUndefined();
    expect(timeout!['stopped']).toBe(false);
    expect(poller!['idleTimeoutId']).toBeUndefined();
    expect(poller!['stopped']).toBe(false);

    await leaving.catch(() => {});

    expect(timeout!['stopped']).toBe(true);
    expect(poller!['stopped']).toBe(true);
  });

  // a failed reject no longer fails the leave, so a teardown step stands in
  const failTeardownOnce = () => {
    vi.spyOn(call.clientEventReporter, 'abort').mockImplementationOnce(() => {
      throw new Error('transient');
    });
  };

  it('restores both watchdogs when the leave fails', async () => {
    call['scheduleAutoDrop']();
    call['scheduleRingStatePolling']();
    const timeout = call['ringTimeout'];
    const deadlineAt = timeout!['deadlineAt'];
    const poller = call['ringStatePoller'];
    const pollDeadlineAt = poller!['deadlineAt'];
    vi.spyOn(call, 'leave').mockRestore();
    vi.spyOn(call, 'reject').mockResolvedValue(fromPartial({}));
    failTeardownOnce();

    await expect(call.leave({ reject: true })).rejects.toThrow('transient');

    expect(call.state.callingState).toBe(CallingState.RINGING);
    expect(call['ringTimeout']).toBe(timeout);
    expect(timeout!['timeoutId']).toBeDefined();
    expect(timeout!['deadlineAt']).toBe(deadlineAt);
    expect(call['ringStatePoller']).toBe(poller);
    expect(poller!['deadlineAt']).toBe(pollDeadlineAt);
    expect(poller!['stopped']).toBe(false);
  });

  it('restores both watchdogs when a setup is queued behind the failed leave', async () => {
    call['scheduleAutoDrop']();
    call['scheduleRingStatePolling']();
    const timeout = call['ringTimeout'];
    const poller = call['ringStatePoller'];
    vi.spyOn(call, 'leave').mockRestore();
    vi.spyOn(call, 'reject').mockResolvedValue(fromPartial({}));
    failTeardownOnce();
    call['initialized'] = true;

    const leaving = call.leave({ reject: true });
    // e.g. `get()` or a ring event while the leave is still running
    const setup = call.setup();

    await expect(leaving).rejects.toThrow('transient');
    await setup;

    expect(timeout!['timeoutId']).toBeDefined();
    expect(poller!['stopped']).toBe(false);
    expect(poller!['idleTimeoutId']).toBeDefined();
  });

  it('replaces a previously armed timeout', async () => {
    call['scheduleAutoDrop']();
    const first = call['ringTimeout'];

    call['scheduleAutoDrop']();

    expect(call['ringTimeout']).not.toBe(first);
    expect(first!['stopped']).toBe(true);
    await vi.advanceTimersByTimeAsync(TIMEOUT_MS);
    expect(call.leave).toHaveBeenCalledTimes(1);
  });
});
