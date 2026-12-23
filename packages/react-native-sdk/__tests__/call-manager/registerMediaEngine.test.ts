/**
 * Tests for the call's media factory: the phone's echo and noise filters are off for a
 * listener, unless it turned stereo playback off (`enableStereoAudioOutput: false`).
 */
import type { StreamInCallManagerConfig } from '../../src/modules/call-manager/types';

/**
 * Builds the call's media factory with the given stored config and returns the options the
 * factory was created with.
 */
const createFactoryWith = async (
  config: StreamInCallManagerConfig | undefined,
) => {
  const create = jest.fn().mockResolvedValue({ dispose: jest.fn() });
  let provider!: () => Promise<unknown>;
  jest.isolateModules(() => {
    jest.doMock('@stream-io/video-client', () => ({
      setCallMediaEngineProvider: (p: typeof provider) => {
        provider = p;
      },
      videoLoggerSystem: { getLogger: () => ({ debug: jest.fn() }) },
    }));
    jest.doMock('@stream-io/react-native-webrtc', () => ({
      CallFactory: { create },
    }));
    jest.doMock('../../src/modules/call-manager', () => ({
      callManager: { getStoredConfig: () => config },
    }));
    const {
      registerCallMediaEngine,
    } = require('../../src/utils/internal/registerMediaEngine');
    registerCallMediaEngine();
  });
  await provider();
  return create.mock.calls[0]![0] as { bypassVoiceProcessing: boolean };
};

describe('voice filters in the call media factory', () => {
  it.each([
    [
      'a listener with stereo on has the voice filters off',
      { audioRole: 'listener', enableStereoAudioOutput: true },
      true,
    ],
    [
      'a listener that turned stereo off keeps the voice filters on',
      { audioRole: 'listener', enableStereoAudioOutput: false },
      false,
    ],
    [
      'a communicator keeps the voice filters on',
      { audioRole: 'communicator' },
      false,
    ],
    [
      'a communicator that asked for stereo keeps the voice filters on',
      { audioRole: 'communicator', enableStereoAudioOutput: true },
      false,
    ],
    ['a call with no config keeps the voice filters on', undefined, false],
  ] as const)('%s', async (_, config, bypassVoiceProcessing) => {
    const options = await createFactoryWith(config);

    expect(options.bypassVoiceProcessing).toBe(bypassVoiceProcessing);
  });
});
