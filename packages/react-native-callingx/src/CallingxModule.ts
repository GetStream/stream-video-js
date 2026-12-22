import { Platform } from 'react-native';
import NativeCallingModule from './spec/NativeCallingx';
import {
  HEADLESS_TASK_NAME,
  registerHeadlessTask,
  setHeadlessTask,
} from './utils/headlessTask';
import { EventManager } from './EventManager';
import type { EventListener } from './EventManager';
import {
  type ICallingxModule,
  type InfoDisplayOptions,
  type EndCallReason,
  type EventData,
  type EventName,
  type EventParams,
  type CallingExpOptions,
  type DefaultDeviceEndpointType,
  type AudioEndpointsSnapshot,
  type VoipEventName,
  type VoipEventParams,
  type VoipEventData,
} from './types';
import {
  androidEndCallReasonMap,
  defaultAndroidOptions,
  defaultiOSOptions,
  iosEndCallReasonMap,
} from './utils/constants';
import { isVoipEvent } from './utils/utils';

class CallingxModule implements ICallingxModule {
  // Grace period for the debounced keep-alive stop: a re-acquire within this window (e.g. the
  // ringing-push -> keep-alive hand-off) cancels the stop and reuses the running task.
  private static readonly KEEP_ALIVE_STOP_DEBOUNCE_MS = 2000;

  private _isSetup = false;
  private _isOngoingCallsEnabled = {
    android: false,
    ios: false,
  };
  // Ref-counted keep-alive ownership over the single native background-task slot.
  // This prevents one caller from tearing down the task another still needs.
  private _keepAliveOwners = new Set<string>();
  private _keepAliveResolve: (() => void) | undefined;
  // Pending debounced stop. When the last owner releases we defer the actual stop briefly; a
  // re-acquire within the window cancels it and reuses the running task. This keeps the task
  // continuous across the ringing-push -> keep-alive hand-off.
  private _keepAliveStopTimer: ReturnType<typeof setTimeout> | undefined;
  private terminationPromise: Promise<void> | undefined;

  private titleTransformer: (memberName: string, incoming: boolean) => string =
    (memberName: string) => memberName;

  private eventManager: EventManager<EventName, EventParams> =
    new EventManager();
  private voipEventManager: EventManager<VoipEventName, VoipEventParams> =
    new EventManager();

  get canPostNotifications(): boolean {
    if (Platform.OS !== 'android') {
      return true;
    }

    return NativeCallingModule.canPostNotifications();
  }

  get isOngoingCallsEnabled(): boolean {
    return Platform.OS === 'ios'
      ? this._isOngoingCallsEnabled.ios
      : this._isOngoingCallsEnabled.android;
  }

  get isSetup(): boolean {
    return this._isSetup;
  }

  get isTelecomBacked(): boolean {
    if (Platform.OS !== 'android') {
      return false;
    }
    return NativeCallingModule.isTelecomBacked();
  }

  setup = (options: CallingExpOptions): void => {
    if (this._isSetup) {
      return;
    }

    this._isOngoingCallsEnabled = {
      android: options.android?.enableOngoingCalls ?? false,
      ios: options.ios?.enableOngoingCalls ?? false,
    };
    this.setShouldRejectCallWhenBusy(options.shouldRejectCallWhenBusy ?? false);

    if (Platform.OS === 'ios') {
      NativeCallingModule.setupiOS({ ...defaultiOSOptions, ...options.ios });
      if (options.ios?.defaultDeviceEndpointType) {
        NativeCallingModule.setDefaultAudioDeviceEndpointType(
          options.ios.defaultDeviceEndpointType,
        );
      }
    }

    if (Platform.OS === 'android') {
      const {
        titleTransformer,
        incomingChannel,
        ongoingChannel,
        notificationTexts,
        skipIncomingPushInForeground = false,
        defaultDeviceEndpointType,
      } = options.android ?? {};

      this.titleTransformer =
        titleTransformer ?? ((memberName: string) => memberName);

      const notificationsConfig = {
        incomingChannel: {
          ...defaultAndroidOptions.incomingChannel,
          ...(incomingChannel ?? {}),
        },
        ongoingChannel: {
          ...defaultAndroidOptions.ongoingChannel,
          ...(ongoingChannel ?? {}),
        },
        notificationTexts,
        skipIncomingPushInForeground,
      };

      if (
        notificationsConfig.incomingChannel.id ===
        notificationsConfig.ongoingChannel.id
      ) {
        throw new Error('Incoming and outgoing channel IDs cannot be the same');
      }

      NativeCallingModule.setupAndroid(notificationsConfig);

      if (defaultDeviceEndpointType) {
        NativeCallingModule.setDefaultAudioDeviceEndpointType(
          defaultDeviceEndpointType,
        );
      }

      registerHeadlessTask();
      setHeadlessTask(this.keepAliveHoldTask);
    }

    this._isSetup = true;
  };

