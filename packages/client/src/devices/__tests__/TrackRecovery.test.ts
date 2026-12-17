/**
 * @vitest-environment happy-dom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { TrackRecovery } from '../TrackRecovery';
import { promiseWithResolvers } from '../../helpers/promise';

describe('TrackRecovery', () => {
  let isMicrophone: boolean;
  let canRecover: boolean;
  let enabled: boolean;
  let track: { readyState: string; muted: boolean; enabled: boolean };
  let enable: ReturnType<typeof vi.fn<() => Promise<void>>>;
  let restart: ReturnType<typeof vi.fn<() => Promise<void>>>;
  let trace: ReturnType<
    typeof vi.fn<(phase: string, attempt?: number) => void>
  >;

  // the shared audio context
  let contextInterrupted: boolean;
  let listeners: Set<(interrupted: boolean) => void>;
  let release: ReturnType<typeof vi.fn<() => void>>;
  let acquire: ReturnType<typeof vi.fn>;

  let hidden: boolean;
  let recovery: TrackRecovery;

  const phases = () => trace.mock.calls.map(([phase]) => phase);
  const interrupt = () => {
    contextInterrupted = true;
    listeners.forEach((listener) => listener(true));
  };
  const endInterruption = () => {
    contextInterrupted = false;
    listeners.forEach((listener) => listener(false));
  };
  const setHidden = (value: boolean) => {
    hidden = value;
    document.dispatchEvent(new Event('visibilitychange'));
  };

  const create = () => {
    recovery = new TrackRecovery({
      isMicrophone,
      canRecover: () => canRecover,
      isEnabled: () => enabled,
      isMuted: () => track.muted,
      getAudioTrack: () => track as unknown as MediaStreamTrack,
      enable,
      restart,
      trace,
      audioContext: {
        acquire,
        isInterrupted: () => contextInterrupted,
        watchInterruptions: (listener) => {
          listeners.add(listener);
          return () => listeners.delete(listener);
        },
      },
    });
  };

  beforeEach(() => {
    vi.useFakeTimers();
    hidden = false;
    vi.spyOn(document, 'hidden', 'get').mockImplementation(() => hidden);

    isMicrophone = false;
    canRecover = true;
    enabled = true;
    track = { readyState: 'live', muted: false, enabled: true };
    // a restart gives a working track
    restart = vi.fn(async () => {
      track = { readyState: 'live', muted: false, enabled: true };
    });
    enable = vi.fn(async () => {
      enabled = true;
    });
    trace = vi.fn();

    contextInterrupted = false;
    listeners = new Set();
    release = vi.fn();
    acquire = vi.fn(() => ({ context: {} as AudioContext, release }));
    create();
  });

  afterEach(() => {
    recovery.cancel();
    recovery.stop();
    vi.restoreAllMocks();
    vi.useRealTimers();
  });

  describe('a track that stays muted', () => {
    beforeEach(() => {
      recovery.start();
      track.muted = true;
    });

    it('does nothing until the interruption is reported over', async () => {
      await vi.advanceTimersByTimeAsync(10_000);
      expect(restart).not.toHaveBeenCalled();
    });

    it('restarts a track still muted shortly after the interruption ends', async () => {
      interrupt();
      endInterruption();
      await vi.advanceTimersByTimeAsync(499);
      expect(restart).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(restart).toHaveBeenCalledTimes(1);
      expect(phases()).toEqual(['muted', 'restarted']);
    });

    it('leaves a track the system unmuted meanwhile', async () => {
      endInterruption();
      track.muted = false;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(restart).not.toHaveBeenCalled();
    });

    it('leaves a device the user turned off', async () => {
      enabled = false;
      endInterruption();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(restart).not.toHaveBeenCalled();
    });

    it('leaves the device when recovery is off', async () => {
      canRecover = false;
      endInterruption();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(restart).not.toHaveBeenCalled();
    });

    it('restarts once per end of an interruption', async () => {
      // the system still holds the device: the restart gives a muted track
      restart.mockImplementation(async () => {
        track = { readyState: 'live', muted: true, enabled: true };
      });
      endInterruption();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(restart).toHaveBeenCalledTimes(1);
      expect(phases()).toEqual(['muted', 'stillMuted']);

      endInterruption();
      await vi.advanceTimersByTimeAsync(500);
      expect(restart).toHaveBeenCalledTimes(2);
    });

    it('drops the pending restart when a new interruption starts', async () => {
      endInterruption();
      await vi.advanceTimersByTimeAsync(300);
      interrupt();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(restart).not.toHaveBeenCalled();
    });

    it('retries a restart skipped on a hidden page once it is back', async () => {
      hidden = true;
      endInterruption();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(restart).not.toHaveBeenCalled();
      expect(phases()).toEqual(['skipped']);

      setHidden(false);
      await vi.advanceTimersByTimeAsync(500);
      expect(restart).toHaveBeenCalledTimes(1);
    });

    it('does not restart on return to the page without an end of an interruption', async () => {
      setHidden(true);
      setHidden(false);
      await vi.advanceTimersByTimeAsync(10_000);
      expect(restart).not.toHaveBeenCalled();
    });

    it('ignores the result of a restart cancelled while in flight', async () => {
      const restarting = promiseWithResolvers<void>();
      restart.mockReturnValueOnce(restarting.promise);
      endInterruption();
      await vi.advanceTimersByTimeAsync(500);
      recovery.cancel();
      restarting.resolve();
      await vi.advanceTimersByTimeAsync(0);
      expect(phases()).toEqual(['muted']);
    });

    it('checks again after a restart that an interruption came through', async () => {
      const restarting = promiseWithResolvers<void>();
      restart.mockReturnValueOnce(restarting.promise);
      endInterruption();
      await vi.advanceTimersByTimeAsync(500);
      expect(restart).toHaveBeenCalledTimes(1);

      // Siri comes and goes during the restart, and mutes the new track
      interrupt();
      endInterruption();
      await vi.advanceTimersByTimeAsync(500);
      track = { readyState: 'live', muted: true, enabled: true };
      restarting.resolve();
      await vi.advanceTimersByTimeAsync(499);
      expect(restart).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(1);
      expect(restart).toHaveBeenCalledTimes(2);
    });

    it('drops a deferred check when cancelled', async () => {
      const restarting = promiseWithResolvers<void>();
      restart.mockReturnValueOnce(restarting.promise);
      endInterruption();
      await vi.advanceTimersByTimeAsync(500);
      endInterruption();
      await vi.advanceTimersByTimeAsync(500);
      recovery.cancel();
      restarting.resolve();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(restart).toHaveBeenCalledTimes(1);
    });

    it('stops checking once stopped', async () => {
      recovery.stop();
      endInterruption();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(restart).not.toHaveBeenCalled();
      expect(listeners.size).toBe(0);
    });
  });

  describe('a microphone unmuted after the interruption ended', () => {
    beforeEach(() => {
      isMicrophone = true;
      create();
      recovery.start();
    });

    it('restarts a microphone that was still muted when the interruption ended', async () => {
      track.muted = true;
      interrupt();
      endInterruption();
      // e.g. restarting the camera unmutes it before the check
      await vi.advanceTimersByTimeAsync(300);
      track.muted = false;
      await vi.advanceTimersByTimeAsync(200);
      expect(restart).toHaveBeenCalledTimes(1);
      expect(phases()).toEqual(['unmutedAfterInterruption', 'restarted']);
    });

    it('leaves a microphone the end of the interruption unmuted', async () => {
      track.muted = true;
      interrupt();
      track.muted = false;
      endInterruption();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(restart).not.toHaveBeenCalled();
      expect(phases()).toEqual([]);
    });

    it('still restarts it after a new interruption dropped the check', async () => {
      track.muted = true;
      interrupt();
      endInterruption();
      await vi.advanceTimersByTimeAsync(300);
      track.muted = false;
      interrupt();
      endInterruption();
      await vi.advanceTimersByTimeAsync(500);
      expect(restart).toHaveBeenCalledTimes(1);
      expect(phases()).toEqual(['unmutedAfterInterruption', 'restarted']);
    });

    it('forgets the previous mute when monitoring stops', async () => {
      track.muted = true;
      interrupt();
      endInterruption();
      recovery.stop();
      track.muted = false;
      recovery.start();
      interrupt();
      endInterruption();
      await vi.advanceTimersByTimeAsync(500);
      expect(restart).not.toHaveBeenCalled();
    });

    it('leaves a microphone track replaced meanwhile', async () => {
      track.muted = true;
      interrupt();
      endInterruption();
      // e.g. the user turned the microphone off and on
      track = { readyState: 'live', muted: false, enabled: true };
      await vi.advanceTimersByTimeAsync(10_000);
      expect(restart).not.toHaveBeenCalled();
      expect(phases()).toEqual([]);
    });

    it('keeps the shared audio context while watching', async () => {
      expect(acquire).toHaveBeenCalledTimes(1);
      endInterruption();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(release).not.toHaveBeenCalled();

      recovery.stop();
      expect(release).toHaveBeenCalledTimes(1);
    });

    it('does not hold the shared audio context for a camera', () => {
      recovery.stop();
      isMicrophone = false;
      acquire.mockClear();
      create();
      recovery.start();
      expect(acquire).not.toHaveBeenCalled();
    });

    it('does not apply to a camera', async () => {
      recovery.stop();
      isMicrophone = false;
      create();
      recovery.start();
      track.muted = true;
      interrupt();
      endInterruption();
      await vi.advanceTimersByTimeAsync(300);
      track.muted = false;
      await vi.advanceTimersByTimeAsync(10_000);
      expect(restart).not.toHaveBeenCalled();
    });
  });

  describe('a track that ended', () => {
    // the system ended the track, and the device was disabled
    const endTrack = () => {
      recovery.stop();
      enabled = false;
      recovery.onTrackEnded();
    };

    it('turns the device on again after a moment', async () => {
      endTrack();
      expect(recovery.isRecoveringEndedTrack()).toBe(true);
      await vi.advanceTimersByTimeAsync(999);
      expect(enable).not.toHaveBeenCalled();
      await vi.advanceTimersByTimeAsync(1);
      expect(enable).toHaveBeenCalledTimes(1);
      expect(recovery.isRecoveringEndedTrack()).toBe(false);
      expect(phases()).toEqual(['ended', 'enable', 'enabled']);
    });

    it('waits for the interruption to end', async () => {
      interrupt();
      endTrack();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(enable).not.toHaveBeenCalled();

      endInterruption();
      await vi.advanceTimersByTimeAsync(500);
      expect(enable).toHaveBeenCalledTimes(1);
    });

    it('waits for the page to become visible again', async () => {
      hidden = true;
      endTrack();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(enable).not.toHaveBeenCalled();

      setHidden(false);
      await vi.advanceTimersByTimeAsync(500);
      expect(enable).toHaveBeenCalledTimes(1);
    });

    it('gives up after 3 failed attempts', async () => {
      enable.mockRejectedValue(new Error('NotReadableError'));
      endTrack();
      await vi.advanceTimersByTimeAsync(60_000);
      expect(enable).toHaveBeenCalledTimes(3);
      expect(phases().at(-1)).toBe('gaveUp');
      expect(listeners.size).toBe(0);
    });

    it('turns the device on with a retry after a failed attempt', async () => {
      enable.mockRejectedValueOnce(new Error('NotReadableError'));
      endTrack();
      await vi.advanceTimersByTimeAsync(1000);
      expect(enable).toHaveBeenCalledTimes(1);
      await vi.advanceTimersByTimeAsync(2000);
      expect(enable).toHaveBeenCalledTimes(2);
      expect(phases().at(-1)).toBe('enabled');
    });

    it('stays off when recovery is off', async () => {
      canRecover = false;
      endTrack();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(enable).not.toHaveBeenCalled();
      expect(recovery.isRecoveringEndedTrack()).toBe(false);
    });

    it('stops waiting when cancelled', async () => {
      endTrack();
      recovery.cancel();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(enable).not.toHaveBeenCalled();
      expect(listeners.size).toBe(0);
      expect(phases()).toEqual(['ended', 'cancelled']);
    });

    it('does not retry an attempt cancelled while in flight', async () => {
      const enabling = promiseWithResolvers<void>();
      enable.mockReturnValueOnce(enabling.promise);
      endTrack();
      await vi.advanceTimersByTimeAsync(1000);
      recovery.cancel();
      enabling.reject(new Error('NotReadableError'));
      await vi.advanceTimersByTimeAsync(10_000);
      expect(enable).toHaveBeenCalledTimes(1);
    });

    it('ignores a cancelled enable that resolves during a new recovery', async () => {
      const enabling = promiseWithResolvers<void>();
      enable.mockReturnValueOnce(enabling.promise);
      endTrack();
      await vi.advanceTimersByTimeAsync(1000);
      recovery.cancel();
      endTrack();
      await vi.advanceTimersByTimeAsync(1000);
      enabling.resolve();
      await vi.advanceTimersByTimeAsync(500);
      expect(enable).toHaveBeenCalledTimes(2);
      expect(phases().filter((phase) => phase === 'enabled')).toHaveLength(1);
    });

    it('keeps the attempt budget when the track ends again shortly after', async () => {
      endTrack();
      await vi.advanceTimersByTimeAsync(1000);
      endTrack();
      await vi.advanceTimersByTimeAsync(1000);
      endTrack();
      await vi.advanceTimersByTimeAsync(1000);
      expect(enable).toHaveBeenCalledTimes(3);

      endTrack();
      await vi.advanceTimersByTimeAsync(10_000);
      expect(enable).toHaveBeenCalledTimes(3);
      expect(phases().at(-1)).toBe('gaveUp');
    });

    it('restores the attempt budget after a quiet period', async () => {
      for (let i = 0; i < 3; i++) {
        endTrack();
        await vi.advanceTimersByTimeAsync(1000);
      }
      await vi.advanceTimersByTimeAsync(30_000);
      endTrack();
      await vi.advanceTimersByTimeAsync(1000);
      expect(enable).toHaveBeenCalledTimes(4);
    });
  });
});
