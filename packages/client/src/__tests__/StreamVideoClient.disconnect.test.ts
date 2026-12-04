import '../rtc/__tests__/mocks/webrtc.mocks';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { StreamVideoClient } from '../StreamVideoClient';
import { CallingState, StreamVideoWriteableStateStore } from '../store';
import { fromPartial } from '@total-typescript/shoehorn';

describe('disconnectUser with a native calling client', () => {
  const connectedClient = () => {
    const client = new StreamVideoClient('abc');
    client.streamClient.user = { id: 'jane' };
    client['writeableStateStore'].setConnectedUser(fromPartial({ id: 'jane' }));
    return client;
  };

  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it('bounds native termination and releases the connection queue on timeout', async () => {
    vi.useFakeTimers();
    const client = connectedClient();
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

  it('awaits active calls before disconnecting and terminating native resources', async () => {
    const client = connectedClient();
    const order: string[] = [];
    let finishLeave!: () => void;
    const leave = vi.fn(
      () =>
        new Promise<void>((resolve) => {
          finishLeave = () => {
            order.push('leave');
            resolve();
          };
        }),
    );
    const left = vi.fn();
    client['writeableStateStore'].setCalls([
      fromPartial({
        cid: 'default:active',
        state: { callingState: CallingState.JOINED },
        leave,
      }),
      fromPartial({
        cid: 'default:left',
        state: { callingState: CallingState.LEFT },
        leave: left,
      }),
    ]);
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
    await vi.waitFor(() => expect(leave).toHaveBeenCalledOnce());
    expect(disconnect).not.toHaveBeenCalled();
    expect(terminateClient).not.toHaveBeenCalled();
    finishLeave();
    await vi.waitFor(() => expect(terminateClient).toHaveBeenCalledTimes(1));
    try {
      expect(disconnect).toHaveBeenCalledOnce();
      expect(order).toEqual(['leave', 'disconnect', 'terminate']);
      expect(leave).toHaveBeenCalledOnce();
      expect(left).not.toHaveBeenCalled();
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

  it('continues disconnecting after a failed leave without retrying it', async () => {
    const client = connectedClient();
    const leave = vi.fn().mockRejectedValue(new Error('leave failed'));
    client['writeableStateStore'].setCalls([
      fromPartial({
        cid: 'default:active',
        state: { callingState: CallingState.JOINED },
        leave,
      }),
    ]);
    const disconnect = vi
      .spyOn(client.streamClient, 'disconnectUser')
      .mockResolvedValue(undefined);
    await client.disconnectUser();
    expect(leave).toHaveBeenCalledOnce();
    expect(disconnect).toHaveBeenCalledOnce();
  });

  it('keeps standalone store cleanup when the connected user clears', () => {
    const store = new StreamVideoWriteableStateStore();
    store.setConnectedUser(fromPartial({ id: 'jane' }));
    const leave = vi.fn().mockResolvedValue(undefined);
    store.setCalls([
      fromPartial({
        cid: 'default:active',
        state: { callingState: CallingState.JOINED },
        leave,
      }),
    ]);
    store.setConnectedUser(undefined);
    expect(leave).toHaveBeenCalledWith({
      message: 'client.disconnectUser() called',
    });
  });

  it('still disconnects and clears state if native termination rejects', async () => {
    const client = connectedClient();
    vi.stubGlobal('streamRNVideoSDK', {
      callingX: {
        terminateClient: vi.fn().mockRejectedValue(new Error('native failure')),
      },
    });
    const disconnect = vi
      .spyOn(client.streamClient, 'disconnectUser')
      .mockResolvedValue(undefined);
    await expect(client.disconnectUser()).resolves.toBeUndefined();
    expect(disconnect).toHaveBeenCalledOnce();
    expect(client.state.connectedUser).toBeUndefined();
  });
});