  setShouldRejectCallWhenBusy = (shouldReject: boolean): void => {
    NativeCallingModule.setShouldRejectCallWhenBusy(shouldReject);
  };

  setDefaultAudioDeviceEndpointType = (
    endpointType: DefaultDeviceEndpointType,
  ): void => {
    NativeCallingModule.setDefaultAudioDeviceEndpointType(endpointType);
  };

  getRegisteredCallIds = (): string[] => {
    if (Platform.OS !== 'android') {
      return [];
    }
    return NativeCallingModule.getRegisteredCallIds();
  };

  getAvailableAudioEndpoints = async (
    callId: string,
  ): Promise<AudioEndpointsSnapshot> => {
    const empty: AudioEndpointsSnapshot = {
      endpoints: [],
      currentEndpoint: null,
    };
    if (Platform.OS !== 'android') {
      return empty;
    }
    try {
      const json = await NativeCallingModule.getAvailableAudioEndpoints(callId);
      return JSON.parse(json) as AudioEndpointsSnapshot;
    } catch {
      return empty;
    }
  };

  requestAudioEndpointChange = (
    callId: string,
    endpointId: string,
  ): Promise<void> => {
    if (Platform.OS !== 'android') {
      return Promise.resolve();
    }
    return NativeCallingModule.requestAudioEndpointChange(callId, endpointId);
  };

  getInitialEvents = (): EventData[] => {
    return NativeCallingModule.getInitialEvents() as EventData[];
  };

  getInitialVoipEvents = (): VoipEventData[] => {
    return NativeCallingModule.getInitialVoipEvents() as VoipEventData[];
  };

  //activates call that was registered with the telecom stack
  setCurrentCallActive = (callId: string): Promise<void> => {
    return NativeCallingModule.setCurrentCallActive(callId);
  };

  displayIncomingCall = (
    callId: string,
    phoneNumber: string,
    callerName: string,
    hasVideo: boolean,
  ): Promise<void> => {
    if (this.terminationPromise) {
      return Promise.reject(new Error('Callingx client is terminating'));
    }
    const displayOptions: InfoDisplayOptions = {
      displayTitle: this.titleTransformer(callerName, true),
    };
    return NativeCallingModule.displayIncomingCall(
      callId,
      phoneNumber,
      callerName,
      hasVideo,
      displayOptions,
    );
  };

  answerIncomingCall = (callId: string): Promise<void> => {
    return NativeCallingModule.answerIncomingCall(callId);
  };

  //registers call with the telecom stack
  startCall = (
    callId: string,
    phoneNumber: string,
    callerName: string,
    hasVideo: boolean,
  ): Promise<void> => {
    if (this.terminationPromise) {
      return Promise.reject(new Error('Callingx client is terminating'));
    }
    const displayOptions: InfoDisplayOptions = {
      displayTitle: this.titleTransformer(callerName, false),
    };
    return NativeCallingModule.startCall(
      callId,
      phoneNumber,
      callerName,
      hasVideo,
      displayOptions,
    );
  };

  updateDisplay = (
    callId: string,
    phoneNumber: string,
    callerName: string,
    incoming: boolean,
  ): Promise<void> => {
    const displayOptions: InfoDisplayOptions = {
      displayTitle: this.titleTransformer(callerName, incoming),
    };
    return NativeCallingModule.updateDisplay(
      callId,
      phoneNumber,
      callerName,
      displayOptions,
    );
  };

  endCallWithReason = (
    callId: string,
    reason: EndCallReason,
  ): Promise<void> => {
    const reasons =
      Platform.OS === 'ios' ? iosEndCallReasonMap : androidEndCallReasonMap;

    if (Platform.OS === 'ios' && reason === 'local') {
      return NativeCallingModule.endCall(callId);
    }

    return NativeCallingModule.endCallWithReason(callId, reasons[reason]);
  };

  isCallTracked = (callId: string): boolean => {
    return NativeCallingModule.isCallTracked(callId);
  };

  getRingId = (callId: string): string | undefined => {
    return NativeCallingModule.getRingId(callId) || undefined;
  };

  clearRingId = (callId: string, ringId: string): void => {
    NativeCallingModule.clearRingId(callId, ringId);
  };

  hasRegisteredCall = (): boolean => {
    return NativeCallingModule.hasRegisteredCall();
  };

