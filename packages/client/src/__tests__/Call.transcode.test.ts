/**
 * @vitest-environment happy-dom
 */

import '../rtc/__tests__/mocks/webrtc.mocks';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Call } from '../Call';
import { StreamClient } from '../coordinator/connection/client';
import { ClientEventReporter } from '../reporting';
import { generateUUIDv4 } from '../coordinator/connection/utils';
import { StreamVideoWriteableStateStore } from '../store';
import { CallingState } from '../store/CallingState';
import { WebsocketReconnectStrategy } from '../gen/video/sfu/models/models';
import type { JoinCallRequest } from '../gen/coordinator';
import type { JoinCallData } from '../types';

/** Makes the coordinator requests of `call` fail and returns the join request among them. */
const failRequests = (call: Call) => {
  const request = vi
    .spyOn(call.streamClient, 'doAxiosRequest')
    .mockRejectedValue(new Error('not sent'));
  return {
    joinRequest: () =>
      request.mock.calls.find(([, url]) =>
        String(url).endsWith('/join'),
      )?.[2] as JoinCallRequest | undefined,
    restore: () => request.mockRestore(),
  };
};

const createCall = () => {
  const streamClient = new StreamClient('abc');
  return new Call({
    type: 'livestream',
    id: generateUUIDv4(),
    streamClient,
    clientEventReporter: new ClientEventReporter({
      streamClient,
      enabled: false,
    }),
    clientStore: new StreamVideoWriteableStateStore(),
  });
};

describe('Call transcode mode', () => {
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
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  /**
   * Joins `call` once, with the coordinator request failing, and returns the
   * request the join sent.
   */
  const joinRequestOf = async (
    call: Call,
    data: JoinCallData = {},
  ): Promise<JoinCallRequest | undefined> => {
    const requests = failRequests(call);
    await call.join({ ...data, maxJoinRetries: 1 }).catch(() => {});
    const request = requests.joinRequest();
    requests.restore();
    return request;
  };

  it('sends no transcode field unless the app asks for it', async () => {
    const request = await joinRequestOf(createCall());
    expect(request).toBeDefined();
    expect(request).not.toHaveProperty('transcode');
  });

  it('sends the intent set before join()', async () => {
    const enabled = createCall();
    enabled.setTranscodeModeEnabled(true);
    expect((await joinRequestOf(enabled))?.transcode).toBe(true);

    const disabled = createCall();
    disabled.setTranscodeModeEnabled(false);
    expect((await joinRequestOf(disabled))?.transcode).toBe(false);
  });

  it('keeps a transcode passed to join() when the setter was not used', async () => {
    const call = createCall();
    expect((await joinRequestOf(call, { transcode: true }))?.transcode).toBe(
      true,
    );
  });

  it('lets the setter win over a transcode passed to join()', async () => {
    const call = createCall();
    call.setTranscodeModeEnabled(false);
    expect((await joinRequestOf(call, { transcode: true }))?.transcode).toBe(
      false,
    );
  });

  it('does not warn before join', () => {
    const call = createCall();
    const warn = vi.spyOn(call['logger'], 'warn');
    call.setTranscodeModeEnabled(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it('warns during a call and keeps the mode the call joined with until the next join()', async () => {
    const call = createCall();
    call.setTranscodeModeEnabled(true);
    expect((await joinRequestOf(call))?.transcode).toBe(true);
    expect(call['joinCallData']).toMatchObject({ transcode: true });

    // the app changes its mind while the call is up
    call.state.setCallingState(CallingState.JOINED);
    const warn = vi.spyOn(call['logger'], 'warn');
    call.setTranscodeModeEnabled(false);
    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining('applies at the next join()'),
    );

    // a rejoin of this call still asks for the mode it joined with
    const requests = failRequests(call);
    call['reconnectStrategy'] = WebsocketReconnectStrategy.REJOIN;
    await call.doJoinRequest(call['joinCallData']).catch(() => {});
    expect(requests.joinRequest()).toMatchObject({ transcode: true });
    requests.restore();

    // the next join() takes the new value
    call['reconnectStrategy'] = WebsocketReconnectStrategy.UNSPECIFIED;
    call.state.setCallingState(CallingState.LEFT);
    expect((await joinRequestOf(call))?.transcode).toBe(false);
  });
});
