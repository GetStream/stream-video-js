import '../rtc/__tests__/mocks/webrtc.mocks';

import { expect, it, vi } from 'vitest';
import { StreamVideoClient } from '../StreamVideoClient';
import { promiseWithResolvers } from '../helpers/promise';
import { CallingState } from '../store';

it('waits for authentication and skips the connection ID wait only for the opted-in decline', async () => {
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

  const reject = client.call('default', 'direct').reject('decline');
  const inApp = client.call('default', 'in-app');
  const system = client.call('default', 'system');
  inApp.state.setCallingState(CallingState.RINGING);
  system.state.setCallingState(CallingState.RINGING);
  const inAppLeave = inApp.leave({ reject: true, reason: 'decline' });
  const systemLeave = system.leave({
    reject: true,
    reason: 'decline',
    skipConnectionIdWait: true,
  });
  await vi.waitFor(() => expect(tokenReady).toHaveBeenCalledTimes(3));
  expect(post).not.toHaveBeenCalled();
  const jwt = `header.${btoa(JSON.stringify({ user_id: 'test-user' }))}.test`;
  token.resolve(jwt);
  await Promise.all([auth, inAppLeave, systemLeave]);

  expect(post).toHaveBeenCalledTimes(1);
  expect(post).toHaveBeenCalledWith(
    '/call/default/system/reject',
    { reason: 'decline' },
    expect.objectContaining({
      headers: expect.objectContaining({ Authorization: jwt }),
    }),
  );
  expect(streamClient.isConnectionIdPromisePending).toBe(true);

  streamClient.resolveConnectionId?.('test-connection');
  await reject;
  expect(post.mock.calls.map(([url]) => url).sort()).toEqual([
    '/call/default/direct/reject',
    '/call/default/in-app/reject',
    '/call/default/system/reject',
  ]);
});
