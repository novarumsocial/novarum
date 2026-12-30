package me.novarum.ongoingcall

import android.Manifest
import android.annotation.SuppressLint
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.content.pm.PackageManager
import android.content.pm.ServiceInfo
import android.os.Build
import android.os.IBinder
import android.os.PowerManager
import android.util.Log
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import com.facebook.react.ReactApplication
import com.facebook.react.bridge.Arguments
import com.facebook.react.bridge.ReactContext
import com.facebook.react.jstasks.HeadlessJsTaskConfig
import com.facebook.react.jstasks.HeadlessJsTaskContext

/**
 * Runs for as long as a call does. Without it Android treats the app as idle once the screen is off: it
 * silences the microphone and playback, cuts the network, and React Native pauses JS timers.
 */
class CallService : Service() {
  private var types = 0
  private var wakeLock: PowerManager.WakeLock? = null
  private var reactContext: ReactContext? = null
  private var taskId: Int? = null

  override fun onBind(intent: Intent?): IBinder? = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (!goForeground(intent)) {
      stopSelf()
      return START_NOT_STICKY
    }
    acquireWakeLock()
    keepTimersRunning()
    // a call doesn't survive the process, so neither does this
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    val context = reactContext
    taskId?.let { id -> context?.let { HeadlessJsTaskContext.getInstance(it).finishTask(id) } }
    taskId = null
    reactContext = null
    wakeLock?.release()
    wakeLock = null
    super.onDestroy()
  }

  /** False when the service isn't in the foreground, so it's of no use. */
  private fun goForeground(intent: Intent?): Boolean {
    var wanted = ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK
    // Android 14+ refuses this type until the permission is granted, which the first call asks for
    if (
      Build.VERSION.SDK_INT >= Build.VERSION_CODES.R &&
        ContextCompat.checkSelfPermission(this, Manifest.permission.RECORD_AUDIO) ==
          PackageManager.PERMISSION_GRANTED
    )
      wanted = wanted or ServiceInfo.FOREGROUND_SERVICE_TYPE_MICROPHONE
    if (wanted == types) return true

    try {
      ServiceCompat.startForeground(this, NOTIFICATION_ID, notification(intent), wanted)
      types = wanted
    } catch (e: RuntimeException) {
      // the app left the foreground in the meantime; whatever it had before still counts
      Log.w("OngoingCall", "Could not keep the call in the foreground", e)
    }
    return types != 0
  }

  @SuppressLint("WakelockTimeout") // released with the call
  private fun acquireWakeLock() {
    if (wakeLock != null) return
    wakeLock =
      getSystemService(PowerManager::class.java)
        .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "novarum:call")
        .apply {
          setReferenceCounted(false)
          acquire()
        }
  }

  // see the task in modules/ongoing-call/index.ts
  private fun keepTimersRunning() {
    if (taskId != null) return
    val context = (application as? ReactApplication)?.reactHost?.currentReactContext ?: return
    reactContext = context
    taskId =
      HeadlessJsTaskContext.getInstance(context)
        .startTask(HeadlessJsTaskConfig("OngoingCall", Arguments.createMap(), 0, true))
  }

  private fun notification(intent: Intent?): Notification {
    if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.O) {
      getSystemService(NotificationManager::class.java)
        .createNotificationChannel(
          NotificationChannel(CHANNEL, "Ongoing calls", NotificationManager.IMPORTANCE_LOW).apply {
            description = "Shown while you are in a call"
          }
        )
    }
    val openApp =
      PendingIntent.getActivity(
        this,
        0,
        packageManager.getLaunchIntentForPackage(packageName) ?: Intent(),
        PendingIntent.FLAG_IMMUTABLE or PendingIntent.FLAG_UPDATE_CURRENT,
      )
    return NotificationCompat.Builder(this, CHANNEL)
      .setSmallIcon(android.R.drawable.stat_sys_phone_call)
      .setContentTitle(intent?.getStringExtra("title"))
      .setContentText(intent?.getStringExtra("text"))
      .setCategory(NotificationCompat.CATEGORY_CALL)
      .setPriority(NotificationCompat.PRIORITY_LOW)
      .setOngoing(true)
      .setUsesChronometer(true)
      .setContentIntent(openApp)
      .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
      .build()
  }

  private companion object {
    const val CHANNEL = "ongoing-call"
    const val NOTIFICATION_ID = 0x6e6f76
  }
}
