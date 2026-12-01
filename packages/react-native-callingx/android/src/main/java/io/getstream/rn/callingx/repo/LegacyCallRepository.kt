package io.getstream.rn.callingx.repo

import android.content.Context
import android.net.Uri
import android.os.Bundle
import android.telecom.DisconnectCause
import android.util.Log
import io.getstream.rn.callingx.model.Call
import io.getstream.rn.callingx.CallRegistrationStore
import io.getstream.rn.callingx.debugLog
import io.getstream.rn.callingx.model.CallAction
import kotlinx.coroutines.Job
import kotlinx.coroutines.CoroutineName
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.flow.consumeAsFlow
import kotlinx.coroutines.flow.collect
import kotlinx.coroutines.flow.combine
import kotlinx.coroutines.flow.onEach
import kotlinx.coroutines.flow.takeWhile
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.withLock

class LegacyCallRepository(context: Context) : CallRepository(context) {

    companion object {
        private const val TAG = "[Callingx] LegacyCallRepository"
    }

    private var observeCallsJob: Job? = null

    override fun getTag(): String = TAG

    override fun setListener(listener: Listener?) {
        this._listener = listener
        observeCallsJob?.cancel()
        observeCallsJob = scope.launch(CoroutineName("observe-calls")) {
            var previousCalls: Map<String, Call.Registered> = emptyMap()
            try {
                calls.combine(isReleased) { currentCalls, released -> currentCalls to released }
                    .onEach { (currentCalls, _) ->
                        // Notify about changes per call
                        for ((callId, call) in currentCalls) {
                            _listener?.onCallStateChanged(callId, call)
                        }
                        for ((callId, _) in previousCalls) {
                            if (!currentCalls.containsKey(callId)) {
                                _listener?.onCallStateChanged(callId, Call.None)
                            }
                        }
                        previousCalls = currentCalls
                    }
                    // Deliver removals before ending observation, including release while idle.
                    .takeWhile { (currentCalls, released) -> !released || currentCalls.isNotEmpty() }
                    .collect()
            } catch (e: Exception) {
                Log.e(TAG, "[repository] setListener: Error collecting call state", e)
            }
        }
    }

    /**
     * Starts final repository shutdown without immediately cancelling call-action consumers.
     *
     * Release can run while `CallService` is still alive. Clearing the call map first would discard
     * call tracking before disconnect requests are handled, and cancelling [scope] immediately could
     * abort those requests. Cancelling observation or detaching the listener early would suppress
     * the final call-removal callbacks that let the service stop when idle.
     *
     * New registrations are rejected, disconnects are requested, then action channels are closed
     * so queued actions can drain. Existing jobs get a five-second grace period before cancellation
     * is requested. The listener and remaining calls are cleared when the repository job completes.
     *
     * [onReleased] was added because this method returns before shutdown completes. It lets
     * `CallingxClient` defer notification and shared-state cleanup, plus service detachment, until
     * repository work has finished. The repository cannot be reused after release; repeated
     * requests are ignored, including their callbacks.
     *
     * @param onReleased Invoked after the repository job completes and final state is cleared.
     *   The callback is not guaranteed to run on the main thread.
     */
    override fun release(onReleased: () -> Unit) {
        // This job and the existing call consumers survive service/client teardown.
        scope.launch(CoroutineName("release-repository")) {
            // Let any registration already inserting a call finish before signalling release.
            val started = registrationMutex.withLock { isReleased.compareAndSet(false, true) }
            if (!started) return@launch
            endAllCalls()
            _calls.value.values.forEach { it.actionSource.close() }
            finishRelease {
                observeCallsJob = null
                _listener = null
                clearCalls()
                onReleased()
            }
        }
    }

    override suspend fun registerCall(
            callId: String,
            displayName: String,
            address: Uri,
            isIncoming: Boolean,
            isVideo: Boolean,
            displayOptions: Bundle?,
    ) = registrationMutex.withLock {
        if (isReleased.value) return@withLock
        // Check if this specific call is already registered
        if (_calls.value.containsKey(callId)) {
            Log.w(
                    TAG,
                    "[repository] registerCall: Call $callId already registered, ignoring duplicate"
            )
            return@withLock
        }

        val attributes = createCallAttributes(displayName, address, isIncoming, isVideo)
        val actionSource = Channel<CallAction>(Channel.BUFFERED)

        val registeredCall = Call.Registered(
                id = callId,
                isPending = false,
                isActive = false,
                isOnHold = false,
                callAttributes = attributes,
                displayOptions = displayOptions,
                isMuted = false,
                errorCode = null,
                currentCallEndpoint = null,
                availableCallEndpoints = emptyList(),
                actionSource = actionSource,
        )

        addCall(callId, registeredCall)
        _listener?.onCallRegistered(callId, isIncoming)

        // Process actions without telecom SDK
        scope.launch(CoroutineName("call-actions:$callId")) {
            try {
                actionSource.consumeAsFlow().collect { action -> processActionLegacy(callId, action) }
            } catch (e: Exception) {
                Log.e(TAG, "[repository] registerCall: Error consuming actions for $callId", e)
            }
        }
    }

    override fun updateCall(
        callId: String,
        displayName: String,
        address: Uri,
        isVideo: Boolean,
        displayOptions: Bundle?,
    ) {
        super.updateCall(callId, displayName, address, isVideo, displayOptions)
    }

    private fun processActionLegacy(callId: String, action: CallAction) {
        when (action) {
            is CallAction.Answer -> {
                updateCallById(callId) { copy(isActive = true, isOnHold = false) }
                val call = _calls.value[callId]
                if (call != null) {
                    _listener?.onIsCallAnswered(callId, EventSource.APP)
                }
            }
            is CallAction.Disconnect -> {
                val call = _calls.value[callId]
                if (call != null) {
                    call.actionSource.close()
                    removeCall(callId)
                    _listener?.onIsCallDisconnected(
                            callId,
                            action.cause,
                            EventSource.APP
                    )
                }
            }
            is CallAction.ToggleMute -> {
                updateCallById(callId) { copy(isMuted = action.isMute) }
            }
            // Handle other actions...
            else -> {
                /* No-op for unsupported actions */
            }
        }
    }

}
