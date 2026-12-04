import '../rtc/__tests__/mocks/webrtc.mocks';

import { expect, it, vi } from 'vitest';
import { StreamVideoClient } from '../StreamVideoClient';
import { promiseWithResolvers } from '../helpers/promise';

it('sends an authenticated reject before the WebSocket connects', async () => {
  const client = new StreamVideoClient('test-key');
  const { streamClient } = client;
  streamClient._setupConnectionIdPromise();
  const post = vi.spyOn(streamClient.axiosInstance, 'post').mockResolvedValue({
    data: {},
  });
  const token = promiseWithResolvers<string>();
  const auth = streamClient.tokenManager.setTokenOrProvider(
    () => token.promise,
    { id: 'test-user' },
    false,
  );
  const tokenReady = vi.spyOn(streamClient.tokenManager, 'tokenReady');

  const reject = client.call('default', 'incoming').reject('decline');
  await vi.waitFor(() => expect(tokenReady).toHaveBeenCalled());
  expect(post).not.toHaveBeenCalled();
  const jwt = `header.${btoa(JSON.stringify({ user_id: 'test-user' }))}.test`;
  token.resolve(jwt);
  await Promise.all([auth, reject]);

  expect(post).toHaveBeenCalledWith(
    '/call/default/incoming/reject',
    { reason: 'decline' },
    expect.objectContaining({
      headers: expect.objectContaining({ Authorization: jwt }),
    }),
  );
  expect(streamClient.isConnectionIdPromisePending).toBe(true);
});
