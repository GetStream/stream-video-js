package io.getstream.rn.callingx.repo

import kotlin.coroutines.CoroutineContext
import kotlinx.coroutines.CoroutineName
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job

/** Owns only the SDK collectors for one registration attempt. */
internal class CallScope(parentContext: CoroutineContext, callId: String) : CoroutineScope {
    private val job = Job(parentContext[Job])
    override val coroutineContext = parentContext + job + CoroutineName("call-scope:$callId")

    fun release() {
        job.cancel()
    }
}
