package io.getstream.rn.callingx.repo

import android.content.Context
import android.net.Uri
import android.os.Bundle
import androidx.core.telecom.CallAttributesCompat
import io.getstream.rn.callingx.model.Call
import io.getstream.rn.callingx.model.CallAction
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.launch
import kotlinx.coroutines.cancel
import kotlinx.coroutines.channels.Channel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withTimeout
import org.junit.Assert.*
import org.junit.Test
import org.mockito.Mockito.mock

class CallRepositoryTerminationTest {
    private class Repository :
        CallRepository(mock(Context::class.java)) {
        override fun getTag() = "test"
        override fun setListener(listener: Listener?) { _listener = listener }
        val released = CompletableDeferred<Unit>()
        override fun release(onReleased: () -> Unit) {
            scope.launch {
                endAllCalls()
                _calls.value.values.forEach { it.actionSource.close() }
                finishRelease {
                    clearCalls()
                    released.complete(Unit)
                    onReleased()
                }
            }
        }
        override suspend fun registerCall(
            callId: String, displayName: String, address: Uri,
            isIncoming: Boolean, isVideo: Boolean, displayOptions: Bundle?,
        ) {
            admit(callId)
        }

        suspend fun admit(id: String, pending: Boolean = false): Call.Registered? =
            registrationMutex.withLock {
                Call.Registered(
                    id = id,
                    callAttributes = mock(CallAttributesCompat::class.java),
                    displayOptions = null,
                    isActive = !pending,
                    isOnHold = false,
                    isMuted = false,
                    isPending = pending,
                    errorCode = null,
                    currentCallEndpoint = null,
                    availableCallEndpoints = emptyList(),
                    actionSource = Channel(Channel.BUFFERED),
                ).also { addCall(id, it) }
            }

        fun removeRegistration(call: Call.Registered): Boolean = removeCall(call.id, call.actionSource)

    }

    @Test fun queuesDisconnectsWithoutWaitingForConsumersOrEmptyCallState() = runBlocking {
        val repository = Repository()
        try {
            val active = repository.admit("active")!!
            val pending = repository.admit("pending", pending = true)!!
            assertTrue(repository.endAllCalls())
            assertTrue(active.actionSource.tryReceive().getOrNull() is CallAction.Disconnect)
            assertTrue(pending.actionSource.tryReceive().getOrNull() is CallAction.Disconnect)
            assertEquals(2, repository.calls.value.size)
        } finally { repository.release() }
    }

    @Test fun releaseLetsExistingConsumerFinishInsteadOfCancellingIt() = runBlocking {
        val repository = Repository()
        val resumeConsumer = CompletableDeferred<Unit>()
        try {
            val call = repository.admit("active")!!
            val consumed = CompletableDeferred<Unit>()
            val consumer = repository.scope.launch(start = CoroutineStart.UNDISPATCHED) {
                resumeConsumer.await()
                for (action in call.actionSource) {
                    assertTrue(action is CallAction.Disconnect)
                    consumed.complete(Unit)
                }
            }
            repository.release()
            assertFalse(consumer.isCancelled)
            assertFalse(repository.released.isCompleted)
            assertFalse(consumed.isCompleted)
            resumeConsumer.complete(Unit)
            withTimeout(2_000) {
                consumed.await()
                repository.released.await()
            }
            assertTrue(repository.calls.value.isEmpty())
        } finally {
            resumeConsumer.complete(Unit)
            repository.scope.cancel()
        }
    }

    @Test fun releaseCancelsUnfinishedWorkAfterDefaultTimeout() = runBlocking {
        val repository = Repository()
        val cancelled = CompletableDeferred<Unit>()
        val consumer = repository.scope.launch(start = CoroutineStart.UNDISPATCHED) {
            try {
                awaitCancellation()
            } finally {
                cancelled.complete(Unit)
            }
        }
        try {
            repository.release()
            // Leave room for the default grace period and the cancellation callbacks.
            withTimeout(3_000) {
                cancelled.await()
                repository.released.await()
            }
            assertTrue(consumer.isCancelled)
        } finally { repository.scope.cancel() }
    }

    @Test fun failedDeliveryDoesNotSkipOtherCalls() = runBlocking {
        val repository = Repository()
        try {
            repository.admit("closed")!!.actionSource.close()
            val other = repository.admit("other")!!
            assertFalse(repository.endAllCalls())
            assertTrue(other.actionSource.tryReceive().getOrNull() is CallAction.Disconnect)
        } finally { repository.release() }
    }

    @Test fun emptyRepositoryCanBeTerminatedAgain() = runBlocking {
        val repository = Repository()
        try {
            assertTrue(repository.endAllCalls())
            assertTrue(repository.endAllCalls())
        } finally { repository.release() }
    }

    @Test fun oldRegistrationCleanupDoesNotRemoveReusedCallId() = runBlocking {
        val repository = Repository()
        try {
            val oldCall = repository.admit("reused")!!
            val newCall = repository.admit("reused")!!

            assertFalse(repository.removeRegistration(oldCall))
            assertSame(newCall, repository.getCall("reused"))
            assertTrue(repository.removeRegistration(newCall))
            assertNull(repository.getCall("reused"))
        } finally { repository.scope.cancel() }
    }
}
