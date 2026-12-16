import type { PropsWithChildren } from 'react';
import { act, renderHook } from '@testing-library/react-native';
import { SfuModels } from '@stream-io/video-client';
import { StreamCallProvider } from '@stream-io/video-react-bindings';
import { useScreenShareAudioMixing } from '../../src/hooks/useScreenShareAudioMixing';
import NativeStreamVideoReactNative from '../../src/native/NativeStreamVideoReactNative';
import { mockCall } from '../mocks/call';
import { mockClientWithUser } from '../mocks/client';
import mockParticipant from '../mocks/participant';

jest.mock('../../src/providers/NoiseCancellation/lib', () => ({
  NoiseCancellationWrapper: {
    getInstance: () => ({ isEnabled: async () => false }),
  },
}));

it('mixes audio only while the local screen is published and audio is enabled', async () => {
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
  const start = jest.mocked(
    NativeStreamVideoReactNative.startScreenShareAudioMixing,
  );
  const stop = jest.mocked(
    NativeStreamVideoReactNative.stopScreenShareAudioMixing,
  );
  const wrapper = ({ children }: PropsWithChildren) => (
    <StreamCallProvider call={call}>{children}</StreamCallProvider>
  );
  renderHook(useScreenShareAudioMixing, { wrapper });

  await act(async () => call.screenShare.enableScreenShareAudio());
  expect(start).not.toHaveBeenCalled();

  await act(async () => call.screenShare.disableScreenShareAudio());
  await act(async () => setScreenPublished(true));
  expect(start).not.toHaveBeenCalled();

  await act(async () => call.screenShare.enableScreenShareAudio());
  expect(start).toHaveBeenCalledTimes(1);
  expect(stop).not.toHaveBeenCalled();

  await act(async () => call.screenShare.disableScreenShareAudio());
  expect(stop).toHaveBeenCalledTimes(1);

  await act(async () => call.screenShare.enableScreenShareAudio());
  expect(start).toHaveBeenCalledTimes(2);

  await act(async () => setScreenPublished(false));
  expect(stop).toHaveBeenCalledTimes(2);
});
