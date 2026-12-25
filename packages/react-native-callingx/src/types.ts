import type { EventListener } from './EventManager';

export type DefaultDeviceEndpointType = 'speaker' | 'earpiece';

/** Generic Telecom audio endpoint type names (Android). */
export type AudioEndpointType =
  'earpiece' | 'speaker' | 'wired_headset' | 'bluetooth' | 'unknown';

/** A single Telecom audio endpoint. `id` is opaque and passed back to select it. */
export type AudioEndpoint = {
  id: string;
  name: string;
  type: AudioEndpointType;
};

/** Snapshot of the Telecom audio endpoints for a call. */
export type AudioEndpointsSnapshot = {
  endpoints: AudioEndpoint[];
  currentEndpoint: AudioEndpoint | null;
};

export interface ICallingxModule {
  /**
   * Whether the module can post call notifications. Android only. iOS always returns true.
   * Returns true when:
   * - The incoming notification channel is enabled,
   * - The ongoing notification channel is enabled,
   * - And on Android 12 and below: app notifications are enabled in system settings.
   * CallStyle is exempt from the POST_NOTIFICATIONS permission on Android 13+ when self-managing calls.
   * @returns The boolean value.
   */
  get canPostNotifications(): boolean;
  get isOngoingCallsEnabled(): boolean;
  get isSetup(): boolean;
  /**
   * Whether audio routing on this device is backed by the Jetpack Telecom stack.
   * Android: true on API 26+. iOS: always false.
   */
  get isTelecomBacked(): boolean;

  /**
   * Setup the module. This method must be called before any other method.
   * For iOS, the module will setup CallKit / LiveCommunicationKit parameters.
   *    See: {@link InternalIOSOptions}
   * For Android, the module will create notification channels.
   *    See: {@link InternalAndroidOptions}
   * @param options - The options to setup the callingx module. See {@link CallingExpOptions}
   */
  setup(options: CallingExpOptions): void;

  /**
   * Set whether to reject calls when the user is busy.
   * The value is used in iOS native module to prevent calls registration in the system call UI when the user is busy.
   * @param shouldReject - Whether to reject calls when the user is busy.
   */
  setShouldRejectCallWhenBusy(shouldReject: boolean): void;

  /**
   * Set the default audio endpoint applied when the OS activates the call's audio session.
   * - iOS: applied next time the system activates the session.
   * - Android (Telecom): applied once when the call becomes active and no wired/bluetooth
   *   device is connected.
   * Sticky preference.
   */
  setDefaultAudioDeviceEndpointType(
    endpointType: DefaultDeviceEndpointType,
  ): void;

  /**
   * Call ids currently registered with the native calling module (Android Telecom).
   * Empty on iOS.
   */
  getRegisteredCallIds(): string[];

  /**
   * Get the current Telecom audio endpoints for a call (Android).
   * Returns an empty snapshot on iOS, for unknown calls, or on native errors.
   */
  getAvailableAudioEndpoints(callId: string): AudioEndpointsSnapshot;

  /**
   * Request a Telecom audio-endpoint change by endpoint id (Android). No-op on iOS.
   * Runs synchronously; throws if the native call fails.
   */
  requestAudioEndpointChange(callId: string, endpointId: string): void;
  /**
   * Get the initial events. This method is used to get the initial events from the app launch.
   * The events are queued and can be retrieved after the module is setup.
   * IMPORTANT: After the events are retrieved, new events will be sent to the event listeners.
   * @returns The initial events.
   */
  getInitialEvents(): EventData[];

  /**
   * Get the initial voip events. This method is used to get the initial voip events from the app launch.
   * The events are queued and can be retrieved after the module is setup.
   * IMPORTANT: After the events are retrieved, new events will be sent to the event listeners.
   * @returns The initial voip events.
   */
  getInitialVoipEvents(): VoipEventData[];

  displayIncomingCall(
    callId: string,
    phoneNumber: string,
    callerName: string,
    hasVideo: boolean,
  ): Promise<void>;
  /**
   * Runs synchronously; throws if the native call fails.
   */
  answerIncomingCall(callId: string): void;

  startCall(
    callId: string,
    phoneNumber: string,
    callerName: string,
    hasVideo: boolean,
  ): Promise<void>;

  /** @internal */
  registerIOSCall?(
    callId: string,
    phoneNumber: string,
    callerName: string,
    hasVideo: boolean,
    incoming: boolean,
  ): Promise<{
    answer: () => Promise<boolean>;
    end: (reason: EndCallReason) => void;
  } | null>;

  /**
   * Set the current call active. This method is used to set the current call active.
   * This method is used to activate the call that was registered with {@link startCall}.
   * Runs synchronously; throws if the native call fails.
   * @param callId - The call id.
   */
  setCurrentCallActive(callId: string): void;

