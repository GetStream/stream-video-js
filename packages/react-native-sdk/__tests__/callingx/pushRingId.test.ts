const mockCallingxModule = {
  getRingId: jest.fn<string | undefined, [string]>(),
  clearRingId: jest.fn<void, [string, string]>(),
};

jest.mock('../../src/utils/push/libs/callingx', () => ({
  getCallingxLibIfAvailable: () => mockCallingxModule,
}));
jest.mock('../../src/utils/internal/registerMediaEngine', () => ({
  registerCallMediaEngine: jest.fn(),
}));

describe('push ring id bridge', () => {
  beforeAll(() => {
    const { registerSDKGlobals } = jest.requireActual(
      '../../src/utils/internal/registerSDKGlobals',
    );
    globalThis.streamRNVideoSDK = undefined;
    registerSDKGlobals();
  });

  beforeEach(() => {
    jest.clearAllMocks();
  });

  const callingX = () => globalThis.streamRNVideoSDK!.callingX;

  it('reads the ring id stored for the call', () => {
    mockCallingxModule.getRingId.mockReturnValueOnce('ring-1');

    expect(callingX().getPushRingId!('default:call')).toBe('ring-1');
    expect(mockCallingxModule.getRingId).toHaveBeenCalledWith('default:call');
  });

  it('releases the ring id the call used', () => {
    callingX().releasePushRingId!('default:call', 'ring-1');

    expect(mockCallingxModule.clearRingId).toHaveBeenCalledWith(
      'default:call',
      'ring-1',
    );
  });

  it('never throws into the call when the native module fails', () => {
    mockCallingxModule.getRingId.mockImplementationOnce(() => {
      throw new Error('bridge');
    });
    mockCallingxModule.clearRingId.mockImplementationOnce(() => {
      throw new Error('bridge');
    });

    expect(callingX().getPushRingId!('default:call')).toBeUndefined();
    expect(() =>
      callingX().releasePushRingId!('default:call', 'ring-1'),
    ).not.toThrow();
  });
});
