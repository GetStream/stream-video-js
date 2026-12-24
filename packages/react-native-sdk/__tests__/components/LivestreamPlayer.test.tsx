import React from 'react';
import { Text } from 'react-native';
import { act, render, waitFor } from '@testing-library/react-native';
import { Call, CallingState, StreamVideoClient } from '@stream-io/video-client';
import { useCall } from '@stream-io/video-react-bindings';
import { StreamVideo } from '../../src/providers/StreamVideo';
import { LivestreamPlayer } from '../../src/components/Livestream/LivestreamPlayer/LivestreamPlayer';
import { mockClientWithUser } from '../mocks/client';

// The player is what is under test: the provider it wraps its content in
// only has to hand the call down, without its native side effects.
jest.mock('../../src/providers/StreamCall', () => {
  const { StreamCallProvider } = require('@stream-io/video-react-bindings');
  return {
    StreamCall: ({ call, children }: any) => (
      <StreamCallProvider call={call}>{children}</StreamCallProvider>
    ),
  };
});

describe('LivestreamPlayer', () => {
  let client: StreamVideoClient;
  let shownCall: Call | undefined;

  // stands in for the viewer UI: it only records the call it is given
  const Viewer = () => {
    shownCall = useCall();
    return <Text>viewer</Text>;
  };

  const renderPlayer = (callId = 'live-1') =>
    render(
      <StreamVideo client={client} language={'en'}>
        <LivestreamPlayer
          callType="livestream"
          callId={callId}
          ViewerLivestream={Viewer}
        />
      </StreamVideo>,
    );

  beforeEach(() => {
    client = mockClientWithUser({ id: 'test-user-id' });
    shownCall = undefined;
  });

  it('shows the call of the client, and asks to keep following it after a leave', async () => {
    const callSpy = jest.spyOn(client, 'call');
    renderPlayer();
    await waitFor(() => expect(shownCall).toBeDefined());

    expect(callSpy).toHaveBeenCalledWith('livestream', 'live-1', {
      watchAfterLeave: true,
    });
    // everyone who asks for this call while it is in use gets the same one
    expect(client.call('livestream', 'live-1')).toBe(shownCall);
  });

  it('stops watching and leaves the call when it unmounts', async () => {
    const { unmount } = renderPlayer();
    await waitFor(() => expect(shownCall).toBeDefined());
    const call = shownCall!;
    const stopWatching = jest.spyOn(call, 'stopWatching');
    const leave = jest.spyOn(call, 'leave').mockResolvedValue(undefined);

    unmount();

    expect(stopWatching).toHaveBeenCalled();
    expect(leave).toHaveBeenCalled();
  });

  it('only stops watching a call that was already left', async () => {
    const { unmount } = renderPlayer();
    await waitFor(() => expect(shownCall).toBeDefined());
    const call = shownCall!;
    const stopWatching = jest.spyOn(call, 'stopWatching');
    const leave = jest.spyOn(call, 'leave').mockResolvedValue(undefined);
    // e.g. the livestream ended and the viewer was taken out of the call
    act(() => call.state.setCallingState(CallingState.LEFT));

    unmount();

    expect(stopWatching).toHaveBeenCalled();
    expect(leave).not.toHaveBeenCalled();
  });

  it('gets a new call when it is mounted again for the same livestream', async () => {
    const first = renderPlayer();
    await waitFor(() => expect(shownCall).toBeDefined());
    const firstCall = shownCall!;

    first.unmount();
    shownCall = undefined;
    renderPlayer();
    await waitFor(() => expect(shownCall).toBeDefined());

    // not the call that is being left
    expect(shownCall).not.toBe(firstCall);
    expect(shownCall!.state.callingState).toBe(CallingState.IDLE);
    await waitFor(() =>
      expect(firstCall.state.callingState).toBe(CallingState.LEFT),
    );
  });

  it('gets another call when the livestream changes', async () => {
    const view = renderPlayer('live-1');
    await waitFor(() => expect(shownCall).toBeDefined());
    const firstCall = shownCall!;

    view.rerender(
      <StreamVideo client={client} language={'en'}>
        <LivestreamPlayer
          callType="livestream"
          callId="live-2"
          ViewerLivestream={Viewer}
        />
      </StreamVideo>,
    );
    await waitFor(() => expect(shownCall?.id).toBe('live-2'));

    expect(shownCall).not.toBe(firstCall);
    await waitFor(() =>
      expect(firstCall.state.callingState).toBe(CallingState.LEFT),
    );
  });
});
