import {
  useCall,
  useCallCallingState,
  useMicrophoneState,
} from '@stream-io/video-react-bindings';
import { CallingState, videoLoggerSystem } from '@stream-io/video-client';
import {
  AudioDeviceModule,
  audioDeviceModuleEvents,
  type AudioEngineStateSnapshot,
  type EngineErrorEventData,
  type RecoverEngineResult,
} from '@stream-io/react-native-webrtc';
import { useEffect, useRef } from 'react';
import { AppState, Platform } from 'react-native';
import { callManager } from '../../modules/call-manager';
import type {
  IOSAudioInterruptionEvent,
  IOSAudioSessionDiagnosticEvent,
  IOSAudioSessionState,
} from '../../modules/call-manager';

/**
 * Recovery attempts per failure episode. An episode ends with a healthy
 * sample, a recovery, or the end of the episode's rejoin decision.
 */
const MAX_EPISODE_ATTEMPTS = 3;
/** Recovery attempts per call. */
const MAX_CALL_ATTEMPTS = 6;
/** Minimum time between two recovery attempts. */
const ATTEMPT_INTERVAL_MS = 3000;
/** Engine error lines attached to a failed recovery trace. */
const MAX_TRACED_ERRORS = 10;
const MAX_ERROR_MESSAGE_LENGTH = 200;

const isEngineHealthy = (
  state: AudioEngineStateSnapshot,
  wantsRecording: boolean,
) =>
  wantsRecording
    ? state.isRecording && state.isEngineRunning && !state.isMicrophoneMuted
    : !state.isPlaying || state.isEngineRunning;

const isMicPermissionGranted = async () => {
  const permissions = globalThis.streamRNVideoSDK?.permissions;
  // without the SDK globals, the native recovery checks the permission itself
  if (!permissions) return true;
  return permissions.check('microphone');
};

/**
 * Traces the iOS audio session diagnostics and the ADM engine state while a
 * StreamCall provider is mounted, and restarts a dead audio engine.
 *
 * WebRTC's iOS ADM can keep a failed engine start as "running", which leaves
 * the mic (or the playout) dead for the rest of the call. On every trigger
 * (join, mic enabled, session activation or re-activation, interruption end,
 * app foreground, route change, reconnect) the engine state is sampled, except
 * during an audio interruption. The session itself is native's: the in-call
 * manager re-activates a regular call's session when iOS cleared it (the
 * system a CallKit/LCK call's) and reports it, so an unhealthy engine with an
 * inactive session waits for that report. Otherwise an unhealthy engine
 * is restarted with `AudioDeviceModule.recoverEngineIfNeeded`, at most
 * {@link MAX_EPISODE_ATTEMPTS} times per failure episode (re-checked
 * {@link ATTEMPT_INTERVAL_MS} after each failed attempt) and
 * {@link MAX_CALL_ATTEMPTS} times per call. When a whole episode fails, the
 * call is rejoined once (last resort, mic wanted and app in the foreground;
 * skipped when the rejoin would make the call leave). Either way the episode
 * ends there: the next trigger starts a new one (nothing is rescheduled).
 * Healthy samples are traced too (minimal payload) so the failure rate is
 * measurable.
 *
 * It also traces the ADM engine errors (the actual failure reasons), the
 * native session diagnostics, and native's `sessionTimeout` (a regular call's
 * session still inactive 10 s after it started) as `audio.session.timeout`.
 */
