import '../rtc/__tests__/mocks/webrtc.mocks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StreamVideoClient } from '../StreamVideoClient';
import { CallingState } from '../store';

const fakeCall = (
  client: StreamVideoClient,
  cid: string,
  callingState: CallingState,
) => {
  const [type, id] = cid.split(':');
  const call = client.call(type, id);
  call.state.setCallingState(callingState);
  vi.spyOn(call, 'leave').mockResolvedValue(undefined);
  client.state.registerCall(call);
  return call;
};

describe('disconnectUser leaves calls', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('bounds native termination and releases the connection queue on timeout', async () => {
    vi.useFakeTimers();
    const client = new StreamVideoClient('abc');
    // @ts-expect-error faking the minimum the guard needs
    client.streamClient.user = { id: 'jane' };
    client.state.setConnectedUser({ id: 'jane' } as never);
    let rejectTermination!: (error: Error) => void;
    const terminateClient = vi.fn(
      () =>
        new Promise<void>((_, reject) => {
          rejectTermination = reject;
        }),
    );
    vi.stubGlobal('streamRNVideoSDK', { callingX: { terminateClient } });
    const disconnect = vi
      .spyOn(client.streamClient, 'disconnectUser')
      .mockImplementation(async () => {
        delete client.streamClient.user;
      });
    const logError = vi
      .spyOn(client.logger, 'error')
      .mockImplementation(() => {});
    const completed = vi.fn();
    const pending = client.disconnectUser().then(completed);
    const queued = client.disconnectUser();

    await vi.advanceTimersByTimeAsync(2_000);
    expect(terminateClient).toHaveBeenCalledOnce();
    expect(completed).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(299);
    expect(completed).not.toHaveBeenCalled();

    await vi.advanceTimersByTimeAsync(1);
    await expect(pending).resolves.toBeUndefined();
    await expect(queued).resolves.toBeUndefined();
    expect(completed).toHaveBeenCalledOnce();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(client.state.connectedUser).toBeUndefined();
    expect(logError).toHaveBeenCalledWith(
      'Failed to terminate the native calling client',
      expect.any(Error),
    );
    expect(vi.getTimerCount()).toBe(0);

    // A late native rejection must remain handled after the timeout wins.
    rejectTermination(new Error('late native failure'));
    await vi.advanceTimersByTimeAsync(0);
    expect(logError).toHaveBeenCalledTimes(1);
  });

  it('closes the connection before native termination and awaits its completion', async () => {
    const client = new StreamVideoClient('abc');
    const order: string[] = [];
    const active = fakeCall(client, 'default:active', CallingState.JOINED);
    vi.mocked(active.leave).mockImplementation(async () => {
      order.push('leave');
    });
    // @ts-expect-error faking the minimum the guard needs
    client.streamClient.user = { id: 'jane' };
    client.state.setConnectedUser({ id: 'jane' } as never);
    let finish!: () => void;
    const terminateClient = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          order.push('terminate');
          finish = resolve;
        }),
    );
    vi.stubGlobal('streamRNVideoSDK', { callingX: { terminateClient } });
    const disconnect = vi
      .spyOn(client.streamClient, 'disconnectUser')
      .mockImplementation(async () => {
        delete client.streamClient.user;
        order.push('disconnect');
      });
    const completed = vi.fn();
    const pending = client.disconnectUser().then(completed);
    await vi.waitFor(() => expect(terminateClient).toHaveBeenCalledTimes(1));
    try {
      expect(disconnect).toHaveBeenCalledOnce();
      expect(order).toEqual(['leave', 'disconnect', 'terminate']);
      expect(client.state.connectedUser).toBeUndefined();
      expect(completed).not.toHaveBeenCalled();
    } finally {
      finish();
      await pending;
    }
    expect(completed).toHaveBeenCalledOnce();
    await client.disconnectUser();
    expect(terminateClient).toHaveBeenCalledTimes(1);
  });

  it('still disconnects and clears state if native termination rejects', async () => {
    const client = new StreamVideoClient('abc');
    // @ts-expect-error faking the minimum the guard needs
    client.streamClient.user = { id: 'jane' };
    client.state.setConnectedUser({ id: 'jane' } as never);
    vi.stubGlobal('streamRNVideoSDK', {
      callingX: {
        terminateClient: vi.fn().mockRejectedValue(new Error('native failure')),
      },
    });
    const disconnect = vi
      .spyOn(client.streamClient, 'disconnectUser')
      .mockResolvedValue(undefined as never);
    await expect(client.disconnectUser()).resolves.toBeUndefined();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(client.state.connectedUser).toBeUndefined();
  });
  it('leaves non-LEFT calls, before closing the connection', async () => {
    const client = new StreamVideoClient('abc');
    const order: string[] = [];

    const active = fakeCall(client, 'default:active', CallingState.JOINED);
    const left = fakeCall(client, 'default:left', CallingState.LEFT);
    vi.mocked(active.leave).mockImplementation(async () => {
      order.push('leave:active');
    });
    vi.mocked(left.leave).mockImplementation(async () => {
      order.push('leave:left');
    });

    // @ts-expect-error faking the minimum the guard needs
    client.streamClient.user = { id: 'jane' };
    vi.spyOn(client.streamClient, 'disconnectUser').mockImplementation(
      async () => {
        order.push('ws:close');
      },
    );

    await client.disconnectUser();

    expect(active.leave).toHaveBeenCalledWith({
      message: 'client.disconnectUser() called',
    });
    expect(left.leave).not.toHaveBeenCalled();
    expect(order).toEqual(['leave:active', 'ws:close']);
    expect(client.state.connectedUser).toBeUndefined();
  });

  it('a failing leave does not block the disconnect', async () => {
    const client = new StreamVideoClient('abc');
    const boom = fakeCall(client, 'default:boom', CallingState.JOINED);
    vi.mocked(boom.leave).mockRejectedValue(new Error('nope'));

    // @ts-expect-error faking the minimum the guard needs
    client.streamClient.user = { id: 'jane' };
    vi.spyOn(client.streamClient, 'disconnectUser').mockResolvedValue(
      undefined as never,
    );

    await expect(client.disconnectUser()).resolves.toBeUndefined();
    expect(boom.leave).toHaveBeenCalled();
    expect(client.state.getAllCalls()).toEqual([]);
    await expect(boom.get()).rejects.toThrow('disposed');
  });
});
