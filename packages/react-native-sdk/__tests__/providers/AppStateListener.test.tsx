import React from 'react';
import { act, render } from '@testing-library/react-native';
import { DeviceEventEmitter, NativeModules } from 'react-native';
import { CallingState, RxUtils } from '@stream-io/video-client';
import { AppStateListener } from '../../src/providers/StreamCall/AppStateListener';
import { isInPiPMode$ } from '../../src/utils/internal/rxSubjects';

const mockUseCall = jest.fn();
jest.mock('@stream-io/video-react-bindings', () => ({
  useCall: () => mockUseCall(),
}));
// the listener reads the platform when it is imported
jest.mock('react-native/Libraries/Utilities/Platform', () => ({
  default: {
    OS: 'android',
    Version: 33,
    select: (options: any) => options.android ?? options.default,
    constants: {},
  },
}));

const PIP_CHANGE_EVENT = 'StreamVideoReactNative_PIP_CHANGE_EVENT';
const PIP_CLOSED_EVENT = 'StreamVideoReactNative_PIP_CLOSED_EVENT';

const makeCall = (callingState = CallingState.JOINED) => ({
  state: { callingState },
  leave: jest.fn().mockResolvedValue(undefined),
});

const renderWith = async (call: ReturnType<typeof makeCall>) => {
  mockUseCall.mockReturnValue(call);
  const view = render(<AppStateListener />);
  await act(async () => {});
  return view;
};

beforeEach(() => {
  NativeModules.StreamVideoReactNative = {
    addListener: jest.fn(),
    removeListeners: jest.fn(),
    isInPiPMode: jest.fn().mockResolvedValue(false),
  };
  NativeModules.StreamVideoAppLifecycle = {
    addListener: jest.fn(),
    removeListeners: jest.fn(),
    getCurrentAppState: jest.fn().mockResolvedValue('active'),
  };
});

describe('AppStateListener on Android', () => {
  it('leaves the call when the user closes the PiP window', async () => {
    const call = makeCall();
    await renderWith(call);

    act(() => DeviceEventEmitter.emit(PIP_CLOSED_EVENT, null));

    expect(call.leave).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['is still ringing', CallingState.RINGING],
    ['has not been joined', CallingState.IDLE],
    ['has already been left', CallingState.LEFT],
  ])('does not leave a call that %s', async (_, callingState) => {
    const call = makeCall(callingState);
    await renderWith(call);

    act(() => DeviceEventEmitter.emit(PIP_CLOSED_EVENT, null));

    expect(call.leave).not.toHaveBeenCalled();
  });

  it('stays in the call when the PiP window is expanded to full screen', async () => {
    const call = makeCall();
    await renderWith(call);
    act(() => DeviceEventEmitter.emit(PIP_CHANGE_EVENT, true));

    act(() => DeviceEventEmitter.emit(PIP_CHANGE_EVENT, false));

    expect(RxUtils.getCurrentValue(isInPiPMode$)).toBe(false);
    expect(call.leave).not.toHaveBeenCalled();
  });

  it('leaves the current call after the call has been replaced', async () => {
    const first = makeCall();
    const second = makeCall();
    const view = await renderWith(first);
    mockUseCall.mockReturnValue(second);
    view.rerender(<AppStateListener />);

    act(() => DeviceEventEmitter.emit(PIP_CLOSED_EVENT, null));

    expect(first.leave).not.toHaveBeenCalled();
    expect(second.leave).toHaveBeenCalledTimes(1);
  });
});