export const AudioSessionDiagnosticsTracer = () => {
  const call = useCall();
  const callingState = useCallCallingState();
  const { status: micStatus } = useMicrophoneState({
    optimisticUpdates: false,
  });
  const scheduleCheckRef = useRef<
    ((trigger: string, delayMs: number) => void) | undefined
  >(undefined);
  const initialCheckScheduledRef = useRef(false);
  // set once the call leaves JOINED, until the next JOINED
  const leftJoinedRef = useRef(false);
  const prevMicStatusRef = useRef(micStatus);

  useEffect(() => {
    if (Platform.OS !== 'ios' || !call) {
      return;
    }

    const logger = videoLoggerSystem.getLogger('AudioSessionDiagnostics');
    // one pending check per trigger name
    const pendingChecks = new Map<string, ReturnType<typeof setTimeout>>();
    let disposed = false;

    const scheduleCheck = (trigger: string, delayMs: number) => {
      if (disposed || pendingChecks.has(trigger)) return;
      const timeout = setTimeout(() => {
        pendingChecks.delete(trigger);
        runCheck(trigger);
      }, delayMs);
      pendingChecks.set(trigger, timeout);
    };

    // traces are stored with the call stats: healthy samples stay minimal and
    // identical consecutive healthy/unhealthy samples are not traced again
    let lastHealthyKey: string | undefined;
    let lastUnhealthyKey: string | undefined;
    let episodeAttempts = 0;
    let callAttempts = 0;
    let lastAttemptAt: number | undefined;
    // the native recovery blocks (up to ~2 s): one check at a time, a trigger
    // arriving meanwhile is kept (the latest one) and checked once afterwards
    let inFlight: Promise<void> | undefined;
    let pendingTrigger: string | undefined;

    const readSessionState = (): IOSAudioSessionState | undefined => {
      try {
        return callManager.ios.getAudioSessionState();
      } catch (error: unknown) {
        logger.warn('failed to read the audio session state', error);
        return undefined;
      }
    };
    // iOS owns the audio during an interruption (phone call, Siri, alarm),
    // and the ADM cannot restart its engine against an inactive session (no
    // hardware format): native reports when the audio is back. An unreadable
    // state does not block (the recovery checks the engine itself).
    const isSessionUsable = () => {
      const session = readSessionState();
      return !session || (session.isActive && !session.isInterrupted);
    };

    const runCheck = (trigger: string) => {
      if (inFlight) {
        logger.debug(`check '${trigger}' queued, another check is running`);
        pendingTrigger = trigger;
        return;
      }
      inFlight = checkEngine(trigger)
        .catch((error: unknown) => {
          logger.warn('audio engine check failed', error);
        })
        .finally(() => {
          inFlight = undefined;
          const pending = pendingTrigger;
          pendingTrigger = undefined;
          if (pending && !disposed) runCheck(pending);
        });
    };

    const checkEngine = async (trigger: string) => {
      if (call.state.callingState !== CallingState.JOINED) return;
      const session = readSessionState();
      if (session?.isInterrupted) {
        logger.debug(`check '${trigger}' skipped, the audio is interrupted`);
        return;
      }
      const wantsRecording = call.microphone.state.status === 'enabled';

      const state = await AudioDeviceModule.getEngineState();
      if (!state || disposed) return;

      const { isRecording, isPlaying, isEngineRunning, isMicrophoneMuted } =
        state;
      const minimalState = {
        wantsRecording,
        isRecording,
        isPlaying,
        isEngineRunning,
        isMicrophoneMuted,
      };
      if (isEngineHealthy(state, wantsRecording)) {
        episodeAttempts = 0;
        lastUnhealthyKey = undefined;
        const key = JSON.stringify(minimalState);
        if (key === lastHealthyKey) return;
        lastHealthyKey = key;
        call.tracer.trace('ios.audioRecording.state', {
          trigger,
          ...minimalState,
        });
        return;
      }

      lastHealthyKey = undefined;
      const unhealthyKey = JSON.stringify(minimalState);
      const changed = unhealthyKey !== lastUnhealthyKey;
      lastUnhealthyKey = unhealthyKey;
      if (changed) {
        const unhealthyState = { trigger, wantsRecording, ...state, session };
        call.tracer.trace('ios.audioRecording.state', unhealthyState);
        logger.warn(
          'the audio engine is not running as needed',
          unhealthyState,
        );
      }

      if (state.sessionActive === false) {
        // a rejoin would build a half-initialised ADM: native re-activates a
        // regular call's session (the system a CallKit/LCK call's) and its
        // `sessionActivated` / `sessionReactivated` report checks again
        if (changed) {
          call.tracer.trace('ios.audioEngine.recovery', {
            trigger,
            result: 'skipped',
            reason: 'sessionInactive',
            attempt: episodeAttempts + 1,
          });
        }
        logger.debug(
          `recovery '${trigger}' postponed, the session is inactive`,
        );
        return;
      }

      await recoverEngine(trigger, wantsRecording, changed);
    };

    const recoverEngine = async (
      trigger: string,
      wantsRecording: boolean,
      stateChanged: boolean,
    ) => {
      const attempt = episodeAttempts + 1;
      if (wantsRecording && !(await isMicPermissionGranted())) {
        // the native recovery can restart playout without reporting the
        // missing permission, so it is checked here
        if (stateChanged) {
          call.tracer.trace('ios.audioEngine.recovery', {
            trigger,
            result: 'skipped',
            reason: 'noMicPermission',
            attempt,
          });
        }
        return;
      }
      if (episodeAttempts >= MAX_EPISODE_ATTEMPTS) {
        logger.debug('recovery budget of the failure episode is exhausted');
        return;
      }
      if (callAttempts >= MAX_CALL_ATTEMPTS) {
        logger.debug('recovery budget of the call is exhausted');
        return;
      }
      const sinceLastAttempt =
        lastAttemptAt === undefined ? Infinity : Date.now() - lastAttemptAt;
      if (sinceLastAttempt < ATTEMPT_INTERVAL_MS) {
        scheduleCheck('recheck', ATTEMPT_INTERVAL_MS - sinceLastAttempt);
        return;
      }

      // the sample is stale after the awaits: a recovery with the old mic
      // intent would unmute a muted ADM (the mic toggle checks on its own)
      if (
        call.state.callingState !== CallingState.JOINED ||
        (call.microphone.state.status === 'enabled') !== wantsRecording ||
        !isSessionUsable()
      ) {
        logger.debug(`recovery '${trigger}' skipped, the state changed`);
        return;
      }

      const recovery =
        await AudioDeviceModule.recoverEngineIfNeeded(wantsRecording);
      if (disposed) return;
      traceRecovery(trigger, attempt, recovery);

      const { result } = recovery;
      if (result === 'skipped' || result === 'healthy') return;
      episodeAttempts = attempt;
      callAttempts += 1;
      // measured from the end: the native recovery blocks up to ~2 s
      lastAttemptAt = Date.now();
      if (result === 'recovered') {
        episodeAttempts = 0;
        return;
      }
      if (
        episodeAttempts < MAX_EPISODE_ATTEMPTS &&
        callAttempts < MAX_CALL_ATTEMPTS
      ) {
        scheduleCheck('recheck', ATTEMPT_INTERVAL_MS);
      } else if (episodeAttempts >= MAX_EPISODE_ATTEMPTS) {
        rejoinIfAllowed(result);
      } else {
        logger.warn('audio engine recovery failed, giving up', { result });
      }
    };

    // last resort, once per call: a rejoin rebuilds the media stack. The
    // back-to-JOINED check samples the engine once more afterwards.
    let rejoined = false;
    const rejoinIfAllowed = (lastResult: string) => {
      // the episode ends here, rejoined or not: the next trigger starts a new
      // one (still bounded by the call budget and the attempt spacing)
      episodeAttempts = 0;
      const canRejoin =
        !rejoined &&
        call.state.callingState === CallingState.JOINED &&
        AppState.currentState === 'active' &&
        call.microphone.state.status === 'enabled' &&
        isSessionUsable();
      if (!canRejoin) {
        logger.warn('audio engine recovery failed, giving up', {
          result: lastResult,
        });
        return;
      }
      // skipped (not started) when a rejoin would make the call leave, e.g.
      // the rejoin rate limiter has no room: give up for this episode only
      const started = call.rejoinForAudioEngineRecovery();
      call.tracer.trace('ios.audioEngine.rejoin', {
        trigger: 'budgetExhausted',
        lastResult,
        started,
      });
      if (!started) {
        logger.warn('audio engine recovery failed, rejoin skipped', {
          result: lastResult,
        });
        return;
      }
      rejoined = true;
      logger.warn('audio engine recovery failed, rejoining the call', {
        result: lastResult,
      });
    };

    const traceRecovery = (
      trigger: string,
      attempt: number,
      recovery: RecoverEngineResult,
    ) => {
      const { result, reason, before, after, codes, recentErrors } = recovery;
      const failed = result === 'failed' || result === 'outputOnly';
      call.tracer.trace('ios.audioEngine.recovery', {
        trigger,
        result,
        ...(reason && { reason }),
        attempt,
        ...(failed && {
          before,
          after,
          codes,
          recentErrors: recentErrors?.slice(-MAX_TRACED_ERRORS).map((e) => ({
            ...e,
            message: e.message.slice(0, MAX_ERROR_MESSAGE_LENGTH),
          })),
        }),
      });
      if (failed) logger.warn(`audio engine recovery: ${result}`, recovery);
    };

    scheduleCheckRef.current = scheduleCheck;
    initialCheckScheduledRef.current = false;
    leftJoinedRef.current = false;

    // the ADM's own error lines: the actual reasons of a failed engine start
    const engineErrorSubscription =
      audioDeviceModuleEvents.addEngineErrorListener(
        ({ message, severity, repeat, dropped }: EngineErrorEventData) => {
          call.tracer.trace('ios.audioEngine.error', {
            message: message.slice(0, MAX_ERROR_MESSAGE_LENGTH),
            severity,
            ...(repeat !== undefined && { repeat }),
            ...(dropped !== undefined && { dropped }),
          });
        },
      );

    const removeDiagnosticListener =
      callManager.ios.addAudioSessionDiagnosticListener(
        (event: IOSAudioSessionDiagnosticEvent) => {
          if (event.event === 'sessionTimeout') {
            // same name as the stream-video-swift trace
            call.tracer.trace('audio.session.timeout', {
              category: event.category,
            });
            logger.warn('the audio session is not active after joining', event);
            return;
          }
          call.tracer.trace(`ios.audioSession.${event.event}`, event);
          if (event.error || event.event.endsWith('Error')) {
            logger.warn(`ios.audioSession.${event.event}`, event);
          }
          // delayed so the activation-driven engine start can run first. A
          // regular call's first activation is covered by the join check.
          if (
            event.event === 'sessionActivated' &&
            event.sessionOwner === 'system'
          ) {
            scheduleCheck('audioSessionActivated', 1000);
          } else if (
            event.event === 'sessionReactivated' ||
            // a regular call's claim that came after its join check
            event.event === 'startDelayed' ||
            event.event === 'sessionReclaimed'
          ) {
            scheduleCheck(event.event, 1000);
          }
        },
      );

    // delayed so WebRTC's engine restart can run first
    const removeInterruptionListener =
      callManager.ios.addAudioInterruptionListener(
        (event: IOSAudioInterruptionEvent) => {
          if (event.phase === 'ended') {
            scheduleCheck('interruptionEnded', 1000);
          }
        },
      );

    const removeRouteListener = callManager.audioDevices.addChangeListener(
      () => {
        scheduleCheck('audioRouteChanged', 1000);
      },
    );

    const appStateSubscription = AppState.addEventListener(
      'change',
      (appState) => {
        if (appState !== 'active') return;
        scheduleCheck('appActive', 1000);
      },
    );

    return () => {
      disposed = true;
      scheduleCheckRef.current = undefined;
      engineErrorSubscription.remove();
      removeDiagnosticListener();
      removeInterruptionListener();
      removeRouteListener();
      appStateSubscription.remove();
      pendingChecks.forEach(clearTimeout);
      pendingChecks.clear();
    };
  }, [call]);

  // first sample once the call is joined with the mic enabled, which may be
  // later than the join itself (e.g. joining muted); later on, every mic
  // enable and every return to JOINED after a reconnect is checked again.
  // All delayed so the normal engine bring-up can complete on its own.
  useEffect(() => {
    const prevMicStatus = prevMicStatusRef.current;
    prevMicStatusRef.current = micStatus;
    // a reconnect goes RECONNECTING|MIGRATING -> JOINING -> JOINED, and the
    // first two can land in one render: any state other than JOINED counts
    if (callingState !== CallingState.JOINED) {
      leftJoinedRef.current = true;
      return;
    }
    const scheduleCheck = scheduleCheckRef.current;
    if (!scheduleCheck) return;
    const reconnected = leftJoinedRef.current;
    leftJoinedRef.current = false;

    if (!initialCheckScheduledRef.current) {
      if (micStatus !== 'enabled') return;
      initialCheckScheduledRef.current = true;
      scheduleCheck('joined', 3000);
      return;
    }
    if (reconnected) scheduleCheck('reconnected', 3000);
    if (micStatus === 'enabled' && prevMicStatus !== 'enabled') {
      scheduleCheck('micEnabled', 3000);
    }
  }, [call, callingState, micStatus]);

  return null;
};
