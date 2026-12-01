package io.getstream.rn.callingx.repo

import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.telecom.DisconnectCause
import android.util.Log
import androidx.core.telecom.CallAttributesCompat
import androidx.core.telecom.CallEndpointCompat
import io.getstream.rn.callingx.CallRegistrationStore
import io.getstream.rn.callingx.model.Call
import io.getstream.rn.callingx.model.CallAction
import io.getstream.rn.callingx.CallService
import io.getstream.rn.callingx.debugLog
import io.getstream.rn.callingx.utils.SettingsStore
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineName
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.cancel
import kotlinx.coroutines.Job
import kotlinx.coroutines.currentCoroutineContext
import kotlinx.coroutines.withTimeoutOrNull
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.flow.asStateFlow
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.sync.withLock

abstract class CallRepository(protected val context: Context) {

  enum class EventSource {
    APP, SYS
  }

  interface Listener {
    fun onCallStateChanged(callId: String, call: Call)
    fun onIsCallAnswered(callId: String, source: EventSource)
    fun onIsCallDisconnected(callId: String?, cause: DisconnectCause, source: EventSource)
    fun onIsCallInactive(callId: String)
    fun onIsCallActive(callId: String)
    fun onCallRegistered(callId: String, incoming: Boolean)
    fun onMuteCallChanged(callId: String, isMuted: Boolean)

    /**
     * Fired when the current endpoint or the set of available endpoints changes.
     */
    fun onCallAudioEndpointsChanged(callId: String) {}
  }

  private val callsLock = Any()
  protected val _calls: MutableStateFlow<Map<String, Call.Registered>> = MutableStateFlow(emptyMap())
  val calls: StateFlow<Map<String, Call.Registered>> = _calls.asStateFlow()

  internal var _listener: Listener? = null
  private val scopeJob = SupervisorJob()
  internal val scope: CoroutineScope = CoroutineScope(scopeJob + Dispatchers.Default)
  protected val registrationMutex: Mutex = Mutex()

  abstract fun setListener(listener: Listener?)

  /**
   * Begins final repository shutdown without waiting for existing call jobs to finish.
   *
   * [onReleased] lets the client defer its notification and shared-state cleanup until repository
   * work has completed and the repository's remaining state and listener have been cleared.
   */
  abstract fun release(onReleased: () -> Unit = {})

  protected val isReleased = MutableStateFlow(false)

  abstract suspend fun registerCall(
    callId: String,
    displayName: String,
    address: Uri,
    isIncoming: Boolean,
    isVideo: Boolean,
    displayOptions: Bundle?,
  )

  open fun updateCall(
    callId: String,
    displayName: String,
    address: Uri,
    isVideo: Boolean,
    displayOptions: Bundle?,
  ) {
    updateCallById(callId) { copy(displayOptions = displayOptions) }
  }

  fun getCall(callId: String): Call.Registered? = _calls.value[callId]

  fun hasAnyCalls(): Boolean = _calls.value.isNotEmpty()

  fun hasRingingCall(excludeCallId: String? = null): Boolean =
    _calls.value.any { (id, c) -> id != excludeCallId && !c.isPending && c.isIncoming() && !c.isActive }

  fun hasActiveCall(excludeCallId: String? = null): Boolean =
    _calls.value.any { (id, c) -> id != excludeCallId && !c.isPending && c.isActive }

  //this call instance is used to display call notification before the call is registered, this is needed to invoke startForeground method on the service
  public fun getTempCall(callInfo: CallService.CallInfo, incoming: Boolean): Call.Registered {
    val attributes = createCallAttributes(
            displayName = callInfo.name,
            address = callInfo.uri,
            isIncoming = incoming,
            isVideo = callInfo.isVideo
        )

    return Call.Registered(
        id = callInfo.callId,
        isPending = true,
        isActive = false,
        isOnHold = false,
        callAttributes = attributes,
        displayOptions = callInfo.displayOptions,
        isMuted = false,
        errorCode = null,
        currentCallEndpoint = null,
        availableCallEndpoints = emptyList(),
        actionSource = Channel<CallAction>() // Temporary channel, will be replaced by actual registration
    )
  }

  /**
   * Update the state of a specific call applying the transform lambda only if the call is
   * found in the map. Otherwise keep the current state.
   */
  protected fun updateCallById(callId: String, transform: Call.Registered.() -> Call) {
    synchronized(callsLock) {
      val currentMap = _calls.value
      val call = currentMap[callId]
      if (call != null) {
        val updated = call.transform()
        debugLog(
          getTag(),
          "[repository] updateCallById: Call $callId state updated to: ${updated::class.simpleName}"
        )
        _calls.value = if (updated is Call.Registered) {
          currentMap + (callId to updated)
        } else {
          // Call transitioned to non-Registered state (e.g. Unregistered) — remove from map
          currentMap - callId
        }
      } else {
        Log.w(
          getTag(),
          "[repository] updateCallById: Call $callId not found in map, skipping update"
        )
      }
    }
  }

  protected fun addCall(callId: String, call: Call.Registered) {
    synchronized(callsLock) {
      _calls.value = _calls.value + (callId to call)
    }
  }