  setMutedCall = (callId: string, isMuted: boolean): Promise<void> => {
    return NativeCallingModule.setMutedCall(callId, isMuted);
  };

  setOnHoldCall = (callId: string, isOnHold: boolean): Promise<void> => {
    return NativeCallingModule.setOnHoldCall(callId, isOnHold);
  };

  private keepAliveHoldTask = (): Promise<void> =>
    new Promise<void>((resolve) => {
      if (this._keepAliveOwners.size === 0 && !this._keepAliveStopTimer) {
        resolve();
        return;
      }
      this._keepAliveResolve = () => {
        this.log(
          '[headless] Releasing callingx keep-alive background task',
          'info',
        );
        resolve();
      };
    });

  acquireBackgroundTask = async (owner: string): Promise<void> => {
    if (Platform.OS !== 'android' || this.terminationPromise) {
      return;
    }

    // A new owner means we keep the task alive — cancel any pending debounced stop.
    if (this._keepAliveStopTimer) {
      clearTimeout(this._keepAliveStopTimer);
      this._keepAliveStopTimer = undefined;
    }

    const owners = this._keepAliveOwners;
    owners.add(owner);

    try {
      // Native start is idempotent for running tasks, so we call in unconditionally, avoiding
      // potential stale owner leaks.
      await NativeCallingModule.startBackgroundTask(HEADLESS_TASK_NAME, 0);
    } catch (e) {
      // A previous session's async start may reject after the next session has acquired the task.
      if (owners !== this._keepAliveOwners) throw e;
      owners.delete(owner);
      if (owners.size === 0) {
        this._keepAliveResolve?.();
        this._keepAliveResolve = undefined;
      }
      // Re-throw so the caller can log/handle and retry.
      throw e;
    }
  };

  releaseBackgroundTask = async (owner: string): Promise<void> => {
    if (Platform.OS !== 'android') {
      return;
    }
    if (!this._keepAliveOwners.delete(owner)) {
      return;
    }
    if (this._keepAliveOwners.size > 0 || this._keepAliveStopTimer) {
      return;
    }
    // Last owner released — defer the actual stop. A re-acquire within the window (e.g. the
    // ringing-push -> keep-alive hand-off) cancels this and reuses the still-running task, avoiding
    // a stop/restart race on the single native task slot.
    this._keepAliveStopTimer = setTimeout(() => {
      this._keepAliveStopTimer = undefined;
      if (this._keepAliveOwners.size > 0) {
        return;
      }
      this._keepAliveResolve?.();
      this._keepAliveResolve = undefined;
    }, CallingxModule.KEEP_ALIVE_STOP_DEBOUNCE_MS);
  };

  fulfillAnswerCallAction = (callId: string, didFail: boolean): void => {
    NativeCallingModule.fulfillAnswerCallAction(callId, didFail);
  };

  fulfillEndCallAction = (callId: string, didFail: boolean): void => {
    NativeCallingModule.fulfillEndCallAction(callId, didFail);
  };

  registerVoipToken = (): void => {
    NativeCallingModule.registerVoipToken();
  };

  stopService = (): Promise<void> => {
    return NativeCallingModule.stopService();
  };

  /**
   * @internal Invoked by the SDK during logout to request native client cleanup.
   */
  terminateClient = (): Promise<void> => {
    if (Platform.OS !== 'android') return Promise.resolve();
    if (this.terminationPromise) return this.terminationPromise;

    if (this._keepAliveStopTimer) {
      clearTimeout(this._keepAliveStopTimer);
      this._keepAliveStopTimer = undefined;
    }
    this._keepAliveOwners = new Set();
    this._keepAliveResolve?.();
    this._keepAliveResolve = undefined;

    this.terminationPromise = Promise.resolve()
      .then(() => NativeCallingModule.terminateClient())
      .finally(() => {
        this.terminationPromise = undefined;
      });
    return this.terminationPromise;
  };

  addEventListener = <T extends EventName | VoipEventName>(
    eventName: T,
    callback: EventListener<
      T extends EventName
        ? EventParams[T]
        : T extends VoipEventName
          ? VoipEventParams[T]
          : never
    >,
  ): { remove: () => void } => {
    type ManagerType = EventManager<EventName | VoipEventName, any>;

    const manager: ManagerType = (
      isVoipEvent(eventName) ? this.voipEventManager : this.eventManager
    ) as ManagerType;

    manager.addListener(eventName, callback as any);

    return {
      remove: () => {
        manager.removeListener(eventName, callback as any);
      },
    };
  };

  log = (message: string, level: 'debug' | 'info' | 'warn' | 'error'): void => {
    NativeCallingModule.log(message, level);
  };
}

const module = new CallingxModule();
export default module;
