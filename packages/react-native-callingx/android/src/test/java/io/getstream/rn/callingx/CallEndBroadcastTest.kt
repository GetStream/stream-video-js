package io.getstream.rn.callingx

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.telecom.DisconnectCause
import io.getstream.rn.callingx.model.Call
import io.getstream.rn.callingx.notifications.CallNotificationManager
import io.getstream.rn.callingx.repo.CallRepository
import org.junit.After
import org.junit.Assert.assertEquals
import org.junit.Before
import org.junit.Test
import org.mockito.Mockito.mock
import org.mockito.Mockito.mockConstruction
import org.mockito.Mockito.times
import org.mockito.Mockito.verify
import org.mockito.Mockito.verifyNoInteractions
import org.mockito.Mockito.`when`

class CallEndBroadcastTest {
    private val context = mock(Context::class.java)
    private val client = mock(CallingxClient::class.java)
    private val coordinator = mock(CallEndCoordinator::class.java)
    private val jsListener = mock(CallEventBus.Listener::class.java)
    private val instanceField = CallingxClient::class.java.getDeclaredField("instance").apply {
        isAccessible = true
    }
    private var previousClient: Any? = null

    @Before fun setUp() {
        previousClient = instanceField.get(null)
        instanceField.set(null, client)
        `when`(client.callEndCoordinator).thenReturn(coordinator)
        CallEventBus.subscribe(jsListener)
        CallEventBus.drainPendingEvents()
    }

    @After fun tearDown() {
        CallEventBus.unsubscribe(jsListener)
        instanceField.set(null, previousClient)
    }

    private fun endIntent(alreadyDisconnected: Boolean = false): Intent {
        val intent = mock(Intent::class.java)
        `when`(intent.action).thenReturn(CallingxModuleImpl.CALL_END_ACTION)
        `when`(intent.extras).thenReturn(mock(Bundle::class.java))
        `when`(intent.getStringExtra(CallingxModuleImpl.EXTRA_CALL_ID)).thenReturn("reused")
        `when`(intent.getBooleanExtra(CallingxModuleImpl.EXTRA_ALREADY_DISCONNECTED, false))
            .thenReturn(alreadyDisconnected)
        `when`(intent.getStringExtra(CallingxModuleImpl.EXTRA_SOURCE)).thenReturn("sys")
        `when`(intent.getStringExtra(CallingxModuleImpl.EXTRA_DISCONNECT_CAUSE)).thenReturn("rejected")
        return intent
    }

    @Test fun repositoryMarksCompletionForBothAppAndSystemDisconnects() {
        val cause = mock(DisconnectCause::class.java)
        `when`(cause.code).thenReturn(DisconnectCause.REJECTED)
        for (source in CallRepository.EventSource.entries) {
            val extras = mock(Bundle::class.java)
            val listener = CallRepositoryListener(
                callRepository = mock(CallRepository::class.java),
                notificationManager = mock(CallNotificationManager::class.java),
                registeringCallIds = mutableSetOf(),
                actionProcessingLock = Any(),
                updateCallNotification = { _, _ -> },
                onCallRemoved = {},
                publishCallEventToJS = { action, buildExtras ->
                    assertEquals(CallingxModuleImpl.CALL_END_ACTION, action)
                    buildExtras(extras)
                },
            )

            listener.onIsCallDisconnected("reused", cause, source)

            verify(extras).putBoolean(CallingxModuleImpl.EXTRA_ALREADY_DISCONNECTED, true)
            verify(extras).putString(CallingxModuleImpl.EXTRA_CALL_ID, "reused")
            verify(extras).putString(CallingxModuleImpl.EXTRA_SOURCE, source.name.lowercase())
        }
    }

    @Test fun repositoryCompletionReachesJsWithoutStartingAnotherDisconnectWaiter() {
        val extras = mock(Bundle::class.java)
        val cause = mock(DisconnectCause::class.java)
        `when`(cause.code).thenReturn(DisconnectCause.REJECTED)
        val listener = CallRepositoryListener(
            callRepository = mock(CallRepository::class.java),
            notificationManager = mock(CallNotificationManager::class.java),
            registeringCallIds = mutableSetOf(),
            actionProcessingLock = Any(),
            updateCallNotification = { _, _ -> },
            onCallRemoved = {},
            publishCallEventToJS = { action, buildExtras ->
                buildExtras(extras)
                CallEventBus.publish(CallEvent(action, extras))
            },
        )

        listener.onIsCallDisconnected("reused", cause, CallRepository.EventSource.APP)

        verify(jsListener).onCallEvent(CallEvent(CallingxModuleImpl.CALL_END_ACTION, extras))
        verifyNoInteractions(coordinator)
    }

    @Test fun notificationEndCommandReachesJsWithoutEndingTheCallNatively() {
        val intent = endIntent()

        CallEventBroadcastReceiver().onReceive(context, intent)

        verify(jsListener).onCallEvent(CallEvent(CallingxModuleImpl.CALL_END_ACTION, intent.extras!!))
        // JS declines first and ends the Telecom call from its leave.
        verifyNoInteractions(coordinator)
    }

    private fun optimisticReceiver(service: CallService): BroadcastReceiver =
        CallService::class.java.getDeclaredField("optimisticNotificationReceiver").let { field ->
            field.isAccessible = true
            field.get(service) as BroadcastReceiver
        }

    private fun serviceWithClient(): CallService = CallService().also { service ->
        CallService::class.java.getDeclaredField("client").apply {
            isAccessible = true
            set(service, client)
        }
    }

    private fun receiveOptimisticEnd(service: CallService, intent: Intent) {
        // Android framework constructors are stubs in local unit tests.
        mockConstruction(DisconnectCause::class.java) { cause, construction ->
            `when`(cause.code).thenReturn(construction.arguments()[0] as Int)
        }.use {
            optimisticReceiver(service).onReceive(context, intent)
        }
    }

    @Test fun lateRepositoryCompletionCannotOptimisticallyRejectAReusedIncomingCall() {
        val repository = mock(CallRepository::class.java)
        val notifications = mock(CallNotificationManager::class.java)
        val call = mock(Call.Registered::class.java)
        `when`(client.callRepository).thenReturn(repository)
        `when`(client.notificationManager).thenReturn(notifications)
        `when`(client.serviceState).thenReturn(CallServiceState())
        `when`(repository.getCall("reused")).thenReturn(call)
        `when`(call.isIncoming()).thenReturn(true)
        val service = serviceWithClient()

        receiveOptimisticEnd(service, endIntent(alreadyDisconnected = true))

        verifyNoInteractions(repository, notifications)
    }

    @Test fun notificationDeclineStillRunsOptimisticRejection() {
        val repository = mock(CallRepository::class.java)
        val notifications = mock(CallNotificationManager::class.java)
        val call = mock(Call.Registered::class.java)
        `when`(client.callRepository).thenReturn(repository)
        `when`(client.notificationManager).thenReturn(notifications)
        `when`(client.serviceState).thenReturn(CallServiceState())
        `when`(repository.getCall("reused")).thenReturn(call)
        `when`(call.isIncoming()).thenReturn(true)
        val service = serviceWithClient()

        receiveOptimisticEnd(service, endIntent())

        verify(notifications).stopRingtone()
        verify(notifications).setOptimisticState("reused", CallNotificationManager.OptimisticState.REJECTING)
        verify(notifications).updateCallNotification("reused", call)
        // Only the optimistic check looks the call up: a native Disconnect via processAction would
        // look it up a second time. Telecom is ended by JS once it has declined the call.
        verify(repository, times(1)).getCall("reused")
    }
}
