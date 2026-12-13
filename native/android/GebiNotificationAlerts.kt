package com.gebi.capture

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Typeface
import android.graphics.drawable.GradientDrawable
import android.os.Build
import android.provider.Settings
import android.view.Gravity
import android.view.View
import android.view.WindowManager
import android.widget.Button
import android.widget.LinearLayout
import android.widget.TextView
import org.json.JSONObject
import java.math.BigDecimal
import java.util.Calendar
import java.util.TimeZone
import java.util.concurrent.atomic.AtomicBoolean

internal fun captureQuiet(settings: JSONObject): Boolean {
  if (!settings.optBoolean("quiet")) return false
  fun minute(value: String): Int { val parts = value.split(':'); return parts[0].toInt() * 60 + parts[1].toInt() }
  val now = Calendar.getInstance(TimeZone.getTimeZone("Africa/Addis_Ababa"))
  val at = now.get(Calendar.HOUR_OF_DAY) * 60 + now.get(Calendar.MINUTE)
  val start = minute(settings.optString("quietStart", "22:00"))
  val end = minute(settings.optString("quietEnd", "06:00"))
  return if (start == end) true else if (start < end) at in start until end else at >= start || at < end
}

internal object CaptureAlerts {
  const val CHANNEL = "gebi-detected-bank-messages"
  const val PLAYBACK_CHANNEL = "gebi-announcement-playback"
  const val PLAYBACK_ID = 5917

  private fun manager(context: Context) = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
  private fun channel(context: Context, id: String, name: String) {
    if (Build.VERSION.SDK_INT >= 26 && manager(context).getNotificationChannel(id) == null) {
      val channel = NotificationChannel(id, name, NotificationManager.IMPORTANCE_LOW)
      channel.lockscreenVisibility = Notification.VISIBILITY_PRIVATE
      channel.setSound(null, null)
      channel.enableVibration(false)
      channel.setBypassDnd(false)
      manager(context).createNotificationChannel(channel)
    }
  }
  private fun builder(context: Context, channelId: String): Notification.Builder {
    val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, channelId) else Notification.Builder(context)
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)
    if (launch != null) {
      launch.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP)
      builder.setContentIntent(PendingIntent.getActivity(context, 5917, launch, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE))
    }
    val icon = context.resources.getIdentifier("notification_icon", "drawable", context.packageName)
    return builder.setSmallIcon(if (icon != 0) icon else android.R.drawable.ic_dialog_info)
      .setVisibility(Notification.VISIBILITY_PRIVATE).setOnlyAlertOnce(true)
      .setCategory(Notification.CATEGORY_STATUS)
  }
  fun playback(context: Context): Notification {
    channel(context, PLAYBACK_CHANNEL, "Payment announcement playback")
    return builder(context, PLAYBACK_CHANNEL).setContentTitle("Gebi is announcing a bank message")
      .setContentText("Open Gebi to manage announcements.").setOngoing(true).build()
  }
  fun show(context: Context, event: JSONObject, settings: JSONObject, tapToAnnounce: Boolean) {
    if (Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS) != PackageManager.PERMISSION_GRANTED) return
    if (!manager(context).areNotificationsEnabled()) return
    channel(context, CHANNEL, "Detected bank messages")
    val bank = event.optString("bankName", "Bank")
    val detail = if (settings.optBoolean("hideAmount", true)) "A bank message was detected."
      else BigDecimal.valueOf(event.getLong("amountMinor"), 2).toPlainString() + " ETB · " + bank
    val text = if (tapToAnnounce) "$detail Tap Read aloud to hear it." else detail
    val notification = builder(context, CHANNEL).setContentTitle("Detected from a bank message")
      .setContentText(text).setStyle(Notification.BigTextStyle().bigText(text)).setAutoCancel(true)
    if (tapToAnnounce) {
      val id = event.getString("id")
      // Immutable, explicit action to the non-exported playback service. No amount or message
      // is trusted from the intent; playback rechecks local ownership, entitlement and preferences.
      val intent = Intent(context, GebiAnnouncementService::class.java)
        .setData(android.net.Uri.parse("gebi://announcement/$id")).putExtra("eventId", id)
      val flags = PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      val action = if (Build.VERSION.SDK_INT >= 26) PendingIntent.getForegroundService(context, id.hashCode(), intent, flags)
        else PendingIntent.getService(context, id.hashCode(), intent, flags)
      notification.addAction(Notification.Action.Builder(android.R.drawable.ic_media_play, "Read aloud", action).build())
    }
    manager(context).notify(event.getString("id").hashCode(), notification.build())
  }
}

