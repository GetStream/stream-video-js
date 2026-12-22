package io.getstream.rn.callingx.utils

import io.getstream.rn.callingx.debugLog

/**
 * The ring id (`ring_id`) of the latest ring push per call cid.
 *
 * Written natively as soon as a ring push arrives, before any JS runs, so the id is not lost while
 * JS boots. JS removes it as soon as a call takes it, or when a call that has the same id is left;
 * native only replaces entries and evicts the oldest one past [CAPACITY]. Kept in memory for the process
 * lifetime, and deliberately not cleared on a JS teardown or with the Telecom call: the end of a
 * call reaches JS after its native teardown, and JS still needs the id then.
 */
object RingIdStore {

    private const val TAG = "[Callingx] RingIdStore"
    internal const val CAPACITY = 25
    internal const val KEY_RING_ID = "ring_id"

    /** Insertion-ordered (oldest first), for eviction. Guarded by itself. */
    private val ringIds = LinkedHashMap<String, String>()

    /** Stores the ring id for the cid, replacing an older one. An empty value is ignored. */
    fun put(callId: String, ringId: String?) {
        if (callId.isEmpty() || ringId.isNullOrEmpty()) return
        synchronized(ringIds) {
            // re-insert so a replaced entry becomes the newest
            ringIds.remove(callId)
            ringIds[callId] = ringId
            while (ringIds.size > CAPACITY) {
                ringIds.remove(ringIds.keys.first())
            }
        }
        debugLog(TAG, "put: callId=$callId ringId=$ringId")
    }

    fun get(callId: String): String? = synchronized(ringIds) { ringIds[callId] }

    /**
     * Removes the cid's entry if it still holds [expected], so a newer ring's id survives.
     * @return whether the entry was removed.
     */
    fun remove(callId: String, expected: String): Boolean {
        val removed =
            synchronized(ringIds) {
                if (ringIds[callId] != expected) return@synchronized false
                ringIds.remove(callId)
                true
            }
        if (removed) debugLog(TAG, "remove: callId=$callId ringId=$expected")
        return removed
    }

    internal fun clear() = synchronized(ringIds) { ringIds.clear() }
}
