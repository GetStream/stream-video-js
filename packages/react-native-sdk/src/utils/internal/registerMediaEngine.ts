import { Platform } from 'react-native';
import {
  type CallMediaEngine,
  setCallMediaEngineProvider,
  videoLoggerSystem,
} from '@stream-io/video-client';
import { CallFactory } from '@stream-io/react-native-webrtc';
import { callManager } from '../../modules/call-manager';
import NativeStreamInCallManager from '../../native/NativeStreamInCallManager';

const logger = videoLoggerSystem.getLogger('CallMediaEngine');

/**
 * Registers the React Native {@link CallMediaEngine} provider.
 *
 * Once registered, every `Call.ensureMediaFactory()` builds the call's native
 * `PeerConnectionFactory` (with the call's audio configuration) and sets it as
 * the single live factory. The WebRTC globals (`getUserMedia`/`getDisplayMedia`/
 * `new RTCPeerConnection`) then resolve to it, so the call's tracks and peer
 * connections are created with — and torn down with — that one native factory,
 * which is what lets the call own its AudioDeviceModule.
 *
 * On Android the engine can also switch the ADM between voice and music
 * capture during the call (`setMicrophoneMusicMode`).
 *
 * @internal
 */
export function registerCallMediaEngine() {
  setCallMediaEngineProvider(async (): Promise<CallMediaEngine> => {
    const config = callManager.getStoredConfig();
    const bypassVoiceProcessing = config?.audioRole === 'listener';
    const factory = await CallFactory.create({
      bypassVoiceProcessing,
    });
    logger.debug(
      `Created per-call factory (bypassVoiceProcessing=${bypassVoiceProcessing})`,
    );

    // What the native microphone is set to right now: true for music, false
    // for voice. Every call starts in voice mode. We only talk to native code
    // when the wanted mode is different, and only update this after native
    // code says it worked, so a failed switch is tried again next time.
    let musicMode = false;
    const setMicrophoneMusicMode = async (enabled: boolean) => {
      if (enabled === musicMode) return;
      logger.debug(
        `Switching the microphone to ${enabled ? 'music' : 'voice'}`,
      );
      await NativeStreamInCallManager.setMicrophoneMusicMode(
        enabled,
        bypassVoiceProcessing || enabled,
      );
      musicMode = enabled;
    };

    return {
      setMicrophoneMusicMode:
        Platform.OS === 'android' ? setMicrophoneMusicMode : undefined,
      dispose: async () => {
        logger.debug('Disposing per-call factory');
        return await factory.dispose();
      },
    };
  });
}
