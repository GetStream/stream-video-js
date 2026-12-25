import type { PropsWithChildren } from 'react';
import { act, renderHook } from '@testing-library/react-native';
import type { Call, CallSettingsResponse } from '@stream-io/video-client';
import { OwnCapability } from '@stream-io/video-client';
import { StreamCallProvider } from '@stream-io/video-react-bindings';
import { useRequestPermission } from '../../src';
import { mockClientWithUser } from '../mocks/client';
import { mockCall } from '../mocks/call';

const withAccessRequests = (call: Call, enabled: boolean) => {
  call.permissionsContext.setCallSettings({
    audio: { access_request_enabled: enabled },
    video: { access_request_enabled: enabled },
    screensharing: { access_request_enabled: enabled },
  } as CallSettingsResponse);
};

const setup = (accessRequestEnabled: boolean) => {
  const call = mockCall(mockClientWithUser());
  withAccessRequests(call, accessRequestEnabled);
  const requestPermissions = jest
    .spyOn(call, 'requestPermissions')
    .mockResolvedValue({} as Awaited<ReturnType<Call['requestPermissions']>>);
  const wrapper = ({ children }: PropsWithChildren) => (
    <StreamCallProvider call={call}>{children}</StreamCallProvider>
  );
  const hook = renderHook(
    () => useRequestPermission(OwnCapability.SEND_AUDIO),
    { wrapper },
  );
  return { call, requestPermissions, ...hook };
};

describe('useRequestPermission', () => {
  it('does not send a request when the call type disallows it', async () => {
    const { result, requestPermissions } = setup(false);

    expect(result.current.canRequestPermission).toBe(false);
    await act(async () => {
      await expect(result.current.requestPermission()).resolves.toBe(false);
    });
    expect(requestPermissions).not.toHaveBeenCalled();
    expect(result.current.isAwaitingPermission).toBe(false);
  });

  it('requests the permission and waits until it is granted', async () => {
    const { call, result, requestPermissions } = setup(true);

    expect(result.current.canRequestPermission).toBe(true);
    expect(result.current.hasPermission).toBe(false);

    await act(async () => {
      await result.current.requestPermission();
    });
    expect(requestPermissions).toHaveBeenCalledWith({
      permissions: [OwnCapability.SEND_AUDIO],
    });
    expect(result.current.isAwaitingPermission).toBe(true);

    act(() => {
      call.state.setOwnCapabilities([OwnCapability.SEND_AUDIO]);
    });
    expect(result.current.hasPermission).toBe(true);
    expect(result.current.isAwaitingPermission).toBe(false);
  });

  it('stops waiting when the request fails', async () => {
    const { result, requestPermissions } = setup(true);
    requestPermissions.mockRejectedValueOnce(new Error('boom'));

    await act(async () => {
      await expect(result.current.requestPermission()).rejects.toThrow(
        'requestPermission failed',
      );
    });
    expect(result.current.isAwaitingPermission).toBe(false);
  });
});
