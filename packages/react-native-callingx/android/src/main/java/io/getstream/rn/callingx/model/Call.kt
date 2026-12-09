package io.getstream.rn.callingx.model

import android.os.Bundle
import android.telecom.DisconnectCause
import androidx.core.telecom.CallAttributesCompat
import androidx.core.telecom.CallEndpointCompat
import io.getstream.rn.callingx.debugLog
import kotlinx.coroutines.channels.Channel

/**
 * Custom representation of a call state.
 */
sealed class Call {

    /**
     * There is no current or past calls in the stack
     */
    object None : Call()

    /**
     * A pending or registered Telecom call and its current state.
     */
    data class Registered(
        val id: String,
        val callAttributes: CallAttributesCompat,
        val displayOptions: Bundle?,
        val isActive: Boolean,
        val isOnHold: Boolean,
        val isMuted: Boolean,
        val isPending: Boolean,
        val errorCode: Int?,
        val currentCallEndpoint: CallEndpointCompat?,
        val availableCallEndpoints: List<CallEndpointCompat>,
        internal val actionSource: Channel<CallAction>,
    ) : Call() {

        /**
         * @return true if it's an incoming registered call, false otherwise
         */
        fun isIncoming() = callAttributes.direction == CallAttributesCompat.DIRECTION_INCOMING

        /**
         * Attempts to queue an action for the call session.
         *
         * @return true if the channel accepted the action; this does not confirm processing.
         */
        fun processAction(action: CallAction): Boolean {
            val delivered = actionSource.trySend(action).isSuccess
            if (action is CallAction.Disconnect) {
                debugLog(
                    "[Callingx] Call",
                    "[repository] processAction[$id]: Disconnect queued=$delivered, pending=$isPending, cause=${action.cause.code}",
                )
            }
            return delivered
        }
    }

    /**
     * Represent a previously registered call that was disconnected
     */
    data class Unregistered(
        val id: String,
        val callAttributes: CallAttributesCompat,
        val disconnectCause: DisconnectCause,
    ) : Call()
}
