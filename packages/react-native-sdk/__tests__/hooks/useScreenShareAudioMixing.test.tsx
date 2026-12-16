import type { PropsWithChildren } from 'react';
import { act, renderHook } from '@testing-library/react-native';
import { SfuModels } from '@stream-io/video-client';
import { StreamCallProvider } from '@stream-io/video-react-bindings';
import { useScreenShareAudioMixing } from '../../src/hooks/useScreenShareAudioMixing';
import NativeStreamVideoReactNative from '../../src/native/NativeStreamVideoReactNative';
import { mockCall } from '../mocks/call';
import { mockClientWithUser } from '../mocks/client';
import mockParticipant from '../mocks/participant';

const mockNoiseCancellation = {
  isEnabled: jest.fn(),
  disable: jest.fn(),
  enable: jest.fn(),
};

jest.mock('../../src/providers/NoiseCancellation/lib', () => ({
  NoiseCancellationWrapper: {
    getInstance: () => mockNoiseCancellation,
  },
}));

const start = jest.mocked(
  NativeStreamVideoReactNative.startScreenShareAudioMixing,
);
const stop = jest.mocked(
  NativeStreamVideoReactNative.stopScreenShareAudioMixing,
);

beforeEach(() => {
  start.mockReset();
  stop.mockReset();
  mockNoiseCancellation.isEnabled.mockReset();
  mockNoiseCancellation.disable.mockReset();
  mockNoiseCancellation.enable.mockReset();
  start.mockResolvedValue(undefined);
  stop.mockResolvedValue(undefined);
  mockNoiseCancellation.isEnabled.mockResolvedValue(false);
});

const renderMixer = async () => {
  const call = mockCall(mockClientWithUser());
  await call.screenShare.disableScreenShareAudio();
  const setScreenPublished = (published: boolean) => {
    call.state.setParticipants([
      mockParticipant({
        isLocalParticipant: true,
        publishedTracks: published ? [SfuModels.TrackType.SCREEN_SHARE] : [],
      }),
    ]);
  };
  const wrapper = ({ children }: PropsWithChildren) => (
    <StreamCallProvider call={call}>{children}</StreamCallProvider>
  );
  const { unmount } = renderHook(useScreenShareAudioMixing, { wrapper });
  return {
    setScreenPublished: (published: boolean) =>
      act(async () => setScreenPublished(published)),
    enableAudio: () =>
      act(async () => call.screenShare.enableScreenShareAudio()),
    disableAudio: () =>
      act(async () => call.screenShare.disableScreenShareAudio()),
    unmount: () => act(async () => unmount()),
  };
};

const delayNextStart = () => {
  let complete = () => {};
  const pendingStart = new Promise<void>((resolve) => {
    complete = resolve;
  });
  start.mockReturnValueOnce(pendingStart);
  return () => act(async () => complete());
};

it('mixes audio only while the local screen is published and audio is enabled', async () => {
  const mixer = await renderMixer();

  await mixer.enableAudio();
  expect(start).not.toHaveBeenCalled();

  await mixer.disableAudio();
  await mixer.setScreenPublished(true);
  expect(start).not.toHaveBeenCalled();

  await mixer.enableAudio();
  expect(start).toHaveBeenCalledTimes(1);
  expect(stop).not.toHaveBeenCalled();

  await mixer.disableAudio();
  expect(stop).toHaveBeenCalledTimes(1);

  await mixer.enableAudio();
  expect(start).toHaveBeenCalledTimes(2);

  await mixer.setScreenPublished(false);
  expect(stop).toHaveBeenCalledTimes(2);
});

it.each<
  [string, (mixer: Awaited<ReturnType<typeof renderMixer>>) => Promise<void>]
>([
  ['screen share stops', (mixer) => mixer.setScreenPublished(false)],
  ['audio is disabled', (mixer) => mixer.disableAudio()],
  ['the hook unmounts', (mixer) => mixer.unmount()],
])('cleans up a delayed start when %s', async (_, cancel) => {
  const completeStart = delayNextStart();
  mockNoiseCancellation.isEnabled.mockResolvedValue(true);
  const mixer = await renderMixer();
  await mixer.setScreenPublished(true);
  await mixer.enableAudio();
  expect(start).toHaveBeenCalledTimes(1);
  expect(mockNoiseCancellation.disable).toHaveBeenCalledTimes(1);

  await cancel(mixer);
  expect(mockNoiseCancellation.enable).not.toHaveBeenCalled();
  await completeStart();

  expect(stop).toHaveBeenCalledTimes(1);
  expect(mockNoiseCancellation.enable).toHaveBeenCalledTimes(1);
});

it('finishes cleanup before restarting after rapid re-enable', async () => {
  const completeStart = delayNextStart();
  const operations: string[] = [];
  mockNoiseCancellation.isEnabled.mockResolvedValue(true);
  mockNoiseCancellation.disable.mockImplementation(async () => {
    operations.push('disable noise cancellation');
  });
  mockNoiseCancellation.enable.mockImplementation(async () => {
    operations.push('restore noise cancellation');
  });
  start.mockImplementation(async () => {
    operations.push('start new mixer');
  });
  stop.mockImplementation(async () => {
    operations.push('stop mixer');
  });

  const mixer = await renderMixer();
  await mixer.setScreenPublished(true);
  await mixer.enableAudio();
  await mixer.disableAudio();
  await mixer.enableAudio();
  expect(start).toHaveBeenCalledTimes(1);

  await completeStart();
  expect(operations).toEqual([
    'disable noise cancellation',
    'stop mixer',
    'restore noise cancellation',
    'disable noise cancellation',
    'start new mixer',
  ]);

  await mixer.disableAudio();
  expect(operations.slice(-2)).toEqual([
    'stop mixer',
    'restore noise cancellation',
  ]);
});

it('keeps the new mixer active when the previous hook unmounts', async () => {
  const completeStart = delayNextStart();
  const first = await renderMixer();
  await first.setScreenPublished(true);
  await first.enableAudio();

  const second = await renderMixer();
  await second.setScreenPublished(true);
  await second.enableAudio();
  expect(start).toHaveBeenCalledTimes(1);

  await completeStart();
  expect(start).toHaveBeenCalledTimes(2);
  expect(stop).toHaveBeenCalledTimes(1);

  await first.unmount();
  expect(stop).toHaveBeenCalledTimes(1);

  await second.unmount();
  expect(stop).toHaveBeenCalledTimes(2);
});
