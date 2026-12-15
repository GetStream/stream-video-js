package io.getstream.rn.callingx

import android.content.Intent
import android.os.Build
import android.os.ParcelUuid
import android.telecom.DisconnectCause
import android.util.Log
import androidx.core.content.ContextCompat
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.Promise
import com.facebook.react.bridge.ReactApplicationContext
import com.facebook.react.bridge.ReadableMap
import com.facebook.react.bridge.WritableArray
import com.facebook.react.bridge.WritableMap
import com.facebook.react.bridge.WritableNativeArray
import com.facebook.react.modules.core.DeviceEventManagerModule
import com.google.firebase.messaging.FirebaseMessaging
import com.streamvideo.reactnative.keepalive.KeepAliveTask
import io.getstream.rn.callingx.model.CallAction
import io.getstream.rn.callingx.notifications.NotificationChannelsManager
import io.getstream.rn.callingx.notifications.NotificationsConfig
import io.getstream.rn.callingx.utils.CallLogStore
import io.getstream.rn.callingx.utils.LifecycleListener
import io.getstream.rn.callingx.utils.SettingsStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.launch

class CallingxModuleImpl(
        private val reactApplicationContext: ReactApplicationContext,
        private val emitNewEvent: (WritableMap) -> Unit
) : CallEventBus.Listener {

    companion object {
        const val TAG = "[Callingx] CallingxModule"

        // Dedicated logcat tag for integrator-facing setup warnings, so an integrator can filter to
        // just these with `adb logcat -s StreamVideoSetup`. Used only for actionable setup issues.
        const val SETUP_TAG = "StreamVideoSetup"

        const val EXTRA_CALL_ID = "call_id"
        const val EXTRA_MUTED = "is_muted"
        const val EXTRA_ON_HOLD = "hold"
        const val EXTRA_DISCONNECT_CAUSE = "disconnect_cause"
        const val EXTRA_ALREADY_DISCONNECTED = "alreadyDisconnected"
        const val EXTRA_SOURCE = "source"
        const val EXTRA_ACTION = "action_name"
        const val EXTRA_DISPLAY_NAME = "display_name"
        const val EXTRA_IS_VIDEO = "is_video"

        // Action names must match intent-filter entries in AndroidManifest.xml
        const val CALL_REGISTERED_ACTION = "io.getstream.CALL_REGISTERED"
        const val CALL_REGISTERED_INCOMING_ACTION = "io.getstream.CALL_REGISTERED_INCOMING"
        const val CALL_ANSWERED_ACTION = "io.getstream.CALL_ANSWERED"
        const val CALL_INACTIVE_ACTION = "io.getstream.CALL_INACTIVE"
        const val CALL_ACTIVE_ACTION = "io.getstream.CALL_ACTIVE"
        const val CALL_MUTED_ACTION = "io.getstream.CALL_MUTED"
        const val CALL_AUDIO_ENDPOINTS_CHANGED_ACTION = "io.getstream.CALL_AUDIO_ENDPOINTS_CHANGED"
        const val CALL_END_ACTION = "io.getstream.CALL_END"
        const val CALL_REGISTRATION_FAILED_ACTION = "io.getstream.CALL_REGISTRATION_FAILED"
        const val CALL_OPTIMISTIC_ACCEPT_ACTION = "io.getstream.ACCEPT_CALL_OPTIMISTIC"
        // Published directly to CallEventBus (not a broadcast), so no manifest intent-filter entry.
        const val CALL_RING_PUSH_ACTION = "io.getstream.CALL_RING_PUSH"
        const val CALL_BACK_ACTION = "io.getstream.CALL_BACK"
        const val CALL_FCM_TOKEN_REFRESH_ACTION = "io.getstream.FCM_TOKEN_REFRESH"
    }

    private var delayedEvents = WritableNativeArray()
    private var isModuleInitialized = false
    private var canSendEvents = false

    private val notificationChannelsManager = NotificationChannelsManager(reactApplicationContext)
    // A session termination must finish even if React invalidates this module during logout.
    private val terminationScope = CoroutineScope(SupervisorJob() + Dispatchers.Main.immediate)

    fun terminateClient(promise: Promise) {
        terminationScope.launch {
            try {
                CallingxClient.terminateExisting()
                promise.resolve(null)
            } catch (e: Exception) {
                promise.reject("TERMINATE_CLIENT_ERROR", e)
            }
        }
    }

    init {
        CallEventBus.subscribe(this)
    }

    fun initialize() {
        debugLog(TAG, "[module] initialize: Initializing module")
        LifecycleListener.register(reactApplicationContext)
    }

    fun invalidate() {
        debugLog(TAG, "[module] invalidate: Invalidating module")

        LifecycleListener.unregister()
        CallRegistrationStore.clearPendingPromises()
        AudioEndpointStore.clearAll()
        CallEventBus.unsubscribe(this)
        isModuleInitialized = false

        // Ideally, invalidation should only end all calls, with client termination optional.
        // For now, terminate the client as a safety net to clean up shared native state.
        // A future refactor may retain the client after ending its calls.
        terminationScope.launch {
            CallingxClient.terminateExisting()
        }
        stopService()
    }

    fun setShouldRejectCallWhenBusy(shouldReject: Boolean) {
        debugLog(
                TAG,
                "[module] setShouldRejectCallWhenBusy: Updating rejectCallWhenBusy to $shouldReject"
        )
        SettingsStore.setShouldRejectCallWhenBusy(reactApplicationContext, shouldReject)
    }

    fun setupAndroid(options: ReadableMap) {
        debugLog(TAG, "[module] setupAndroid: Setting up Android: $options")
        val notificationsConfig =
                NotificationsConfig.saveNotificationsConfig(reactApplicationContext, options)
        notificationChannelsManager.setNotificationsConfig(notificationsConfig)
        notificationChannelsManager.createNotificationChannels()

        val notificationTexts = options.getMap("notificationTexts")
        if (notificationTexts != null) {
            val acceptingText = notificationTexts.getString("accepting")
            val rejectingText = notificationTexts.getString("rejecting")
            debugLog(TAG, "[module] $acceptingText $rejectingText")
            SettingsStore.setOptimisticTexts(
                    reactApplicationContext,
                    acceptingText,
                    rejectingText,
            )
        }

        val skipIncomingPushInForeground =
                options.hasKey("skipIncomingPushInForeground") &&
                        options.getBoolean("skipIncomingPushInForeground")
        SettingsStore.setSkipIncomingPushInForeground(
                reactApplicationContext,
                skipIncomingPushInForeground,
        )

        val callsHistory = options.hasKey("callsHistory") && options.getBoolean("callsHistory")
        SettingsStore.setCallsHistoryEnabled(reactApplicationContext, callsHistory)
        CallBackActivity.setEnabled(reactApplicationContext, callsHistory)
        if (!callsHistory) {
            CallLogStore.clear(reactApplicationContext)
        }

        isModuleInitialized = true
    }

    fun canPostNotifications(): Boolean {
        return notificationChannelsManager.getNotificationStatus().canPost
    }

    fun stopService() {
        debugLog(TAG, "[module] stopService: Stopping CallService explicitly from JS")

        if (!CallService.isRunning) {
            // Starting the service just to stop it would construct (and immediately release) a
            // whole CallRepository, and `startService` from the background can throw on API 26+.
            debugLog(TAG, "[module] stopService: Service is not running, nothing to stop")
            return
        }

        try {
            Intent(reactApplicationContext, CallService::class.java)
                    .apply { action = CallService.ACTION_STOP_SERVICE }
                    .also { reactApplicationContext.startService(it) }
        } catch (e: Exception) {
            Log.e(TAG, "[module] stopService: Failed to stop service: ${e.message}", e)
            throw IllegalStateException("STOP_SERVICE_ERROR: ${e.message}", e)
        }
    }

    fun getInitialEvents(): WritableArray {
        CallEventBus.drainPendingEvents().forEach { onCallEvent(it) }

        // NOTE: writable native array can be consumed only once, think of getting rid from clear
        // event and clear it immediately after getting initial events
        val events = delayedEvents
        debugLog(TAG, "[module] getInitialEvents: Getting initial events: $events")
        canSendEvents = true
        delayedEvents = WritableNativeArray()
        return events
    }

    fun setCurrentCallActive(callId: String) {
        debugLog(TAG, "[module] activateCall: Activating call: $callId")
        executeServiceAction(callId, CallAction.Activate)
    }

    fun displayIncomingCall(
            callId: String,
            phoneNumber: String,
            callerName: String,
            hasVideo: Boolean,
            displayOptions: ReadableMap?,
            promise: Promise
    ) {
        debugLog(
                TAG,
                "[module] displayIncomingCall: Displaying incoming call: $callId, $phoneNumber, $callerName, $hasVideo"
        )
        if (!notificationChannelsManager.getNotificationStatus().canPost) {
            promise.reject("ERROR", "Cannot post notifications")
            return
        }

        CallRegistrationStore.trackCallRegistration(callId, promise)

        try {
            startCallService(
                    CallService.ACTION_INCOMING_CALL,
                    callId,
                    callerName,
                    phoneNumber,
                    hasVideo,
                    displayOptions
            )
        } catch (e: Exception) {
            Log.e(TAG, "[module] displayIncomingCall: Failed to start foreground service: ${e.message}", e)
            CallRegistrationStore.reportRegistrationFail(
                    callId,
                    "START_FOREGROUND_SERVICE_ERROR",
                    e.message,
                    e
            )
        }
    }

    fun answerIncomingCall(callId: String) {
        debugLog(TAG, "[module] answerIncomingCall: Answering call: $callId")
        executeServiceAction(callId, CallAction.Answer)
    }

    fun startCall(
            callId: String,
            phoneNumber: String,
            callerName: String,
            hasVideo: Boolean,
            displayOptions: ReadableMap?,
            promise: Promise
    ) {
        debugLog(
                TAG,
                "[module] startCall: Starting outgoing call: $callId, $phoneNumber, $callerName, $hasVideo, $displayOptions"
        )
        if (!notificationChannelsManager.getNotificationStatus().canPost) {
            promise.reject("ERROR", "Cannot post notifications")
            return
        }

        CallRegistrationStore.trackCallRegistration(callId, promise)

        try {
            startCallService(
                    CallService.ACTION_OUTGOING_CALL,
                    callId,
                    callerName,
                    phoneNumber,
                    hasVideo,
                    displayOptions
            )
        } catch (e: Exception) {
            Log.e(TAG, "[module] startCall: Failed to start foreground service: ${e.message}", e)
            CallRegistrationStore.reportRegistrationFail(
              callId,
              "START_FOREGROUND_SERVICE_ERROR",
              e.message,
              e
          )
        }
    }

    fun updateDisplay(
            callId: String,
            phoneNumber: String,
            callerName: String,
            displayOptions: ReadableMap?
    ) {
        debugLog(TAG, "[module] updateDisplay: Updating display: $callId, $phoneNumber, $callerName")
        if (!notificationChannelsManager.getNotificationStatus().canPost) {
            throw IllegalStateException("ERROR: Cannot post notifications")
        }

        try {
            Intent(reactApplicationContext, CallService::class.java)
                    .apply {
                        this.action = CallService.ACTION_UPDATE_CALL
                        putExtra(CallService.EXTRA_CALL_ID, callId)
                        putExtra(CallService.EXTRA_NAME, callerName)
                        putExtra(CallService.EXTRA_URI, CallService.toTelecomAddress(reactApplicationContext, phoneNumber))
                        putExtra(CallService.EXTRA_IS_VIDEO, true)
                        putExtra(CallService.EXTRA_DISPLAY_OPTIONS, Arguments.toBundle(displayOptions))
                    }
                    .also { reactApplicationContext.startService(it) }
        } catch (e: Exception) {
            Log.e(TAG, "[module] updateDisplay: Failed to start service: ${e.message}", e)
            throw IllegalStateException("START_SERVICE_ERROR: ${e.message}", e)
        }
    }

    fun endCallWithReason(callId: String, reason: Double) {
        debugLog(TAG, "[module] endCallWithReason: Ending call: $callId, $reason")
        val disconnectCause = DisconnectCause(reason.toInt())
      CallingxClient.getOrNull()?.callEndCoordinator?.leave(callId, disconnectCause)
        CallRegistrationStore.removeTrackedCall(callId)
    }

    fun endCall(callId: String) {
        debugLog(TAG, "[module] endCall: Ending call: $callId")
        val disconnectCause = DisconnectCause(DisconnectCause.LOCAL)
      CallingxClient.getOrNull()?.callEndCoordinator?.leave(callId, disconnectCause)
        CallRegistrationStore.removeTrackedCall(callId)
    }

    fun isCallTracked(callId: String): Boolean {
        return CallRegistrationStore.isCallTracked(callId)
    }

    fun hasRegisteredCall(): Boolean {
        return CallRegistrationStore.hasRegisteredCall()
    }

    /** Android backs Telecom audio routing only when the Jetpack Telecom repository is used (API 26+). */
    fun isTelecomBacked(): Boolean = Build.VERSION.SDK_INT >= Build.VERSION_CODES.O

    fun getAvailableAudioEndpoints(callId: String): String {
        return AudioEndpointStore.getSnapshot(callId)
    }

    fun requestAudioEndpointChange(callId: String, endpointId: String) {
        debugLog(TAG, "[module] requestAudioEndpointChange: $callId -> $endpointId")
        val parcelUuid =
                try {
                    ParcelUuid.fromString(endpointId)
                } catch (e: IllegalArgumentException) {
                    throw IllegalArgumentException("INVALID_ENDPOINT_ID: Invalid endpoint id: $endpointId", e)
                }
        executeServiceAction(callId, CallAction.SwitchAudioEndpoint(parcelUuid))
    }

    fun setDefaultAudioDeviceEndpointType(endpointType: String?) {
        debugLog(TAG, "[module] setDefaultAudioDeviceEndpointType: $endpointType")
        AudioEndpointStore.setDefaultEndpointPref(endpointType)
        SettingsStore.setDefaultDeviceEndpointType(reactApplicationContext, endpointType)
    }

    fun getRegisteredCallIds(): WritableArray {
        return Arguments.fromList(CallRegistrationStore.getTrackedCallIds())
    }

    fun setMutedCall(callId: String, isMuted: Boolean) {
        debugLog(TAG, "[module] setMutedCall: Setting muted call: $callId, $isMuted")
        val action = CallAction.ToggleMute(isMuted)
        executeServiceAction(callId, action)
    }

    fun setOnHoldCall(callId: String, isOnHold: Boolean) {
        debugLog(TAG, "[module] setOnHoldCall: Setting on hold call: $callId, $isOnHold")
        val action = if (isOnHold) CallAction.Hold else CallAction.Activate
        executeServiceAction(callId, action)
    }

    fun startBackgroundTask() {
        debugLog(TAG, "[keepalive] startBackgroundTask: requesting the keep-alive task from CallService")
        try {
            Intent(reactApplicationContext, CallService::class.java)
                    .apply {
                        this.action = CallService.ACTION_START_BACKGROUND_TASK
                        putExtra(CallService.EXTRA_TASK_NAME, KeepAliveTask.NAME)
                        putExtra(
                                CallService.EXTRA_TASK_DATA,
                                KeepAliveTask.data(KeepAliveTask.BACKEND_CALLINGX)
                        )
                        // 0 = no timeout: the JS task holds until the keep-alive is released.
                        putExtra(CallService.EXTRA_TASK_TIMEOUT, 0L)
                    }
                    .also { reactApplicationContext.startService(it) }
        } catch (e: Exception) {
            Log.e(TAG, "[module] startBackgroundTask: Failed to start service: ${e.message}", e)
            throw IllegalStateException("START_SERVICE_ERROR: ${e.message}", e)
        }
    }

    fun getFcmToken(promise: Promise) {
        try {
            FirebaseMessaging.getInstance().token
                .addOnSuccessListener { token -> promise.resolve(token) }
                .addOnFailureListener { e ->
                    Log.e(TAG, "[module] getFcmToken: Failed to get FCM token: ${e.message}", e)
                    promise.reject("FCM_TOKEN_ERROR", e.message, e)
                }
        } catch (e: Exception) {
            Log.e(TAG, "[module] getFcmToken: Failed to get FCM token: ${e.message}", e)
            promise.reject("FCM_TOKEN_ERROR", e.message, e)
        }
    }

    /**
     * Finds the FirebaseMessagingService that will actually receive FCM token updates
     * (`onNewToken`) and returns its class name when it is not Stream's own
     * [StreamMessagingService]. Resolves an empty string when Stream's service is the one that
     * receives token updates, or when no service can be found.
     *
     * Stream's service is registered at the lowest priority on purpose, so any other
     * FirebaseMessagingService in the app receives token updates instead. When that happens Stream
     * never hears about a rotated token on its own, and the token on Stream's server only refreshes
     * the next time the app starts, unless the app forwards the token with
     * [StreamMessagingHelper.forwardNewToken]. This lets the SDK warn the integrator about that.
     */
    fun getConflictingFcmServiceName(promise: Promise) {
        try {
            val intent = Intent("com.google.firebase.MESSAGING_EVENT")
                .setPackage(reactApplicationContext.packageName)
            // queryIntentServices returns the matches ordered by priority, highest first, which is
            // the one Firebase delivers token updates to.
            val winner = reactApplicationContext.packageManager
                .queryIntentServices(intent, 0)
                .firstOrNull()
                ?.serviceInfo
                ?.name
            val ours = StreamMessagingService::class.java.name
            if (winner != null && winner != ours) {
                Log.w(
                    SETUP_TAG,
                    "\n" +
                        "════════════════════════════════════════════════════════════\n" +
                        "⚠️  STREAM VIDEO — PUSH SETUP NEEDS ATTENTION\n" +
                        "$winner receives FCM token updates, not Stream.\n" +
                        "Stream's device token will only refresh when the app restarts.\n" +
                        "Fix: call StreamMessagingHelper.forwardNewToken(token) from its onNewToken.\n" +
                        "If you already call StreamMessagingHelper.forwardNewToken(token) from onNewToken, ignore this warning.\n" +
                        "════════════════════════════════════════════════════════════",
                )
                promise.resolve(winner)
            } else {
                promise.resolve("")
            }
        } catch (e: Exception) {
            // This is only a diagnostic, so never fail push setup because of it.
            Log.e(TAG, "[module] getConflictingFcmServiceName: failed: ${e.message}", e)
            promise.resolve("")
        }
    }

    fun fulfillAnswerCallAction(callId: String, didFail: Boolean) {
        // Safety net: if the JS accept failed, end the call in Telecom so it doesn't stay answered with no media.
        if (!didFail || !CallRegistrationStore.isCallTracked(callId)) return
        debugLog(TAG, "[module] fulfillAnswerCallAction: Accept failed, ending call: $callId")
        endCallWithReason(callId, DisconnectCause.ERROR.toDouble())
    }

    fun fulfillEndCallAction(callId: String, didFail: Boolean) {
        // Safety net: if the JS decline failed, end the call in Telecom so it doesn't keep ringing.
        if (!didFail || !CallRegistrationStore.isCallTracked(callId)) return
        debugLog(TAG, "[module] fulfillEndCallAction: Decline failed, ending call: $callId")
        endCallWithReason(callId, DisconnectCause.REJECTED.toDouble())
    }

    fun log(message: String, level: String) {
        when (level) {
            "debug" -> debugLog(TAG, "[module] log: $message")
            "info" -> Log.i(TAG, "[module] log: $message")
            "warn" -> Log.w(TAG, "[module] log: $message")
            "error" -> Log.e(TAG, "[module] log: $message")
        }
    }

    private fun startCallService(
            action: String,
            callId: String,
            callerName: String,
            phoneNumber: String,
            hasVideo: Boolean,
            displayOptions: ReadableMap?
    ) {
        Intent(reactApplicationContext, CallService::class.java)
                .apply {
                    this.action = action
                    putExtra(CallService.EXTRA_CALL_ID, callId)
                    putExtra(CallService.EXTRA_NAME, callerName)
                    putExtra(CallService.EXTRA_URI, CallService.toTelecomAddress(reactApplicationContext, phoneNumber))
                    putExtra(CallService.EXTRA_IS_VIDEO, hasVideo)
                    putExtra(CallService.EXTRA_DISPLAY_OPTIONS, Arguments.toBundle(displayOptions))
                }
                .also { ContextCompat.startForegroundService(reactApplicationContext, it) }
    }

    private fun executeServiceAction(callId: String, action: CallAction) {
        debugLog(TAG, "[module] executeServiceAction: Executing service action: $action")
        Intent(reactApplicationContext, CallService::class.java)
                .apply {
                    this.action = CallService.ACTION_PROCESS_ACTION
                    putExtra(CallService.EXTRA_CALL_ID, callId)
                    putExtra(CallService.EXTRA_ACTION, action)
                }
                .also { reactApplicationContext.startService(it) }
    }

    private fun sendJSEvent(eventName: String, params: WritableMap? = null) {
        if (isModuleInitialized && reactApplicationContext.hasActiveReactInstance() && canSendEvents
        ) {
            val paramsMap =
                    Arguments.createMap().apply {
                        params?.let {
                            it.toHashMap().forEach { key, value ->
                                if (value is Boolean) {
                                    putBoolean(key, value)
                                } else {
                                    putString(key, value.toString())
                                }
                            }
                        }
                    }
            val value =
                    Arguments.createMap().apply {
                        putString("eventName", eventName)
                        putMap("params", paramsMap)
                    }
            emitNewEvent(value)
        } else {
            debugLog(TAG, "[module] sendJSEvent: Queueing event: $eventName, $params")
            Arguments.createMap()
                    .apply {
                        putString("eventName", eventName)
                        putMap("params", params)
                    }
                    .also { delayedEvents.pushMap(it) }
        }
    }

    override fun onCallEvent(event: CallEvent) {
        val action = event.action
        val extras = event.extras
        val callId = extras.getString(EXTRA_CALL_ID)

        val params = Arguments.createMap()
        if (callId != null) {
            params.putString("callId", callId)
        }

        when (action) {
            CALL_REGISTERED_ACTION -> {
                sendJSEvent("didReceiveStartCallAction", params)
                if (callId != null) {
                  CallRegistrationStore.onRegistrationSuccess(callId)
                }
            }
            CALL_REGISTERED_INCOMING_ACTION -> {
                if (callId != null) {
                    CallRegistrationStore.onRegistrationSuccess(callId)
                }
                sendJSEvent("didDisplayIncomingCall", params)
            }
            CALL_REGISTRATION_FAILED_ACTION -> {
                if (callId != null) {
                    CallRegistrationStore.onRegistrationFailed(callId)
                }
            }
            CALL_ANSWERED_ACTION -> {
                if (extras.containsKey(EXTRA_SOURCE)) {
                    params.putString("source", extras.getString(EXTRA_SOURCE))
                }
                sendJSEvent("answerCall", params)
            }
            CALL_END_ACTION -> {
                val source = extras.getString(EXTRA_SOURCE)
                if (source != null) {
                    params.putString("source", source)
                }
                if (source == "app") {
                    if (callId != null) {
                        CallRegistrationStore.removeTrackedCall(callId)
                    }
                }
                params.putString("cause", extras.getString(EXTRA_DISCONNECT_CAUSE))
                sendJSEvent("endCall", params)
            }
            CALL_INACTIVE_ACTION -> {
                params.putBoolean("hold", true)
                sendJSEvent("didToggleHoldCallAction", params)
            }
            CALL_ACTIVE_ACTION -> {
                params.putBoolean("hold", false)
                sendJSEvent("didToggleHoldCallAction", params)
            }
            CALL_MUTED_ACTION -> {
                if (extras.containsKey(EXTRA_MUTED)) {
                    params.putBoolean("muted", extras.getBoolean(EXTRA_MUTED, false))
                }
                sendJSEvent("didPerformSetMutedCallAction", params)
            }
            CALL_AUDIO_ENDPOINTS_CHANGED_ACTION -> {
                sendJSEvent("didChangeAudioRoute", params)
            }
            CALL_RING_PUSH_ACTION -> {
                extras.keySet().forEach { key ->
                    params.putString(key, extras.getString(key))
                }
                sendJSEvent("ringCallPushReceived", params)
            }
            CALL_BACK_ACTION -> {
                extras.getString(EXTRA_DISPLAY_NAME)?.let { params.putString("displayName", it) }
                params.putBoolean("isVideo", extras.getBoolean(EXTRA_IS_VIDEO, false))
                sendJSEvent("callBackRequested", params)
            }
            CALL_FCM_TOKEN_REFRESH_ACTION -> {
                val token = extras.getString(StreamMessagingService.EXTRA_TOKEN)
                if (token != null) {
                    params.putString("token", token)
                }
                sendJSEvent("fcmTokenRefresh", params)
            }
        }
    }
}
