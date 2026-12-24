import React, { type PropsWithChildren } from 'react';
import { Platform } from 'react-native';
import { act, renderHook } from '@testing-library/react-native';
import { CallingState } from '@stream-io/video-client';
import { StreamCallProvider } from '@stream-io/video-react-bindings';
import NativeStreamVideoReactNative from '../../src/native/NativeStreamVideoReactNative';
import { useEndCallOnPiPCloseEffect } from '../../src/hooks/useEndCallOnPiPCloseEffect';
import { getCallingxLibIfAvailable } from '../../src/utils/push/libs/callingx';
import { mockClientWithUser } from '../mocks/client';
import { mockCall } from '../mocks/call';

jest.mock('../../src/utils/push/libs/callingx', () => ({
  getCallingxLibIfAvailable: jest.fn(),
}));

const setCallToEndOnPipClose = jest.mocked(
  NativeStreamVideoReactNative.setCallToEndOnPipClose,
);

const setup = () => {
  const call = mockCall(mockClientWithUser());
  call.state.setCallingState(CallingState.JOINED);
  const wrapper = ({ children }: PropsWithChildren) => (
    <StreamCallProvider call={call}>{children}</StreamCallProvider>
  );
  return {
    call,
    ...renderHook(() => useEndCallOnPiPCloseEffect(), { wrapper }),
  };
};

describe('ending the call when the user closes the PiP window', () => {
  const originalOS = Platform.OS;

  beforeEach(() => {
    Platform.OS = 'android';
    setCallToEndOnPipClose.mockClear();
    jest
      .mocked(getCallingxLibIfAvailable)
      .mockReturnValue({ isSetup: true } as ReturnType<
        typeof getCallingxLibIfAvailable
      >);
  });

  afterEach(() => {
    Platform.OS = originalOS;
  });

  it('tells Android which call to end', () => {
    const { call } = setup();
    expect(setCallToEndOnPipClose.mock.calls).toEqual([[call.cid]]);
  });

  it('tells Android to end no call after the user has left', () => {
    const { call } = setup();
    act(() => call.state.setCallingState(CallingState.LEFT));
    expect(setCallToEndOnPipClose).toHaveBeenLastCalledWith(null);
  });

  it('tells Android to end no call after the call screen is gone', () => {
    const { unmount } = setup();
    unmount();
    expect(setCallToEndOnPipClose).toHaveBeenLastCalledWith(null);
  });

  it('does nothing when the app has not set up the calling package', () => {
    jest.mocked(getCallingxLibIfAvailable).mockReturnValue(undefined);
    setup();
    expect(setCallToEndOnPipClose).not.toHaveBeenCalled();
  });

  it('does nothing on iOS', () => {
    Platform.OS = 'ios';
    setup();
    expect(setCallToEndOnPipClose).not.toHaveBeenCalled();
  });
});
