package io.getstream.rn.callingx.repo

import android.content.Context
import android.content.SharedPreferences
import android.net.Uri
import io.getstream.rn.callingx.model.Call
import kotlinx.coroutines.CompletableDeferred
import kotlinx.coroutines.cancel
import kotlinx.coroutines.runBlocking
import kotlinx.coroutines.withTimeout
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import org.mockito.Mockito.doAnswer
import org.mockito.Mockito.anyInt
import org.mockito.Mockito.anyString
import org.mockito.Mockito.mock
import org.mockito.Mockito.timeout
import org.mockito.Mockito.verify
import org.mockito.Mockito.`when`
import java.util.Collections

class LegacyCallRepositoryReleaseTest {
    private fun createRepository(): LegacyCallRepository {
        val context = mock(Context::class.java)
        val preferences = mock(SharedPreferences::class.java)
        `when`(context.getSharedPreferences(anyString(), anyInt())).thenReturn(preferences)
        return LegacyCallRepository(context)
    }

    private suspend fun register(repository: LegacyCallRepository, id: String): Call.Registered {
        repository.registerCall(id, "Caller", mock(Uri::class.java), true, false, null)
        return repository.getCall(id)!!
    }

    @Test fun releaseDeliversLastRemovalBeforeClearingListenerAndCallingCompletion() = runBlocking {
        val repository = createRepository()
        val listener = mock(CallRepository.Listener::class.java)
        val events = Collections.synchronizedList(mutableListOf<String>())
        val released = CompletableDeferred<Unit>()
        doAnswer { events.add("removed"); null }
            .`when`(listener).onCallStateChanged("call", Call.None)
        try {
            repository.setListener(listener)
            val call = register(repository, "call")
            verify(listener, timeout(2_000)).onCallStateChanged("call", call)

            repository.release {
                events.add("released")
                released.complete(Unit)
            }
            withTimeout(2_000) { released.await() }

            assertEquals(listOf("removed", "released"), events.toList())
            assertNull(repository._listener)
            assertTrue(repository.calls.value.isEmpty())
        } finally { repository.scope.cancel() }
    }

    @Test fun releaseWhileIdleFinishesObserverWithoutWaitingForGraceTimeout() = runBlocking {
        val repository = createRepository()
        val released = CompletableDeferred<Unit>()
        try {
            repository.setListener(mock(CallRepository.Listener::class.java))
            repository.release { released.complete(Unit) }
            withTimeout(2_000) { released.await() }
            assertNull(repository._listener)
        } finally { repository.scope.cancel() }
    }

    @Test fun observerSurvivesNormalCallEndAndObservesSubsequentCalls() = runBlocking {
        val repository = createRepository()
        val listener = mock(CallRepository.Listener::class.java)
        val released = CompletableDeferred<Unit>()
        try {
            repository.setListener(listener)
            for (id in listOf("first", "second")) {
                val call = register(repository, id)
                verify(listener, timeout(2_000)).onCallStateChanged(id, call)
                assertTrue(repository.endCall(id))
                verify(listener, timeout(2_000)).onCallStateChanged(id, Call.None)
            }
            repository.release { released.complete(Unit) }
            withTimeout(2_000) { released.await() }
        } finally { repository.scope.cancel() }
    }
}
