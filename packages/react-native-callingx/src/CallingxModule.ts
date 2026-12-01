import { Platform } from 'react-native';
import NativeCallingModule from './NativeCallingx';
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
  type CallBackRequestedParams,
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

  // `callBackRequested` is held until the first listener subscribes, moved to pending from getInitialEvents.
  private callBackListeners = new Set<EventListener<CallBackRequestedParams>>();
  private pendingCallBack: CallBackRequestedParams | undefined;
  private isCallBackSubscribed = false;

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
        callsHistory = defaultAndroidOptions.callsHistory,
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
        callsHistory,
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

    this.subscribeCallBack();
    this._isSetup = true;
  };

  private subscribeCallBack = (): void => {
    if (this.isCallBackSubscribed) return;
    this.isCallBackSubscribed = true;
    this.eventManager.addListener('callBackRequested', (params) =>
      this.dispatchCallBack(params as unknown as CallBackRequestedParams),
    );
  };

  private dispatchCallBack = (params: CallBackRequestedParams): void => {
    if (this.callBackListeners.size === 0) {
      this.pendingCallBack = params;
      return;
    }
    this.callBackListeners.forEach((listener) => listener(params));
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

  getAvailableAudioEndpoints = (callId: string): AudioEndpointsSnapshot => {
    const empty: AudioEndpointsSnapshot = {
      endpoints: [],
      currentEndpoint: null,
    };
    if (Platform.OS !== 'android') {
      return empty;
    }
    try {
      return JSON.parse(
        NativeCallingModule.getAvailableAudioEndpoints(callId),
      ) as AudioEndpointsSnapshot;
    } catch {
      return empty;
    }
  };

  requestAudioEndpointChange = (callId: string, endpointId: string): void => {
    if (Platform.OS !== 'android') {
      return;
    }
    NativeCallingModule.requestAudioEndpointChange(callId, endpointId);
  };

  getInitialEvents = (): EventData[] => {
    this.subscribeCallBack();
    const events = NativeCallingModule.getInitialEvents() as EventData[];
    return events.filter((event) => {
      if (event.eventName !== 'callBackRequested') return true;
      this.dispatchCallBack(event.params);
      return false;
    });
  };

  getInitialVoipEvents = (): VoipEventData[] => {
    return NativeCallingModule.getInitialVoipEvents() as VoipEventData[];
  };

  //activates call that was registered with the telecom stack
  setCurrentCallActive = (callId: string): void => {
    NativeCallingModule.setCurrentCallActive(callId);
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

  answerIncomingCall = (callId: string): void => {
    NativeCallingModule.answerIncomingCall(callId);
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
  ): void => {
    const displayOptions: InfoDisplayOptions = {
      displayTitle: this.titleTransformer(callerName, incoming),
    };
    NativeCallingModule.updateDisplay(
      callId,
      phoneNumber,
      callerName,
      displayOptions,
    );
  };

  endCallWithReason = (callId: string, reason: EndCallReason): void => {
    const reasons =
      Platform.OS === 'ios' ? iosEndCallReasonMap : androidEndCallReasonMap;

    if (Platform.OS === 'ios' && reason === 'local') {
      NativeCallingModule.endCall(callId);
      return;
    }

    NativeCallingModule.endCallWithReason(callId, reasons[reason]);
  };

  isCallTracked = (callId: string): boolean => {
    return NativeCallingModule.isCallTracked(callId);
  };

  hasRegisteredCall = (): boolean => {
    return NativeCallingModule.hasRegisteredCall();
  };

  setMutedCall = (callId: string, isMuted: boolean): void => {
    NativeCallingModule.setMutedCall(callId, isMuted);
  };

  setOnHoldCall = (callId: string, isOnHold: boolean): void => {
    NativeCallingModule.setOnHoldCall(callId, isOnHold);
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

  acquireBackgroundTask = (owner: string): void => {
    if (Platform.OS !== 'android' || this.terminationPromise) {
      return;
    }

    // A new owner means we keep the task alive — cancel any pending debounced stop.
    if (this._keepAliveStopTimer) {
      clearTimeout(this._keepAliveStopTimer);
      this._keepAliveStopTimer = undefined;
    }

    this._keepAliveOwners.add(owner);

    try {
      // Native start is idempotent for running tasks, so we call in unconditionally, avoiding
      // potential stale owner leaks.
      NativeCallingModule.startBackgroundTask(HEADLESS_TASK_NAME, 0);
    } catch (e) {
      this._keepAliveOwners.delete(owner);
      if (this._keepAliveOwners.size === 0) {
        this._keepAliveResolve?.();
        this._keepAliveResolve = undefined;
      }
      // Re-throw so the caller can log/handle and retry.
      throw e;
    }
  };

  releaseBackgroundTask = (owner: string): void => {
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

  getFcmToken = async (): Promise<string> => {
    if (Platform.OS !== 'android') {
      return '';
    }
    return NativeCallingModule.getFcmToken();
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

  setVoipTokenRegistered = (registered: boolean): void => {
    NativeCallingModule.setVoipTokenRegistered(registered);
  };

  stopService = (): void => {
    NativeCallingModule.stopService();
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
    this._keepAliveOwners.clear();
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
    if (eventName === 'callBackRequested') {
      const listener = callback as EventListener<CallBackRequestedParams>;
      this.subscribeCallBack();
      this.callBackListeners.add(listener);
      const pending = this.pendingCallBack;
      if (pending) {
        this.pendingCallBack = undefined;
        listener(pending);
      }
      return {
        remove: () => {
          this.callBackListeners.delete(listener);
        },
      };
    }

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
