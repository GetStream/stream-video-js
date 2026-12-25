/**
 * Tests for `callManager.setMicrophoneMusicMode()`, which switches a call's microphone between
 * music (HiFi) and voice by changing the audio profile stored on the call.
 */
import { type Call, SfuModels } from '@stream-io/video-client';
import { callManager } from '../../src/modules/call-manager';

const { MUSIC_HIGH_QUALITY, VOICE_STANDARD_UNSPECIFIED } =
  SfuModels.AudioBitrateProfile;

const makeCall = (setAudioBitrateProfile: jest.Mock) =>
  ({ microphone: { setAudioBitrateProfile } }) as unknown as Call;

describe('callManager.setMicrophoneMusicMode', () => {
  it.each([
    ['music', true, MUSIC_HIGH_QUALITY],
    ['voice', false, VOICE_STANDARD_UNSPECIFIED],
  ])(
    'switches the microphone of the call to %s',
    async (_, enable, profile) => {
      const setAudioBitrateProfile = jest.fn().mockResolvedValue(undefined);

      await callManager.setMicrophoneMusicMode(
        makeCall(setAudioBitrateProfile),
        enable,
      );

      expect(setAudioBitrateProfile.mock.calls).toEqual([[profile]]);
    },
  );

  it('tells the caller when the microphone cannot switch', async () => {
    const error = new Error('High Fidelity audio is not enabled for this call');

    await expect(
      callManager.setMicrophoneMusicMode(
        makeCall(jest.fn().mockRejectedValue(error)),
        true,
      ),
    ).rejects.toBe(error);
  });
});