  /**
   * Runs synchronously; throws if the native call fails.
   */
  updateDisplay(
    callId: string,
    phoneNumber: string,
    callerName: string,
    incoming: boolean,
  ): void;

  /**
   * Check if the call is tracked in the native calling module.
   * @param callId - The call id.
   * @returns The boolean value.
   */
  isCallTracked(callId: string): boolean;

  /**
   * The ring id (`ring_id`) of the latest ring push for the call. Stored natively as soon as the
   * push arrives, so it is available however late JS starts. Kept until {@link clearRingId}.
   * @param callId - The call id.
   * @returns The ring id, or `undefined` when no ring push for the call carried one.
   */
  getRingId(callId: string): string | undefined;

  /**
   * Removes the call's ring id once a call has taken it. Does nothing if a newer ring push has
   * replaced it in the meantime.
   * @param callId - The call id.
   * @param ringId - The ring id the call used.
   */
  clearRingId(callId: string, ringId: string): void;

  /**
   * Check if there is a registered call.
   * @returns The boolean value.
   */
  hasRegisteredCall(): boolean;

  /**
   * End the call with a reason. This method is used to end the call with a reason.
   * Note: In general invoking this method will trigger the call end event.
   * But, in case of iOS, when the call is ended with the reason 'local', the call end event will not be triggered.
   * Runs synchronously; throws if the native call fails.
   * @param callId - The call id.
   * @param reason - The reason.
   */
  endCallWithReason(callId: string, reason: EndCallReason): void;

  /**
   * Runs synchronously; throws if the native call fails.
   */
  setMutedCall(callId: string, isMuted: boolean): void;

  /**
   * Runs synchronously; throws if the native call fails.
   */
  setOnHoldCall(callId: string, isOnHold: boolean): void;

  /**
   * Start the keep-alive HeadlessJS task on the call service, starting the service if needed.
   * Ignored while a task is already running. No-op on iOS.
   * Runs synchronously; throws if the native call fails.
   * @internal Used by the Video SDK's keep-alive, which registers the task and owns its lifetime.
   */
  startBackgroundTask(): void;

  /**
   * Returns the current FCM device token (Android). Resolves an empty string on iOS.
   */
  getFcmToken(): Promise<string>;

  /**
   * Fulfill or fail a pending CXAnswerCallAction on iOS.
   * Must be called after starting the JS-side joining process (e.g: without awaiting for call.join() to complete)
   * On Android, a failed answer action ends the call in Telecom if it is still tracked.
   * @param callId - The call id.
   * @param didFail - If true, calls action.fail(); otherwise calls action.fulfill().
   */
  fulfillAnswerCallAction(callId: string, didFail: boolean): void;

  /**
   * Fulfill or fail a pending CXEndCallAction on iOS.
   * Must be called after completetion of the JS-side processing (e.g: after call.leave() is done).
   * On Android, a failed end action ends the call in Telecom if it is still tracked.
   * @param callId - The call id.
   * @param didFail - If true, calls action.fail(); otherwise calls action.fulfill().
   */
  fulfillEndCallAction(callId: string, didFail: boolean): void;

  registerVoipToken(): void;

  /**
   * Marks whether the VoIP token was registered with the backend for a logged-in user.
   * iOS-only; no-op on Android.
   *
   * The native PushKit registration at app launch (`voipRegistration()` in the AppDelegate)
   * only runs while this is `true`. Set it after the token was added for a user and clear it
   * on logout, so a reinstall doesn't revive a token still bound to a previous user.
   * @param registered - Whether the token is registered for a logged-in user.
   */
  setVoipTokenRegistered(registered: boolean): void;

  /**
   * Asks the Android call service to stop. Android-only; no-op on iOS.
   * Runs synchronously; throws if the native call fails.
   *
   * This is a *request*, not a command: the service hosts every call, so it stays alive while any
   * call is registered or in the middle of being registered. Use {@link endCallWithReason} to tear
   * down an individual call — this method never ends calls, and never dismisses their
   * notifications.
   */
  stopService(): void;
  /**
   * @internal Used by the SDK during logout. Applications should call
   * `StreamVideoClient.disconnectUser()` to log out.
   */
  terminateClient(): Promise<void>;

  /**
   * Single entry point for adding event listeners.
   * Automatically routes to the appropriate manager based on event type.
   *
   * @param eventName - The event name (EventName or VoipEventName)
   * @param callback - The callback function that receives the event parameters
   * @returns An object with a remove method to unsubscribe from the event
   */
  addEventListener<T extends EventName | VoipEventName>(
    eventName: T,
    callback: EventListener<
      T extends EventName
        ? EventParams[T]
        : T extends VoipEventName
          ? VoipEventParams[T]
          : never
    >,
  ): { remove: () => void };

