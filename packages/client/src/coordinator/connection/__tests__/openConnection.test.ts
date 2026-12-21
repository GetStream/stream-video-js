import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { StreamClient } from '../client';
import type { VideoCoordinatorSocket } from '../socket';

const TOKEN = 'eyJhbGciOiJIUzI1NiJ9.eyJ1c2VyX2lkIjoiamFuZSJ9.sig';

describe('StreamClient.openConnection after a failed connection', () => {
  let unhandled: unknown[];
  const onUnhandled = (reason: unknown) => unhandled.push(reason);

  // Node reports a rejection as unhandled once the microtask queue drains.
  const flushUnhandled = () => new Promise((r) => setTimeout(r, 0));

  const buildClient = (options = {}) => {
    const client = new StreamClient('key', { browser: false, ...options });
    let attempt = 0;
    const failingSocket = () =>
      ({
        connect: async () => {
          throw new Error(`WS failed (attempt ${++attempt})`);
        },
        state: { getLatestValue: () => ({ kind: 'reconnecting' }) },
        on: () => () => {},
        disconnect: async () => {},
        dispose: () => {},
      }) as unknown as VideoCoordinatorSocket;
    Object.assign(client, { createSocket: failingSocket });
    return client;
  };

  beforeEach(() => {
    unhandled = [];
    process.on('unhandledRejection', onUnhandled);
  });

  afterEach(() => {
    process.off('unhandledRejection', onUnhandled);
    vi.restoreAllMocks();
  });

  it('does not leak the previous failure when connectUser is retried', async () => {
    const client = buildClient();

    for (let attempt = 1; attempt <= 3; attempt++) {
      await expect(client.connectUser({ id: 'jane' }, TOKEN)).rejects.toThrow(
        `WS failed (attempt ${attempt})`,
      );
      await flushUnhandled();
    }

    expect(unhandled).toEqual([]);
  });

  it('does not leak the previous failure when reopened after closeConnection', async () => {
    const client = buildClient({ persistUserOnConnectionFailure: true });

    await expect(client.connectUser({ id: 'jane' }, TOKEN)).rejects.toThrow(
      'WS failed (attempt 1)',
    );
    await flushUnhandled();

    await expect(client.openConnection()).rejects.toThrow(
      'WS failed (attempt 2)',
    );
    await flushUnhandled();

    expect(unhandled).toEqual([]);
  });
});
