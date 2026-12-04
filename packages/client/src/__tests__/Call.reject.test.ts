import '../rtc/__tests__/mocks/webrtc.mocks';

import { afterEach, expect, it, vi } from 'vitest';
import { StreamVideoClient } from '../StreamVideoClient';
import { setOSInfo } from '../helpers/client-details';
import * as platforms from '../helpers/platforms';
import { promiseWithResolvers } from '../helpers/promise';

afterEach(() => vi.restoreAllMocks());

it.each([
  { platform: 'Android React Native', native: true, os: 'android', skip: true },
  { platform: 'iOS React Native', native: true, os: 'iOS', skip: false },
  { platform: 'Android browser', native: false, os: 'android', skip: false },
])(
  'respects the connection ID wait policy on $platform',
  async ({ native, os, skip }) => {
    vi.spyOn(platforms, 'isReactNative').mockReturnValue(native);
    setOSInfo({ name: os, version: '', architecture: '' });

    const client = new StreamVideoClient('test-key');
    const { streamClient } = client;
    streamClient._setupConnectionIdPromise();
    const connectionIdWait = vi.spyOn(
      streamClient,
      'connectionIdPromise',
      'get',
    );
    const post = vi
      .spyOn(streamClient.axiosInstance, 'post')
      .mockResolvedValue({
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
    await auth;

    if (skip) {
      await reject;
      expect(connectionIdWait).not.toHaveBeenCalled();
      expect(streamClient.isConnectionIdPromisePending).toBe(true);
    } else {
      await vi.waitFor(() => expect(connectionIdWait).toHaveBeenCalled());
      expect(post).not.toHaveBeenCalled();
    }

    streamClient.resolveConnectionId?.('test-connection');
    await reject;
    expect(post).toHaveBeenCalledTimes(1);
    expect(post).toHaveBeenCalledWith(
      '/call/default/incoming/reject',
      { reason: 'decline' },
      expect.objectContaining({
        headers: expect.objectContaining({ Authorization: jwt }),
      }),
    );
  },
);
