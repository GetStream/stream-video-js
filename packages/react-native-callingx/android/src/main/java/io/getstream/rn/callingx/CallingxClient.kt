package io.getstream.rn.callingx

import android.content.Context
import android.content.Intent
import android.util.Log
import android.telecom.DisconnectCause
import androidx.core.app.NotificationManagerCompat
import io.getstream.rn.callingx.model.Call
import io.getstream.rn.callingx.notifications.CallNotificationManager
import io.getstream.rn.callingx.repo.CallRepositoryFactory
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.Job
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineName
import kotlinx.coroutines.launch

/** Owns shared native call resources until explicitly destroyed. */
internal class CallingxClient private constructor(val context: Context) {
    companion object {
        @Volatile private var instance: CallingxClient? = null
        private val terminationMutex = Mutex()

        fun getOrCreate(context: Context): CallingxClient = synchronized(this) {
            instance ?: CallingxClient(context.applicationContext).also { instance = it }
        }

        fun getOrNull(): CallingxClient? = instance

        // Called on Main. Capture the instance before waiting so a duplicate termination
        // cannot release a different client created after the first termination completes.
        suspend fun terminateExisting(): Boolean {
            val client = synchronized(this) { instance } ?: return true
            return terminationMutex.withLock {
                if (instance !== client) return@withLock true
                client.isTerminating = true
                client.callEndCoordinator.release()
              val callIds = buildList {
                addAll(CallRegistrationStore.getTrackedCallIds())
                addAll(client.callRepository.calls.value.keys)
                addAll(client.serviceState.registeringCallIds)
              }.toSet()
                client.destroy(callIds)
                true
            }
        }
    }

    private val applicationContext = context.applicationContext
    val notificationManager = CallNotificationManager(context)
    val callRepository = CallRepositoryFactory.getOrCreate(context)
    val serviceState = CallServiceState()
    val callEndCoordinator = CallEndCoordinator(applicationContext)

    private var attachedService: CallService? = null
    @Volatile var isTerminating = false
        private set

    val repositoryListener = callRepository._listener ?: CallRepositoryListener(
            callRepository = callRepository,
            notificationManager = notificationManager,
            registeringCallIds = serviceState.registeringCallIds,
            actionProcessingLock = serviceState.actionProcessingLock,
            updateCallNotification = ::updateRegisteredCallNotification,
            onCallRemoved = ::onRepositoryCallRemoved,
            sendBroadcastEvent = ::sendBroadcastEvent,
    ).also { callRepository.setListener(it) }

    /** End this client's calls while retaining shared native resources for reuse. */
    fun endCalls() {
        val callIds = buildSet {
            addAll(callRepository.calls.value.keys)
            addAll(serviceState.registeringCallIds)
            addAll(CallRegistrationStore.getTrackedCallIds())
        }
      val disconnectCause = DisconnectCause(DisconnectCause.LOCAL)
        callIds.forEach { callId ->
            callEndCoordinator.leave(callId, disconnectCause)
        }
    }

    fun registerCall(callInfo: CallService.CallInfo, incoming: Boolean): Job =
        callRepository.scope.launch(CoroutineName("register-call:${callInfo.callId}")) {
            try {
                callRepository.registerCall(
                    callInfo.callId,
                    callInfo.name,
                    callInfo.uri,
                    incoming,
                    callInfo.isVideo,
                    callInfo.displayOptions,
                )
            } catch (e: CancellationException) {
                debugLog(
                    "[Callingx] CallingxClient",
                    "Registration cancelled for ${callInfo.callId}",
                )
                CallRegistrationStore.removeTrackedCall(callInfo.callId)
            } catch (e: Exception) {
                Log.e(
                    "[Callingx] CallingxClient",
                    "Registration failed for ${callInfo.callId}",
                    e,
                )
                sendBroadcastEvent(CallingxModuleImpl.CALL_REGISTRATION_FAILED_ACTION) {
                    putExtra(CallingxModuleImpl.EXTRA_CALL_ID, callInfo.callId)
                }
                CallRegistrationStore.removeTrackedCall(callInfo.callId)
                // Remove before the idle check, otherwise it prevents stopping.
                serviceState.registeringCallIds.remove(callInfo.callId)
                onRegistrationFailed(callInfo.callId)
            } finally {
                // Backstop for registrations that never reached onCallRegistered.
                serviceState.registeringCallIds.remove(callInfo.callId)
            }
        }

    @Synchronized
    private fun onRegistrationFailed(callId: String) {
        attachedService?.let { service ->
            service.repromoteForegroundIfNeeded(callId)
            service.stopServiceIfIdle()
        }
    }

    @Synchronized
    fun attachService(service: CallService) {
        if (!isTerminating) attachedService = service
    }

    @Synchronized
    fun detachService(service: CallService) {
        if (attachedService === service) attachedService = null
    }

    @Synchronized
    private fun updateRegisteredCallNotification(callId: String, call: Call.Registered) {
        val service = attachedService ?: return
        val notificationId = notificationManager.getOrCreateNotificationId(callId)
        if (service.isInForeground) {
            notificationManager.updateCallNotification(callId, call)
        } else {
            notificationManager.resetOptimisticState(callId)
            // Recover the foreground anchor if an earlier promotion failed or was removed.
            val notification = notificationManager.createNotification(callId, call)
            service.startForegroundSafely(callId, notificationId, notification)
        }
    }

    @Synchronized
    private fun onRepositoryCallRemoved(callId: String) {
        val service = attachedService
        service?.repromoteForegroundIfNeeded(callId)
        if (!callRepository.hasRingingCall()) notificationManager.stopRingtone()
        service?.stopServiceIfIdle()
    }

    internal fun sendBroadcastEvent(action: String, applyParams: Intent.() -> Unit = {}) {
        applicationContext.sendBroadcast(Intent(action).apply {
            setPackage(applicationContext.packageName)
            applyParams(this)
        })
    }

    /** Retire the client now; detach service/listener references after native release completes. */
    private fun destroy(callIds: Set<String>) = synchronized(Companion) {
        if (instance !== this) return@synchronized

        val idsToClear = buildSet {
            addAll(callIds)
            addAll(callRepository.calls.value.keys)
            addAll(serviceState.registeringCallIds)
        }
        CallRepositoryFactory.release(callRepository) {
            onRepositoryReleased(idsToClear)
        }
        instance = null
    }

    private fun onRepositoryReleased(callIds: Set<String>) {
        synchronized(serviceState.actionProcessingLock) {
            callIds.forEach { callId ->
                CallRegistrationStore.discardCallState(callId)
                AudioEndpointStore.clear(callId)
            }
            notificationManager.cancelAllNotifications()
            notificationManager.stopRingtone()
            serviceState.registeringCallIds.clear()
        }
        synchronized(this) {
            // Also covers an idle release or the five-second cancellation fallback.
            attachedService?.stopServiceIfIdle()
            attachedService = null
        }
    }
}
