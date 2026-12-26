import { afterEach, describe, expect, it, vi } from 'vitest';
import { CoordinatorSocketError } from '@stream-io/ws';
import { StreamVideoClient } from '../StreamVideoClient';
import { toConnectionError } from '../coordinator/connection/socket';

describe('StreamVideoClient.connectUser retries', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  const setup = (failure: Error) => {
    vi.useFakeTimers();
    const onConnectUserError = vi.fn();
    const client = new StreamVideoClient('key', {
      browser: true,
      maxConnectUserRetries: 5,
      onConnectUserError,
    });
    vi.spyOn(client.streamClient.logger, 'warn').mockImplementation(() => {});
    const connectUser = vi.fn().mockRejectedValue(failure);
    client.streamClient.connectUser = connectUser;
    const connected = client
      .connectUser({ id: 'jane' }, 'token')
      .catch((err: Error) => err);
    return { connectUser, connected, onConnectUserError };
  };

  it('stops retrying once the socket gave up for good', async () => {
    const refused = new CoordinatorSocketError('refused', 'token expired', {
      code: 40,
      statusCode: 401,
    });
    const { connectUser, connected, onConnectUserError } = setup(
      toConnectionError(refused, true),
    );
    await vi.runAllTimersAsync();

    expect(await connected).toBeInstanceOf(Error);
    expect(connectUser).toHaveBeenCalledTimes(1);
    expect(onConnectUserError).toHaveBeenCalledTimes(1);
  });

  it.each([
    [4, 400, 'error reading websocket frame header'],
    [41, 401, 'JWTAuth error: token not valid yet (nbf)'],
    [42, 401, 'JWTAuth error: token used before issue at (iat)'],
  ])(
    'keeps retrying a refusal with code %i that another attempt may pass',
    async (code, statusCode, message) => {
      const refused = new CoordinatorSocketError('refused', message, {
        code,
        statusCode,
      });
      const { connectUser, connected } = setup(
        toConnectionError(refused, true),
      );
      await vi.runAllTimersAsync();

      expect(await connected).toBeInstanceOf(Error);
      expect(connectUser).toHaveBeenCalledTimes(5);
    },
  );

  it('keeps retrying a failure that may pass', async () => {
    const timeout = new CoordinatorSocketError('handshake-timeout', 'late');
    const { connectUser, connected } = setup(toConnectionError(timeout));
    await vi.runAllTimersAsync();

    expect(await connected).toBeInstanceOf(Error);
    expect(connectUser).toHaveBeenCalledTimes(5);
  });
});
