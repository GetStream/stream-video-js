package io.getstream.rn.callingx

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.os.Bundle

class CallEventBroadcastReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    val action = intent.action ?: return
    val extras = intent.extras ?: Bundle.EMPTY

    // Notification end actions are only forwarded: JS declines/leaves the call first, and its
    // leave ends the Telecom call. Ending it here would tear down the notification and the
    // foreground service before the JS decline gets to run.
    CallEventBus.publish(CallEvent(action, extras))
  }
}