/** A real, dismissible alert. It never reads underlying applications or captures their input. */
internal object CaptureOverlay {
  private var window: WindowManager? = null
  private var view: View? = null
  private var removal: Runnable? = null
  fun isVisible(): Boolean = view?.let { it.isAttachedToWindow && it.isShown } == true
  fun afterShown(callback: (Boolean) -> Unit) {
    val expected = view
    if (expected == null) { callback(false); return }
    val finished = AtomicBoolean(false)
    val report = Runnable {
      if (finished.compareAndSet(false, true)) callback(view === expected && isVisible())
    }
    // addView schedules attachment; never claim visibility simply because it returned successfully.
    expected.post { captureMain.postDelayed(report, 40) }
    captureMain.postDelayed(report, 300)
  }

  fun showPayment(context: Context, event: JSONObject, settings: JSONObject): Boolean {
    if (!settings.optBoolean("overlay") || !Settings.canDrawOverlays(context)) return false
    val detail = if (settings.optBoolean("hideAmount", true)) "Open Gebi to view the amount."
      else BigDecimal.valueOf(event.getLong("amountMinor"), 2).toPlainString() + " ETB · " + event.getString("bankName")
    return show(context, "Detected bank message", detail)
  }

  fun show(context: Context, title: String, detail: String): Boolean {
    check(Settings.canDrawOverlays(context))
    hideNow()
    val wm = context.getSystemService(Context.WINDOW_SERVICE) as WindowManager
    val density = context.resources.displayMetrics.density
    fun dp(value: Int) = (density * value).toInt()
    val layout = LinearLayout(context).apply {
      orientation = LinearLayout.VERTICAL
      setPadding(dp(16), dp(12), dp(16), dp(8))
      elevation = dp(10).toFloat()
      background = GradientDrawable().apply { setColor(Color.rgb(6, 59, 52)); cornerRadius = dp(14).toFloat() }
      contentDescription = "$title. $detail"
    }
    layout.addView(TextView(context).apply { text = title; setTextColor(Color.WHITE); textSize = 16f; setTypeface(null, Typeface.BOLD) })
    layout.addView(TextView(context).apply { text = detail; setTextColor(Color.rgb(219, 240, 231)); textSize = 14f; setPadding(0, dp(6), 0, dp(4)) })
    val actions = LinearLayout(context).apply { orientation = LinearLayout.HORIZONTAL; gravity = Gravity.END }
    actions.addView(Button(context).apply {
      text = "Open Gebi"
      setOnClickListener {
        hideNow()
        context.packageManager.getLaunchIntentForPackage(context.packageName)?.let {
          it.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_SINGLE_TOP)
          try { context.startActivity(it) } catch (_: Exception) { }
        }
      }
    })
    actions.addView(Button(context).apply { text = "Dismiss"; setOnClickListener { hideNow() } })
    layout.addView(actions)
    val width = minOf(dp(330), context.resources.displayMetrics.widthPixels - dp(24))
    val type = if (Build.VERSION.SDK_INT >= 26) WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY
      else @Suppress("DEPRECATION") WindowManager.LayoutParams.TYPE_PHONE
    val params = WindowManager.LayoutParams(width, WindowManager.LayoutParams.WRAP_CONTENT, type,
      WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL, PixelFormat.TRANSLUCENT).apply {
        gravity = Gravity.TOP or Gravity.END; x = dp(12); y = dp(64)
      }
    return try {
      wm.addView(layout, params)
      window = wm; view = layout
      removal = Runnable { hideNow() }.also { captureMain.postDelayed(it, 8_000) }
      true
    } catch (_: Exception) { window = null; view = null; false }
  }
  fun hide() { captureMain.post { hideNow() } }
  private fun hideNow() {
    removal?.let { captureMain.removeCallbacks(it) }; removal = null
    try { view?.let { window?.removeView(it) } } catch (_: Exception) { }
    view = null; window = null
  }
}
