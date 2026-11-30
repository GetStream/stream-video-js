package io.getstream.rn.callingx.notifications

import android.app.Activity
import android.app.Application
import android.content.Context
import android.content.Intent
import android.os.Bundle
import android.util.Log
import io.getstream.rn.callingx.CallingxClient
import io.getstream.rn.callingx.CallingxModuleImpl
import io.getstream.rn.callingx.debugLog

/**
 * Android 13+: handles Accept on the incoming call notification. Accept has to bring the app to
 * the front, and since Android 12 a notification action may only do that by opening an activity
 * directly, so Accept launches the app's launcher activity with
 * [CallingxModuleImpl.CALL_ACCEPT_ACTION]. The app does not have to forward that intent: it is
 * picked up here, from the two places an activity can receive it.
 * - A newly created activity (app not running, or the launcher activity is recreated): observed
 *   through [Application.ActivityLifecycleCallbacks].
 * - An activity that is already running (`singleTask`/`singleTop` launcher): arrives through
 *   `onNewIntent`, which React Native forwards to the listener in [CallingxModuleImpl].
 */
internal object CallAcceptIntentHandler : Application.ActivityLifecycleCallbacks {

  private const val TAG = "[Callingx] CallAcceptIntentHandler"

  private var installed = false

  /** Idempotent. Must run before the incoming call notification is posted. */
  @Synchronized
  fun install(context: Context) {
    if (installed) return
    val application = context.applicationContext as? Application
    if (application == null) {
      Log.w(TAG, "[accept] install: No Application, Accept on the notification cannot be handled")
      return
    }
    application.registerActivityLifecycleCallbacks(this)
    installed = true
  }

  /**
   * Accepts the call if [intent] is an Accept launch that has not been handled yet.
   *
   * @return true when the call was accepted.
   */
  fun handleIntent(context: Context, intent: Intent?): Boolean {
    if (intent?.action != CallingxModuleImpl.CALL_ACCEPT_ACTION) return false

    val callId = intent.getStringExtra(CallingxModuleImpl.EXTRA_CALL_ID)
    val source = intent.getStringExtra(CallingxModuleImpl.EXTRA_SOURCE)
    val isFromHistory = (intent.flags and Intent.FLAG_ACTIVITY_LAUNCHED_FROM_HISTORY) != 0

    // The activity keeps this intent and gets it back when it is recreated (e.g. on rotation), so
    // turn it back into a plain launch to accept only once.
    intent.action = Intent.ACTION_MAIN
    intent.removeExtra(CallingxModuleImpl.EXTRA_CALL_ID)
    intent.removeExtra(CallingxModuleImpl.EXTRA_SOURCE)

    // Accept can only come from a notification that is still posted. This also drops an old
    // Accept that Android delivers again when it restores the task after the process died.
    val isNotificationPosted =
      callId != null &&
        CallingxClient.getOrNull()?.notificationManager?.isNotificationPosted(callId) == true
    if (isFromHistory || callId == null || !isNotificationPosted) {
      debugLog(TAG, "[accept] handleIntent: Ignoring stale accept for $callId")
      return false
    }

    debugLog(TAG, "[accept] handleIntent: Accepting call $callId")
    val applicationContext = context.applicationContext

    Intent(CallingxModuleImpl.CALL_OPTIMISTIC_ACCEPT_ACTION)
      .apply {
        setPackage(applicationContext.packageName)
        putExtra(CallingxModuleImpl.EXTRA_CALL_ID, callId)
      }
      .also { applicationContext.sendBroadcast(it) }

    Intent(CallingxModuleImpl.CALL_ANSWERED_ACTION)
      .apply {
        setPackage(applicationContext.packageName)
        putExtra(CallingxModuleImpl.EXTRA_CALL_ID, callId)
        putExtra(CallingxModuleImpl.EXTRA_SOURCE, source)
      }
      .also { applicationContext.sendBroadcast(it) }

    return true
  }

  override fun onActivityCreated(activity: Activity, savedInstanceState: Bundle?) {
    // A restored activity is given the intent it was first started with.
    if (savedInstanceState != null) return
    handleIntent(activity, activity.intent)
  }

  override fun onActivityStarted(activity: Activity) {}

  override fun onActivityResumed(activity: Activity) {}

  override fun onActivityPaused(activity: Activity) {}

  override fun onActivityStopped(activity: Activity) {}

  override fun onActivitySaveInstanceState(activity: Activity, outState: Bundle) {}

  override fun onActivityDestroyed(activity: Activity) {}
}