  protected fun removeCall(callId: String) {
    synchronized(callsLock) {
      _calls.value = _calls.value - callId
    }
  }

  /** A completed registration must not remove a newer registration using the same call ID. */
  protected fun removeCall(callId: String, actionSource: Channel<CallAction>): Boolean =
    synchronized(callsLock) {
      val current = _calls.value
      if (current[callId]?.actionSource !== actionSource) {
        false
      } else {
        _calls.value = current - callId
        true
      }
    }

  protected fun clearCalls() {
    synchronized(callsLock) {
      _calls.value = emptyMap()
    }
  }

  protected fun createCallAttributes(
    displayName: String,
    address: Uri,
    isIncoming: Boolean,
    isVideo: Boolean,
    preferredStartingCallEndpoint: CallEndpointCompat? = null,
  ): CallAttributesCompat {
    return CallAttributesCompat(
      displayName = displayName,
      address = address,
      direction =
        if (isIncoming) {
          CallAttributesCompat.DIRECTION_INCOMING
        } else {
          CallAttributesCompat.DIRECTION_OUTGOING
        },
      callType =
        if (isVideo) {
          CallAttributesCompat.CALL_TYPE_VIDEO_CALL
        } else {
          CallAttributesCompat.CALL_TYPE_AUDIO_CALL
        },
      callCapabilities =
        CallAttributesCompat.SUPPORTS_SET_INACTIVE or
          CallAttributesCompat.SUPPORTS_STREAM or
          CallAttributesCompat.SUPPORTS_TRANSFER,
      preferredStartingCallEndpoint = preferredStartingCallEndpoint,
      // Applied by Telecom on API 36.1+ only. Always set explicitly so that calls never reach
      // the system call log while calls history is disabled.
      isLogExcluded = !SettingsStore.isCallsHistoryEnabled(context),
    )
  }

  protected abstract fun getTag(): String

  /** Queue disconnect requests without waiting for consumers or call state changes. */
  suspend fun endAllCalls(): Boolean = registrationMutex.withLock {
    var delivered = true
    for (call in _calls.value.values) {
      if (!call.processAction(CallAction.Disconnect(DisconnectCause(DisconnectCause.LOCAL)))) {
        Log.w(getTag(), "Could not deliver disconnect for ${call.id}")
        delivered = false
      }
    }
    delivered
  }

  /** Allow existing work to finish, then request cancellation if it exceeds the grace period. */
  protected suspend fun finishRelease(timeoutMs: Long = 1_000L, cleanup: () -> Unit) {
    val releaseJob = currentCoroutineContext()[Job]
    debugLog(getTag(), "[repository] finishRelease: Grace period=${timeoutMs}ms, releaseJob=$releaseJob")
    scopeJob.invokeOnCompletion { cleanup() }
    scopeJob.complete()

    val finished = withTimeoutOrNull(timeoutMs) {
      // The release coroutine is itself a child of scopeJob; do not join ourselves.
      while (true) {
        val child = scopeJob.children.firstOrNull { it !== releaseJob } ?: break
        child.join()
      }
      true
    } ?: false

    if (!finished) {
      Log.w(
        getTag(),
        "Repository release exceeded ${timeoutMs}ms; remainingCallIds=${_calls.value.keys}; cancelling remaining work",
      )
      fun logJob(job: Job, depth: Int) {
        if (job.isCompleted) return
        val name = (job as? CoroutineScope)?.coroutineContext?.get(CoroutineName)?.name ?: "unnamed"
        Log.w(
          getTag(),
          "[repository] unfinishedJob: ${"  ".repeat(depth)}name=$name, job=$job, active=${job.isActive}, cancelled=${job.isCancelled}, completed=${job.isCompleted}",
        )
        job.children.forEach { logJob(it, depth + 1) }
      }
      scopeJob.children.filter { it !== releaseJob }.forEach { logJob(it, 0) }
      scopeJob.cancel()
    } else {
      debugLog(getTag(), "[repository] finishRelease: Existing work finished within ${timeoutMs}ms")
    }
  }

  fun endCall(
    callId: String,
    cause: Int = DisconnectCause.LOCAL,
  ): Boolean {
    val call = _calls.value[callId] ?: return false

    if (call.isPending) {
      CallRegistrationStore.addPendingAction(
        callId,
        CallAction.Disconnect(DisconnectCause(cause)),
      )
      return true
    }

    return call.processAction(
      CallAction.Disconnect(DisconnectCause(cause)),
    )
  }
}

object CallRepositoryFactory {

  @Volatile
  private var instance: CallRepository? = null

  fun getOrCreate(context: Context): CallRepository {
    return instance ?: synchronized(this) {
      instance ?: createRepository(context.applicationContext)
        .also { instance = it }
    }
  }

  fun getExisting(): CallRepository? = instance

  internal fun release(repository: CallRepository, onReleased: () -> Unit = {}) = synchronized(this) {
    if (instance !== repository) return@synchronized
    repository.release(onReleased)
    instance = null
  }

  private fun createRepository(context: Context): CallRepository {
    return if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      TelecomCallRepository(context)
    } else {
      LegacyCallRepository(context)
    }
  }
}