  log(message: string, level: 'debug' | 'info' | 'warn' | 'error'): void;
}

export type InternalIOSOptions = {
  supportsVideo?: boolean;
  maximumCallsPerCallGroup?: number;
  maximumCallGroups?: number;
  handleType?: 'generic' | 'number' | 'phone' | 'email';
  /**
   * Sound to play when an incoming call is received. Must be a valid sound resource name in the project.
   * @default '' (no sound)
   */
  sound?: string;
  /**
   * Image to display when an incoming call is received. Must be a valid image resource name in the project.
   * @default '' (no image)
   */
  imageName?: string;
  /**
   * Enable calls history. When enabled, the call will be added to the calls history.
   * Call-back from Recents (`callBackRequested`) works with CallKit only, not with `useLiveCommunicationKit`.
   * @default false
   */
  callsHistory?: boolean;
  /**
   * iOS: time in ms after which an incoming call that is still unanswered is ended
   * natively as unanswered (shown as a missed call), including calls reported from
   * VoIP pushes. Set to 0 to disable.
   * @default 60000 (1 minute)
   */
  displayCallTimeout?: number;
  /**
   * Whether to enable ongoing calls.
   * @default false
   */
  enableOngoingCalls?: boolean;
  /**
   * When true, ringing pushes that arrive while the app is in the foreground
   * are not shown by the system call UI. The push is still delivered to JS via
   * `voipNotificationReceived`, so the app must show its own ringing UI.
   * Background pushes are unaffected. Requires iOS 26.4+; no-op on older
   * versions.
   * @default false
   */
  skipIncomingPushInForeground?: boolean;
  /**
   * Default audio endpoint when the system activates the session.
   * `'earpiece'` omits `.defaultToSpeaker` for voice-only call UX.
   */
  defaultDeviceEndpointType?: DefaultDeviceEndpointType;
  /**
   * @experimental Use Apple LiveCommunicationKit (iOS 17.4+) instead of CallKit for the system call UI.
   * On iOS versions below 17.4 CallKit is used. Read once per app launch: a change takes effect on the next launch.
   * @default false
   */
  useLiveCommunicationKit?: boolean;
};
type iOSOptions = Omit<
  InternalIOSOptions,
  'maximumCallsPerCallGroup' | 'maximumCallGroups' | 'handleType'
>;

export type InternalAndroidOptions = {
  /**
   * Incoming channel configuration.
   * @default { id: 'incoming_calls_channel', name: 'Incoming calls', sound: '', vibration: false }
   */
  incomingChannel?: {
    id?: string;
    name?: string;
    sound?: string;
    vibration?: boolean;
  };
  /**
   * Ongoing channel configuration.
   * @default { id: 'ongoing_calls_channel', name: 'Ongoing calls' }
   */
  ongoingChannel?: {
    id?: string;
    name?: string;
  };
  /**
   * Texts used for call state notifications while the system is connecting or declining the call.
   * If not provided, platform defaults will be used.
   */
  notificationTexts?: {
    /**
     * Text shown while optimistically accepting a call.
     * @default "Connecting..."
     */
    accepting?: string;
    /**
     * Text shown while optimistically rejecting a call.
     * @default "Declining..."
     */
    rejecting?: string;
  };
  /**
   * Whether to enable ongoing calls.
   * @default false
   */
  enableOngoingCalls?: boolean;
  /**
   * When true, incoming call push notifications (call.ring) will not be displayed
   * as a notification when the app is in the foreground.
   * @default false
   */
  skipIncomingPushInForeground?: boolean;
  /**
   * Enable calls history. When enabled, the call will be added to the system call log.
   * Requires Android 16 QPR2 (API 36.1) or newer and a dialer that shows VoIP calls;
   * no-op on older versions. Tapping a call log entry opens the app.
   * @default false
   */
  callsHistory?: boolean;
  /**
   * Default audio endpoint for Telecom-managed calls on Android.
   * Applied at call registration as `CallAttributesCompat.preferredStartingCallEndpoint`
   * Note: Works only before the call is registered.
   * @default 'speaker'
   */
  defaultDeviceEndpointType?: DefaultDeviceEndpointType;
};
type AndroidOptions = InternalAndroidOptions & NotificationTransformers;

export type NotificationTransformers = {
  titleTransformer?: (memberName: string, incoming: boolean) => string;
};

export type CallingExpOptions = {
  ios?: iOSOptions;
  android?: AndroidOptions;
  /**
   * Whether to reject calls when the user is busy.
   * @default false
   */
  shouldRejectCallWhenBusy?: boolean;
};

