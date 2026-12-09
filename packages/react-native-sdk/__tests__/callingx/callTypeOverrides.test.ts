import { Platform } from 'react-native';
import { CallingState } from '@stream-io/video-client';

/**
 * `callTypeOverrides` decides per call type whether a call that doesn't ring
 * goes to the system call UI (Android Telecom). Every place that used to read
 * the app-wide `enableOngoingCalls` has to agree, or a call skips Telecom but
 * still waits for Telecom to keep it alive in the background.
 */

const mockTracked = new Set<string>();
const mockCallingxModule = {
  isSetup: true,
  isOngoingCallsEnabled: true,
  isCallTracked: jest.fn((cid: string) => mockTracked.has(cid)),
  displayIncomingCall: jest.fn(async (cid: string) => {
    mockTracked.add(cid);
  }),
  answerIncomingCall: jest.fn(),
  endCallWithReason: jest.fn((cid: string) => {
    mockTracked.delete(cid);
  }),
  startCall: jest.fn(async (cid: string) => {
    mockTracked.add(cid);
  }),
};

jest.mock('../../src/utils/push/libs/callingx', () => ({
  getCallingxLibIfAvailable: () => mockCallingxModule,
  getCallingxLib: () => mockCallingxModule,
}));

const {
  setCallTypeOverrides,
} = require('../../src/utils/internal/callTypeOverrides');
const {
  joinCallingxCall,
} = require('../../src/utils/internal/callingx/callingx');
const {
  getKeepAliveBackend,
} = require('../../src/utils/keepCallAliveController');

const makeCall = (type: string, id: string, overrides: Partial<any> = {}) =>
  ({
    cid: `${type}:${id}`,
    type,
    id,
    ringing: false,
    isCreatedByMe: true,
    state: {
      callingState: CallingState.JOINED,
      createdBy: { id: 'me' },
      settings: { video: { enabled: false } },
      members: [],
    },
    leave: jest.fn().mockResolvedValue(undefined),
    ...overrides,
  }) as any;

const registeredCids = () =>
  mockCallingxModule.startCall.mock.calls.map(([cid]) => cid);

const livestreamOff = {
  livestream: { android: { enableOngoingCalls: false } },
};

describe('callTypeOverrides', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    mockTracked.clear();
    mockCallingxModule.isOngoingCallsEnabled = true;
    setCallTypeOverrides(undefined);
    jest.replaceProperty(Platform, 'OS', 'android');
  });

  afterEach(() => {
    jest.restoreAllMocks();
  });

  it('keeps a livestream out of Telecom while other calls still go there', async () => {
    setCallTypeOverrides(livestreamOff);

    await joinCallingxCall(makeCall('livestream', 'show'), [], () => false);
    await joinCallingxCall(makeCall('default', 'meeting'), [], () => false);

    expect(registeredCids()).toEqual(['default:meeting']);
  });

  it('matches custom call types by name', async () => {
    setCallTypeOverrides({
      my_town_hall: { android: { enableOngoingCalls: false } },
    });

    await joinCallingxCall(makeCall('my_town_hall', 'q3'), [], () => false);

    expect(mockCallingxModule.startCall).not.toHaveBeenCalled();
  });

  it('can turn Telecom on for one call type when it is off for the app', async () => {
    mockCallingxModule.isOngoingCallsEnabled = false;
    setCallTypeOverrides({
      audio_room: { android: { enableOngoingCalls: true } },
    });

    await joinCallingxCall(makeCall('audio_room', 'room'), [], () => false);
    await joinCallingxCall(makeCall('default', 'meeting'), [], () => false);

    expect(registeredCids()).toEqual(['audio_room:room']);
  });

  it('still sends a ringing livestream to Telecom', async () => {
    setCallTypeOverrides(livestreamOff);

    await joinCallingxCall(
      makeCall('livestream', 'show', { ringing: true }),
      [],
      () => false,
    );

    expect(mockCallingxModule.startCall).toHaveBeenCalledTimes(1);
  });

  it('is ignored on iOS for now', async () => {
    jest.replaceProperty(Platform, 'OS', 'ios');
    setCallTypeOverrides(livestreamOff);

    await joinCallingxCall(makeCall('livestream', 'show'), [], () => false);

    expect(mockCallingxModule.startCall).toHaveBeenCalledTimes(1);
  });

  it('applies a change from the next call', async () => {
    await joinCallingxCall(makeCall('livestream', 'first'), [], () => false);
    setCallTypeOverrides(livestreamOff);
    await joinCallingxCall(makeCall('livestream', 'second'), [], () => false);

    expect(registeredCids()).toEqual(['livestream:first']);
  });

  it('does not leave a livestream that never went to Telecom when a meeting joins', async () => {
    setCallTypeOverrides(livestreamOff);
    const livestream = makeCall('livestream', 'show');
    await joinCallingxCall(livestream, [], () => false);

    await joinCallingxCall(
      makeCall('default', 'meeting'),
      [livestream],
      () => false,
    );

    expect(livestream.leave).not.toHaveBeenCalled();
  });

  it('still leaves a meeting that went to Telecom when another meeting joins', async () => {
    const first = makeCall('default', 'first');
    await joinCallingxCall(first, [], () => false);

    await joinCallingxCall(makeCall('default', 'second'), [first], () => false);

    expect(first.leave).toHaveBeenCalledWith({ reason: 'cancel' });
  });

  it('keeps a livestream alive with the SDK service, not the Telecom one', () => {
    setCallTypeOverrides(livestreamOff);

    expect(getKeepAliveBackend(false, 'livestream')).toBe('sdk');
    expect(getKeepAliveBackend(false, 'default')).toBe('callingx');
    expect(getKeepAliveBackend(true, 'livestream')).toBe('callingx');
  });
});
