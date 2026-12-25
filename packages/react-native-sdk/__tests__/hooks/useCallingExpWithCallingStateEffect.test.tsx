import React from 'react';
import { act, render } from '@testing-library/react-native';
import { Call, CallingState } from '@stream-io/video-client';
import { StreamCallProvider } from '@stream-io/video-react-bindings';
import { useCallingExpWithCallingStateEffect } from '../../src/hooks/push/useCallingExpWithCallingStateEffect';
import { iosJoins } from '../../src/utils/internal/callingx/callingx';
import { getCallingxLibIfAvailable } from '../../src/utils/push/libs/callingx';
import { mockCall } from '../mocks/call';
import { mockClientWithUser } from '../mocks/client';

jest.mock('../../src/utils/push/libs/callingx', () => {
  const callingx = {
    isSetup: true,
    isCallTracked: () => true,
    registerIOSCall: jest.fn(),
    endCallWithReason: jest.fn(),
    updateDisplay: jest.fn(),
    setMutedCall: jest.fn(),
    addEventListener: () => ({ remove: jest.fn() }),
  };
  return { getCallingxLibIfAvailable: () => callingx };
});

const CallEffects = () => {
  useCallingExpWithCallingStateEffect();
  return null;
};

const withCall = (call: Call) => (
  <StreamCallProvider call={call}>
    <CallEffects />
  </StreamCallProvider>
);

it('keeps a replacement with the same cid active until its own unmount', () => {
  const original = mockCall(mockClientWithUser());
  const replacement = mockCall(mockClientWithUser());
  expect(replacement.cid).toBe(original.cid);
  original.state.setCallingState(CallingState.JOINED);
  const { rerender, unmount } = render(withCall(original));

  // The first call left before React ran its cleanup. The cid now belongs to the replacement.
  act(() => original.state.setCallingState(CallingState.LEFT));
  const end = jest.fn();
  replacement.state.setCallingState(CallingState.JOINED);
  iosJoins.set(replacement, { end });
  rerender(withCall(replacement));
  expect(getCallingxLibIfAvailable()?.endCallWithReason).not.toHaveBeenCalled();
  expect(end).not.toHaveBeenCalled();

  unmount();
  expect(end.mock.calls).toEqual([['local']]);
});
