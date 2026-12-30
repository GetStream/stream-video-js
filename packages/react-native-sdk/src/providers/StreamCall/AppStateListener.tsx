import { useCall } from '@stream-io/video-react-bindings';
import { useEffect, useRef } from 'react';
import { AppState, type AppStateStatus, Platform } from 'react-native';
import { shouldDisableIOSLocalVideoOnBackgroundRef } from '../../utils/internal/shouldDisableIOSLocalVideoOnBackground';
import { disablePiPMode$, isInPiPMode$ } from '../../utils/internal/rxSubjects';
import {
  CallingState,
  RxUtils,
  videoLoggerSystem,
} from '@stream-io/video-client';
import NativeStreamVideoAppLifecycle from '../../native/NativeStreamVideoAppLifecycle';
import NativeStreamVideoReactNative from '../../native/NativeStreamVideoReactNative';

const isAndroid8OrAbove = () =>
  Platform.OS === 'android' && Platform.Version >= 26;

// Does 2 functionalities:
// 1. Resume/Disable video stream tracks when app goes to background/foreground - To save on CPU resources
// 2. Handle PiP mode in Android
export const AppStateListener = () => {
  const call = useCall();
  const appState = useRef<AppStateStatus>(
    AppState.currentState as AppStateStatus,
  );
  const cameraDisabledByAppState = useRef<boolean>(false);

  // on mount: set initial PiP mode and listen to PiP events
  useEffect(() => {
    if (!isAndroid8OrAbove()) {
      return;
    }

    const disablePiP = RxUtils.getCurrentValue(disablePiPMode$);
    const logger = videoLoggerSystem.getLogger('AppStateListener');
    const initialPipMode =
      !disablePiP && AppState.currentState === 'background';
    isInPiPMode$.next(initialPipMode);
    logger.debug('Initial PiP mode on mount set to ', initialPipMode);

    try {
      const isInPiP = NativeStreamVideoReactNative.isInPiPMode();
      isInPiPMode$.next(!!isInPiP);
      logger.debug(
        'Initial PiP mode on mount (after asking native module) set to ',
        !!isInPiP,
      );
    } catch (e) {
      logger.warn('Failed to get initial PiP mode from native module', e);
    }

    const subscriptionPiPChange = NativeStreamVideoReactNative.onPiPChange(
      (isInPiPMode: boolean) => {
        isInPiPMode$.next(isInPiPMode);
      },
    );

    return () => {
      subscriptionPiPChange.remove();
    };
  }, []);

  // Android: leave the call when the user closes the PiP window
  useEffect(() => {
    if (!call || !isAndroid8OrAbove()) return;
    const subscription = NativeStreamVideoReactNative.onPiPClosed(() => {
      const { callingState } = call.state;
      // leave only a call in progress, not one that is still ringing
      if (
        callingState === CallingState.IDLE ||
        callingState === CallingState.RINGING ||
        callingState === CallingState.LEFT
      ) {
        return;
      }
      call.leave().catch((err) => {
        videoLoggerSystem
          .getLogger('AppStateListener')
          .warn('Failed to leave the call after PiP was closed', err);
      });
    });
    return () => subscription.remove();
  }, [call]);

  useEffect(() => {
    const logger = videoLoggerSystem.getLogger('AppStateListener');

    const isCallAliveConfigured = () => {
      try {
        return NativeStreamVideoReactNative.isCallAliveConfigured();
      } catch (e) {
        logger.warn('Failed to check whether KeepCallAlive is configured', e);
        // assume it is not configured, matching the previous behavior when the native call was unavailable
        return false;
      }
    };

    const handleAppStateChange = (nextAppState: AppStateStatus) => {
      logger.debug(
        'AppState changed to ',
        nextAppState,
        ' from ',
        appState.current,
      );

      // due to strange behavior in iOS when app goes to "inactive" state
      // we dont check for inactive states
      // ref: https://www.reddit.com/r/reactnative/comments/15kib42/appstate_behavior_in_ios_when_swiping_down_to/
      if (appState.current.match(/background/) && nextAppState === 'active') {
        if (call?.camera?.state.status === 'enabled') {
          logger.debug(
            'attempt to Disable and reenable camera as app came to foreground',
          );
          // Android: when device is locked and resumed, the status isnt made disabled but stays enabled
          // iOS PiP: when local track was replaced by remote track, the local track shown is blank
          // as a workaround we stop the track and enable again if its already in enabled state
          const renableCamera = () => {
            const camera = call?.camera;
            if (!camera) return Promise.resolve();
            return camera
              .disable(true)
              .then(() => camera.enable())
              .catch((e) => {
                logger.warn(
                  'Failed to disable+reenable camera as app came to foreground',
                  e,
                );
              });
          };
          if (Platform.OS === 'android') {
            if (!isCallAliveConfigured()) {
              renableCamera();
            }
          } else {
            renableCamera();
          }
        } else {
          if (cameraDisabledByAppState.current) {
            call?.camera
              ?.resume()
              .then(() => {
                cameraDisabledByAppState.current = false;
                logger.debug('Camera resumed as app came to foreground');
              })
              .catch((e) => {
                logger.warn(
                  'Failed to resume camera as app came to foreground',
                  e,
                );
              });
          }
        }
        appState.current = nextAppState;
      } else if (
        appState.current === 'active' &&
        nextAppState.match(/background/)
      ) {
        const disableCameraIfNeeded = () => {
          if (call?.camera?.state.status === 'enabled') {
            call?.camera
              ?.disable()
              .then(() => {
                cameraDisabledByAppState.current = true;
                logger.debug('Camera disabled by app going to background');
              })
              .catch((e) => {
                logger.warn(
                  'Failed to disable camera as app went to background',
                  e,
                );
              });
          }
        };
        if (Platform.OS === 'android') {
          // in Android, we need to check if we are in PiP mode
          // in PiP mode, we don't want to disable the camera
          if (isAndroid8OrAbove()) {
            // set with an assumption that its enabled so that UI disabling happens faster
            const disablePiP = RxUtils.getCurrentValue(disablePiPMode$);
            isInPiPMode$.next(!disablePiP);
            // if PiP was not enabled anyway, then in the next code we ll set it to false and UI wont be shown anyway
            let isInPiP = false;
            try {
              isInPiP = !!NativeStreamVideoReactNative.isInPiPMode();
            } catch (e) {
              logger.warn('Failed to check PiP mode from native module', e);
            }
            isInPiPMode$.next(isInPiP);
            if (!isInPiP) {
              if (AppState.currentState === 'active') {
                // this is to handle the case that the app became active as soon as it went to background
                // in this case, we dont want to disable the camera
                // this happens on foreground push notifications
                return;
              }
              // check if keep call alive is configured
              // if not, then disable the camera as we are not able to keep the call alive in the background
              if (!isCallAliveConfigured()) {
                disableCameraIfNeeded();
              }
            }
          } else {
            disableCameraIfNeeded();
          }
        } else {
          // shouldDisableIOSLocalVideoOnBackgroundRef is false, if local video is enabled on PiP
          if (shouldDisableIOSLocalVideoOnBackgroundRef.current) {
            disableCameraIfNeeded();
          }
        }
        appState.current = nextAppState;
      }
    };

    // for Android use our custom native module to listen to app state changes
    // because the default react-native AppState listener works for activity and ours works for application process
    if (Platform.OS === 'android') {
      if (!NativeStreamVideoAppLifecycle) {
        logger.warn('StreamVideoAppLifecycle native module is not available');
        return;
      }

      try {
        const initialState = NativeStreamVideoAppLifecycle.getCurrentAppState();
        if (initialState === 'active' || initialState === 'background') {
          appState.current = initialState;
        }
      } catch {
        logger.warn('Failed to get current app state from native module');
      }

      const subscription = NativeStreamVideoAppLifecycle.onAppStateChanged(
        (nextAppState: string) => {
          if (nextAppState === 'active' || nextAppState === 'background') {
            handleAppStateChange(nextAppState);
          }
        },
      );

      return () => {
        subscription.remove();
      };
    }

    // for iOS use the default react-native AppState listener
    const subscription = AppState.addEventListener('change', (nextAppState) => {
      handleAppStateChange(nextAppState);
    });

    return () => {
      subscription.remove();
    };
  }, [call]);

  return null;
};