export type InfoDisplayOptions = {
  displayTitle?: string;
};

export type EventData = {
  [K in EventName]: { eventName: K; params: EventParams[K] };
}[EventName];

export type VoipEventData = {
  [K in VoipEventName]: { eventName: K; params: VoipEventParams[K] };
}[VoipEventName];

export type EventName =
  | 'answerCall'
  | 'endCall'
  | 'didDisplayIncomingCall'
  | 'didToggleHoldCallAction'
  | 'didChangeAudioRoute'
  | 'didAudioInterruption'
  | 'didReceiveStartCallAction'
  | 'didPerformSetMutedCallAction'
  | 'didPerformDTMFAction'
  | 'didActivateAudioSession'
  | 'didDeactivateAudioSession'
  | 'providerReset'
  | 'ringCallPushReceived'
  | 'callBackRequested'
  | 'fcmTokenRefresh';

export type RingCallPushPayload = {
  call_cid?: string;
  sender?: string;
  type?: string;
  created_by_id?: string;
  created_by_display_name?: string;
  call_display_name?: string;
  receiver_id?: string;
  /** The id of this ring of the call, sent back when the call is accepted, declined or joined. */
  ring_id?: string;
  video?: string;
  version?: string;
};

export type IOSAudioInterruptionEvent = {
  source: 'callingx';
  phase: 'began' | 'ended';
  reason?: 'default' | 'builtInMicMuted' | 'routeDisconnected' | (string & {});
  shouldResume?: boolean;
};

export type EventParams = {
  answerCall: {
    callId: string;
    source: 'app' | 'sys';
  };
  endCall: {
    callId: string;
    cause: string;
    source: 'app' | 'sys';
  };
  didDisplayIncomingCall: {
    callId: string;
  };
  didToggleHoldCallAction: {
    callId: string;
    hold: boolean;
  };
  didPerformSetMutedCallAction: {
    callId: string;
    muted: boolean;
  };
  didPerformDTMFAction: {
    callId: string;
    digits: string;
  };
  didChangeAudioRoute: undefined;
  didAudioInterruption: IOSAudioInterruptionEvent;
  didReceiveStartCallAction: {
    callId: string;
  };
  didActivateAudioSession: undefined;
  didDeactivateAudioSession: undefined;
  providerReset: {
    callCids: string[];
  };
  ringCallPushReceived: RingCallPushPayload;
  callBackRequested: CallBackRequestedParams;
  /** Fired on Android when Firebase rotates the device's FCM token. */
  fcmTokenRefresh: {
    token: string;
  };
};

/**
 * Sent when the user taps a call entry in the system call history (Android call log, iOS
 * Recents) to call back. Requires `callsHistory`. The app decides how to call back.
 */
export type CallBackRequestedParams = {
  callId: string; // cid of the call the history entry belongs to
  displayName?: string;
  isVideo: boolean;
};

export type VoipEventName =
  'voipNotificationsRegistered' | 'voipNotificationReceived';

export type VoipEventParams = {
  voipNotificationsRegistered: {
    token: string;
  };
  voipNotificationReceived: {
    aps: {
      'thread-id': string;
      'mutable-content': number;
      alert: {
        title: string;
      };
      category: string;
      sound: string;
    };
    stream: {
      sender: string;
      created_by_id: string;
      body: string;
      title: string;
      call_display_name: string;
      created_by_display_name: string;
      version: string;
      type: string;
      receiver_id: string;
      call_cid: string;
      ring_id?: string;
      video: string;
    };
  };
};

/**
 * The reason for ending a call. These values are mapped to platform-specific
 * constants on each platform:
 * - iOS: `CXCallEndedReason` (CallKit) / `Conversation.EndedReason` (LiveCommunicationKit)
 * - Android: `DisconnectCause` (Telecom)
 *
 * @see https://developer.apple.com/documentation/livecommunicationkit/conversation/endedreason
 * @see https://developer.android.com/reference/android/telecom/DisconnectCause
 */
export type EndCallReason =
  /** Call ended by the local user (e.g., hanging up). */
  | 'local'
  /** Call ended by the remote party, or outgoing call was not answered. */
  | 'remote'
  /** Call was rejected/declined by the user. */
  | 'rejected'
  /** Remote party was busy. */
  | 'busy'
  /** Call was answered on another device. */
  | 'answeredElsewhere'
  /** No response to an incoming call. */
  | 'missed'
  /** Call failed due to an error (e.g., network issue). */
  | 'error'
  /** Call was canceled before the remote party could answer. */
  | 'canceled'
  /** Call restricted (e.g., airplane mode, dialing restrictions). */
  | 'restricted'
  /** Unknown or unspecified disconnect reason. */
  | 'unknown';
