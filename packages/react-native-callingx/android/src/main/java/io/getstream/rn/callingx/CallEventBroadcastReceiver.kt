package io.getstream.rn.callingx

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Bundle

class CallEventBroadcastReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val action = intent.action ?: return
    val extras = intent.extras ?: Bundle.EMPTY

    CallEventBus.publish(CallEvent(action, extras))
    // Repository completion events still reach JS, but must not request another disconnect.
    if (intent.getBooleanExtra(CallingxModuleImpl.EXTRA_ALREADY_DISCONNECTED, false)) return
    CallingxClient.getOrNull()?.let {
      it.callEndCoordinator.leaveFromIntent(intent)
    }
  }
}

