import React from 'react';
import { cleanupAsync, renderAsync } from '@testing-library/react-native';
import { HostAudioRouteButton } from '../src/components/LiveStream/HostAudioRouteButton';

let mockCallingState: string;

// This app-level test runs before SDK builds in CI. Mock only the SDK API it uses.
jest.mock(
  '@stream-io/video-react-native-sdk',
  () => ({
    CallingState: { JOINED: 'joined' },
    CallControlsButton: jest.requireActual('react-native').View,
    useCallCallingState: () => mockCallingState,
    useTheme: () => ({ theme: { components: {}, semantics: {} } }),
  }),
  { virtual: true },
);
jest.mock(
  '@stream-io/video-react-native-sdk/src/icons',
  () => ({ IconWrapper: () => null }),
  { virtual: true },
);
jest.mock(
  '@stream-io/video-react-native-sdk/src/icons/LivestreamControls',
  () => ({ VolumeOn: () => null }),
  { virtual: true },
);
jest.mock(
  '../src/components/CallControls/MoreActionsButton/AudioRoutePickerDrawer',
  () => ({ AudioRoutePickerDrawer: () => null }),
);

afterEach(cleanupAsync);

it.each(['idle', 'joining', 'reconnecting'])(
  'hides the audio device button while the call is %s',
  async (callingState) => {
    mockCallingState = callingState;
    const view = await renderAsync(<HostAudioRouteButton />);
    expect(view.queryByTestId('host-audio-route-button')).toBeNull();
  },
);

it('shows the audio device button once the host has joined', async () => {
  mockCallingState = 'joining';
  const view = await renderAsync(<HostAudioRouteButton />);

  mockCallingState = 'joined';
  await view.rerenderAsync(<HostAudioRouteButton />);

  expect(view.getByTestId('host-audio-route-button')).toBeTruthy();
});
