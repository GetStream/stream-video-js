package io.getstream.rn.callingx.repo

import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.CoroutineStart
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.awaitCancellation
import kotlinx.coroutines.cancel
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import kotlinx.coroutines.yield
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class CallScopeTest {
    @Test fun disconnectFinishesBeforeCollectorsAreCancelledAndSessionCompletes() = runBlocking {
        val repositoryJob = SupervisorJob()
        val repositoryScope = CoroutineScope(repositoryJob + Dispatchers.Default)
        val disconnectStarted = CompletableDeferred<Unit>()
        val allowDisconnect = CompletableDeferred<Unit>()
        val disconnectFinished = CompletableDeferred<Unit>()
        val collectorStopped = CompletableDeferred<Unit>()
        try {
            val session = repositoryScope.launch {
                // AndroidX addCall also waits for all children of its coroutineScope.
                coroutineScope {
                    val callScope = CallScope(coroutineContext, "call")
                    callScope.launch(start = CoroutineStart.UNDISPATCHED) {
                        try {
                            awaitCancellation()
                        } finally {
                            collectorStopped.complete(Unit)
                        }
                    }
                    callScope.launch {
                        disconnectStarted.complete(Unit)
                        allowDisconnect.await()
                        disconnectFinished.complete(Unit)
                        callScope.release()
                    }
                    disconnectFinished.await()
                }
            }
            withTimeout(2_000) { disconnectStarted.await() }
            assertFalse(session.isCompleted)
            assertFalse(collectorStopped.isCompleted)

            allowDisconnect.complete(Unit)
            withTimeout(2_000) { session.join() }

            assertTrue(disconnectFinished.isCompleted)
            assertTrue(collectorStopped.isCompleted)
            assertFalse(session.isCancelled)
            assertTrue(repositoryJob.isActive)
        } finally {
            repositoryScope.cancel()
        }
    }

    @Test fun releasingCollectorsDoesNotCancelSystemDisconnectAcknowledgement() = runBlocking {
        val acknowledged = CompletableDeferred<Unit>()
        withTimeout(2_000) {
            coroutineScope {
                val callScope = CallScope(coroutineContext, "call")
                callScope.launch(start = CoroutineStart.UNDISPATCHED) { awaitCancellation() }
                // AndroidX invokes system callbacks as siblings of our collectors.
                launch {
                    callScope.release()
                    yield()
                    acknowledged.complete(Unit)
                }
                acknowledged.await()
            }
        }
        assertTrue(acknowledged.isCompleted)
    }

    @Test fun releasingOldRegistrationDoesNotCancelReusedCallId() = runBlocking {
        val repositoryJob = SupervisorJob()
        val context = coroutineContext + repositoryJob
        val oldScope = CallScope(context, "reused")
        val newScope = CallScope(context, "reused")
        try {
            val oldCollector = oldScope.launch(start = CoroutineStart.UNDISPATCHED) { awaitCancellation() }
            val newCollector = newScope.launch(start = CoroutineStart.UNDISPATCHED) { awaitCancellation() }

            oldScope.release()
            withTimeout(2_000) { oldCollector.join() }

            assertTrue(oldCollector.isCancelled)
            assertTrue(newCollector.isActive)
            assertTrue(repositoryJob.isActive)
        } finally {
            repositoryJob.cancel()
        }
    }
}
