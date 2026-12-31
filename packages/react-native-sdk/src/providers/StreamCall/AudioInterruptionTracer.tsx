import { useCall } from '@stream-io/video-react-bindings';
import { useEffect } from 'react';
import { Platform } from 'react-native';
import { callManager } from '../../modules/call-manager';
import type { IOSAudioInterruptionEvent } from '../../modules/call-manager';
import { videoLoggerSystem } from '@stream-io/video-client';

/**
 * Traces iOS audio interruptions while a StreamCall provider is mounted.
 */
export const AudioInterruptionTracer = () => {
  const call = useCall();

  useEffect(() => {
    if (Platform.OS !== 'ios' || !call) {
      return;
    }

    const traceAudioInterruption = (event: IOSAudioInterruptionEvent) => {
      call.tracer.trace(`ios.audioInterruption.${event.phase}`, event);
      videoLoggerSystem
        .getLogger('Call')
        .info(`ios.audioInterruption.${event.phase}`, event);
    };

    // One native source for every call (regular and CallKit/LCK); `source` names the owner.
    return callManager.ios.addAudioInterruptionListener(traceAudioInterruption);
  }, [call]);

  return null;
};
