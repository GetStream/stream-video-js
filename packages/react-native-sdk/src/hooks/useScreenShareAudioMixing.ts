import { useCallback, useEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';
import { hasScreenShare, videoLoggerSystem } from '@stream-io/video-client';
import { useCall, useLocalParticipant } from '@stream-io/video-react-bindings';
import { screenShareAudioMixingManager } from '../modules/ScreenShareAudioManager';
import { NoiseCancellationWrapper } from '../providers/NoiseCancellation/lib';

const logger = videoLoggerSystem.getLogger('useScreenShareAudioMixing');

// iOS has one native mixer. Finish cleanup before a new share can use it,
// even if the previous hook has already unmounted.
let iosMixingQueue = Promise.resolve();
let stopCurrentIOSMixing: (() => Promise<void>) | undefined;

/**
 * Tries to disable noise cancellation so screen audio passes through
 * unfiltered. Returns true if NC was disabled (and should be re-enabled later).
 */
async function disableNoiseCancellation(): Promise<boolean> {
  try {
    const nc = NoiseCancellationWrapper.getInstance();
    const wasEnabled = await nc.isEnabled();
    if (wasEnabled) {
      await nc.disable();
      logger.info('Noise cancellation disabled for screen share audio');
    }
    return wasEnabled;
  } catch {
    // NC module not installed or not configured — nothing to do
    return false;
  }
}

/**
 * Re-enables noise cancellation if it was previously disabled.
 */
async function restoreNoiseCancellation() {
  try {
    const nc = NoiseCancellationWrapper.getInstance();
    await nc.enable();
    logger.info('Noise cancellation re-enabled after screen share audio');
  } catch {
    // NC module not installed — nothing to do
  }
}

/**
 * Hook that manages the lifecycle of screen share audio mixing.
 *
 * When screen share is active and audio mixing is enabled
 * (via `call.screenShare.enableScreenShareAudio()`), this hook
 * calls the native module to mix captured screen/app audio
 * into the microphone audio track.
 *
 * Noise cancellation is temporarily disabled while screen audio mixing
 * is active so that all captured sounds (music, game audio, etc.)
 * pass through without being filtered.
 */
export const useScreenShareAudioMixing = () => {
  const call = useCall();
  const localParticipant = useLocalParticipant();
  const isScreenSharing =
    localParticipant != null && hasScreenShare(localParticipant);

  const [audioEnabled, setAudioEnabled] = useState(
    () => call?.screenShare.state.audioEnabled ?? false,
  );

  const isMixingActiveRef = useRef(false);
  const ncWasEnabledRef = useRef(false);

  useEffect(() => {
    if (!call) return;
    const sub = call.screenShare.state.audioEnabled$.subscribe(setAudioEnabled);
    return () => sub.unsubscribe();
  }, [call]);

  const startMixing = useCallback(async (isCancelled?: () => boolean) => {
    if (isMixingActiveRef.current) return;
    try {
      // Disable NC before starting mixing so screen audio is not filtered
      ncWasEnabledRef.current = await disableNoiseCancellation();

      if (!isCancelled?.()) {
        logger.info('Starting screen share audio mixing');
        await screenShareAudioMixingManager.startScreenShareAudioMixing();
        isMixingActiveRef.current = true;
        return;
      }
    } catch (error) {
      logger.warn('Failed to start screen share audio mixing', error);
    }

    if (ncWasEnabledRef.current) {
      const restored = restoreNoiseCancellation();
      ncWasEnabledRef.current = false;
      if (isCancelled) await restored;
    }
  }, []);

  const stopMixing = useCallback(async () => {
    if (!isMixingActiveRef.current) return;
    try {
      logger.info('Stopping screen share audio mixing');
      await screenShareAudioMixingManager.stopScreenShareAudioMixing();
      isMixingActiveRef.current = false;

      if (ncWasEnabledRef.current) {
        await restoreNoiseCancellation();
        ncWasEnabledRef.current = false;
      }
    } catch (error) {
      logger.warn('Failed to stop screen share audio mixing', error);
    }
  }, []);

  // Start/stop audio mixing based on screen share status and audio preference
  useEffect(() => {
    if (Platform.OS === 'ios') {
      if (!isScreenSharing || !audioEnabled) return undefined;

      let cancelled = false;
      const stop = () => stopMixing();
      iosMixingQueue = iosMixingQueue.then(async () => {
        if (cancelled) return;
        await stopCurrentIOSMixing?.();
        if (cancelled) return;
        stopCurrentIOSMixing = stop;
        await startMixing(() => cancelled);
      });

      return () => {
        cancelled = true;
        iosMixingQueue = iosMixingQueue.then(async () => {
          if (stopCurrentIOSMixing !== stop) return;
          await stop();
          stopCurrentIOSMixing = undefined;
        });
      };
    }

    if (isScreenSharing && audioEnabled) {
      startMixing();
    } else {
      stopMixing();
    }
    return undefined;
  }, [isScreenSharing, audioEnabled, startMixing, stopMixing]);

  useEffect(() => {
    return () => {
      if (Platform.OS !== 'ios' && isMixingActiveRef.current) {
        screenShareAudioMixingManager
          .stopScreenShareAudioMixing()
          .catch(() => {});
        isMixingActiveRef.current = false;
        if (ncWasEnabledRef.current) {
          restoreNoiseCancellation().catch(() => {});
          ncWasEnabledRef.current = false;
        }
      }
    };
  }, []);
};
