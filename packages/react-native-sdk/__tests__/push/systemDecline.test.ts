import { Platform } from 'react-native';
import { CallingState } from '@stream-io/video-client';
import { setupCallingExpEvents } from '../../src/utils/push/setupCallingExpEvents';

const mockGetInitialEvents = jest.fn();
jest.mock('../../src/utils/push/libs/callingx', () => ({
  getCallingxLib: () => ({
    getInitialEvents: mockGetInitialEvents,
    addEventListener: jest.fn(),
    fulfillEndCallAction: jest.fn(),
  }),
}));
jest.mock('../../src/utils/push/internal/android', () => ({}));

afterEach(() => jest.restoreAllMocks());

it.each([
  ['android', 'sys', 'rejected', true],
  ['ios', 'sys', 'rejected', false],
  ['android', 'sys', 'local', false],
  ['android', 'app', 'rejected', undefined],
] as const)(
  'routes a %s / %s / %s end event',
  async (os, source, cause, skip) => {
    jest.replaceProperty(Platform, 'OS', os);
    const call = {
      cid: 'default:incoming',
      currentUserId: 'receiver',
      state: {
        callingState: CallingState.RINGING,
        members: [{ user_id: 'receiver' }],
      },
      leave: jest.fn().mockResolvedValue(undefined),
    };
    mockGetInitialEvents.mockReturnValue([
      { eventName: 'endCall', params: { callId: call.cid, source, cause } },
    ]);

    setupCallingExpEvents({
      [os]: { pushProviderName: 'test' },
      createStreamVideoClient: jest
        .fn()
        .mockResolvedValue({ state: { calls: [call] } }),
    });
    await new Promise<void>((resolve) => setImmediate(resolve));

    if (skip === undefined) expect(call.leave).not.toHaveBeenCalled();
    else
      expect(call.leave).toHaveBeenCalledWith({
        reject: true,
        reason: 'decline',
        skipConnectionIdWait: skip,
      });
  },
);
