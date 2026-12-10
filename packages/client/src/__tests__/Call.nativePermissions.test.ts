import '../rtc/__tests__/mocks/webrtc.mocks';

import { expect, it, vi } from 'vitest';
import { Call } from '../Call';
import { VideoApi } from '../gen/coordinator/video/VideoApi';
import { ApiClient } from '../coordinator/connection/api-client';
import { StreamClient } from '../coordinator/connection/client';
import { ClientEventReporter } from '../reporting';
import { ClientState } from '../store';

vi.mock('../helpers/platforms', () => ({ isReactNative: () => true }));

const flush = () => new Promise((resolve) => setTimeout(resolve, 0));

it('traces the native permission state into the call tracer on React Native', async () => {
  let onForeground = () => {};
  const query = vi.fn(async (name: string) =>
    name === 'microphone' ? 'denied' : 'granted',
  );
  globalThis.streamRNVideoSDK = {
    permissions: { query },
    nativeEvents: {
      speechActivity: { subscribe: () => () => {} },
      appForeground: {
        subscribe: (cb: () => void) => {
          onForeground = cb;
          return () => {};
        },
      },
    },
  } as any;
  const streamClient = new StreamClient('abc');
  const call = new Call({
    type: 'test',
    id: 'native-permissions',
    streamClient,
    videoApi: new VideoApi(new ApiClient(streamClient)),
    clientEventReporter: new ClientEventReporter({
      streamClient,
      enabled: false,
    }),
    clientState: new ClientState(),
  });

  await call.setup();
  await flush();
  query.mockResolvedValue('granted');
  onForeground();
  await flush();

  const traces = call.tracer
    .take()
    .snapshot.filter(([tag]) => tag.endsWith('.permission'))
    .map(([tag, , data]) => [tag, data]);
  // the hardcoded behavioral 'granted' is not traced
  expect(traces).toHaveLength(3);
  expect(traces).toEqual(
    expect.arrayContaining([
      [
        'navigator.mediaDevices.camera.permission',
        { previous: undefined, state: 'granted' },
      ],
      [
        'navigator.mediaDevices.microphone.permission',
        { previous: undefined, state: 'denied' },
      ],
      [
        'navigator.mediaDevices.microphone.permission',
        { previous: 'denied', state: 'granted' },
      ],
    ]),
  );
});
