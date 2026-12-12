package com.gebi.capture

import android.app.Notification
import android.service.notification.NotificationListenerService
import android.service.notification.StatusBarNotification
import org.json.JSONObject

/** System-delivered notifications only; no inbox, bank credentials, accessibility or overlay scraping. */
class GebiNotificationListener : NotificationListenerService() {
  override fun onListenerConnected() {
    CaptureRuntime.listenerConnected = true
    captureWorker.execute {
      try { CaptureRuntime.installPackages(CaptureStore.current(applicationContext)?.first) }
      catch (_: Exception) { CaptureRuntime.installPackages(null) }
      CaptureRuntime.emit()
    }
    // Do not replay the notification tray: only newly posted bank messages are processed.
  }

  override fun onListenerDisconnected() {
    CaptureRuntime.listenerConnected = false
    CaptureRuntime.installPackages(null)
    CaptureAudio.stop(applicationContext)
    CaptureOverlay.hide()
    CaptureRuntime.emit()
  }

  override fun onDestroy() {
    CaptureRuntime.listenerConnected = false
    CaptureRuntime.installPackages(null)
    CaptureAudio.stop(applicationContext)
    CaptureOverlay.hide()
    CaptureRuntime.emit()
    super.onDestroy()
  }

  override fun onNotificationPosted(notification: StatusBarNotification) {
    if (notification.packageName == packageName || notification.packageName !in CaptureRuntime.packages) return
    val source = notification.notification
    if ((source.flags and Notification.FLAG_GROUP_SUMMARY) != 0
      || (source.flags and Notification.FLAG_ONGOING_EVENT) != 0) return
    val sender = source.extras.getCharSequence(Notification.EXTRA_TITLE)?.toString()?.trim() ?: return
    val body = (source.extras.getCharSequence(Notification.EXTRA_BIG_TEXT)
      ?: source.extras.getCharSequence(Notification.EXTRA_TEXT))?.toString()?.trim() ?: return
    if (sender.length !in 1..100 || body.length !in 1..2000) return
    val application = applicationContext
    val postedAt = notification.postTime
    val now = System.currentTimeMillis()
    // Ignore stale tray re-posts and implausible future timestamps. No historical-message import.
    if (postedAt < now - 300_000 || postedAt > now + 60_000) return
    captureWorker.execute {
      try {
        if (!captureAccess(application)) return@execute
        val (payload, settings) = CaptureStore.current(application) ?: return@execute
        if (!settings.getBoolean("enabled")) return@execute
        val event = CaptureRules.parse(payload, notification.packageName, sender, body, postedAt) ?: return@execute
        if (!CaptureStore.add(application, event)) return@execute
        CaptureRuntime.emit()
        captureMain.post {
          try {
            val latest = CaptureStore.current(application) ?: return@post
            if (latest.first.getString("userId") != payload.getString("userId") || !latest.second.optBoolean("enabled")) return@post
            val selected = latest.first.getJSONArray("selectedBankIds")
            if ((0 until selected.length()).none { selected.getString(it) == event.getString("bank") }) return@post
            val currentSettings = latest.second
            var visible = false
            if (currentSettings.optBoolean("overlay")) {
              visible = CaptureOverlay.showPayment(application, event, currentSettings)
            }
            if (currentSettings.optBoolean("voice") && !captureQuiet(currentSettings)) {
              if (visible) CaptureOverlay.afterShown { shown -> CaptureAudio.start(application, event.getString("id"), shown) }
              else CaptureAudio.start(application, event.getString("id"), false)
            } else {
              CaptureAlerts.show(application, event, currentSettings, false)
              captureWorker.execute {
                try { CaptureStore.voiceState(application, "muted", event.getString("id")); CaptureRuntime.emit() }
                catch (_: Exception) { }
              }
            }
          } catch (_: Exception) {
            // If the active account/config changed, showing a stale financial alert is unsafe.
          }
        }
      } catch (_: Exception) {
        // Unknown/unparseable messages and unavailable private storage fail closed; never log message content.
      }
    }
  }
}
