package com.gebi.sms

import android.Manifest
import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import android.provider.Telephony
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import com.facebook.react.ReactPackage
import com.facebook.react.bridge.*
import com.facebook.react.uimanager.ViewManager
import org.json.JSONArray
import org.json.JSONObject
import java.math.BigDecimal
import java.text.SimpleDateFormat
import java.util.ArrayDeque
import java.util.Calendar
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import java.util.concurrent.Executors
import java.util.concurrent.atomic.AtomicBoolean

private val supportedBanks = setOf("cbe", "telebirr", "awash", "boa", "dashen", "mpesa", "coop")
private val worker = Executors.newSingleThreadExecutor { task ->
  Thread(task, "GebiSmsWorker").apply { isDaemon = true }
}
private val main = Handler(Looper.getMainLooper())

private fun quiet(settings: JSONObject): Boolean {
  if (!settings.optBoolean("quiet")) return false
  val zone = TimeZone.getTimeZone("Africa/Addis_Ababa")
  val now = Calendar.getInstance(zone)
  val minute = now.get(Calendar.HOUR_OF_DAY) * 60 + now.get(Calendar.MINUTE)
  fun minutes(value: String): Int {
    require(value.matches(Regex("(?:[01]\\d|2[0-3]):[0-5]\\d")))
    val parts = value.split(":")
    return parts[0].toInt() * 60 + parts[1].toInt()
  }
  val start = minutes(settings.optString("quietStart", "22:00"))
  val end = minutes(settings.optString("quietEnd", "06:00"))
  return if (start == end) true
    else if (start < end) minute in start until end
    else minute >= start || minute < end
}

private fun normalizedConfig(value: String): JSONObject {
  require(value.length <= 20_000)
  val input = JSONObject(value)
  val settings = input.optJSONObject("settings") ?: JSONObject()
  val language = settings.optString("voiceLanguage", "en")
  require(language in setOf("en", "am", "ti"))
  val displayLanguage = settings.optString("language", language)
  require(displayLanguage in setOf("en", "am", "ti"))
  val start = settings.optString("quietStart", "22:00")
  val end = settings.optString("quietEnd", "06:00")
  require(start.matches(Regex("(?:[01]\\d|2[0-3]):[0-5]\\d")))
  require(end.matches(Regex("(?:[01]\\d|2[0-3]):[0-5]\\d")))
  val accounts = input.optJSONArray("accounts") ?: JSONArray()
  require(accounts.length() <= 100)
  val safeAccounts = JSONArray()
  for (index in 0 until accounts.length()) {
    val account = accounts.getJSONObject(index)
    val bank = account.getString("bank")
    val last4 = account.getString("last4")
    require(bank in supportedBanks && last4.matches(Regex("\\d{4}")))
    safeAccounts.put(JSONObject().put("bank", bank).put("last4", last4))
  }
  return JSONObject()
    .put("enabled", input.optBoolean("enabled", false))
    .put("accounts", safeAccounts)
    .put("settings", JSONObject()
      .put("voice", settings.optBoolean("voice", false))
      .put("voiceLanguage", language)
      .put("language", displayLanguage)
      .put("hideAmount", settings.optBoolean("hideAmount", true))
      .put("quiet", settings.optBoolean("quiet", false))
      .put("quietStart", start).put("quietEnd", end)
      .put("timeZone", "Africa/Addis_Ababa"))
}

class GebiSmsModule(context: ReactApplicationContext) : ReactContextBaseJavaModule(context) {
  override fun getName() = "GebiSms"

  @ReactMethod
  fun setOwner(userId: String, promise: Promise) = worker.execute {
    try {
      val previous = try { SmsStore.owner(reactApplicationContext) } catch (_: Exception) { null }
      if (previous != userId) SpeechQueue.cancelAll()
      SmsStore.setOwner(reactApplicationContext, userId)
      promise.resolve(null)
    } catch (_: Exception) { promise.reject("SMS_STORAGE", "Secure SMS storage is unavailable") }
  }

  @ReactMethod
  fun configure(value: String, promise: Promise) = worker.execute {
    try {
      val config = normalizedConfig(value)
      val settings = config.getJSONObject("settings")
      if (!config.getBoolean("enabled") || !settings.getBoolean("voice") || quiet(settings)) {
        SpeechQueue.cancelAll()
      }
      SmsStore.configure(reactApplicationContext, config)
      promise.resolve(null)
    } catch (_: Exception) {
      SpeechQueue.cancelAll()
      // Fail closed if a user tries to disable monitoring but persistence fails.
      try { SmsStore.clear(reactApplicationContext) } catch (_: Exception) { }
      promise.reject("SMS_CONFIG", "SMS monitoring configuration could not be saved")
    }
  }

  @ReactMethod
  fun events(promise: Promise) = worker.execute {
    try { promise.resolve(SmsStore.events(reactApplicationContext).toString()) }
    catch (_: Exception) { promise.reject("SMS_STORAGE", "Secure SMS storage is unavailable") }
  }

  @ReactMethod
  fun clear(promise: Promise) {
    SpeechQueue.cancelAll()
    worker.execute {
      try {
        SmsStore.clear(reactApplicationContext)
        promise.resolve(null)
      } catch (_: Exception) { promise.reject("SMS_STORAGE", "SMS data could not be cleared") }
    }
  }

  @ReactMethod
  fun stopAnnouncements(promise: Promise) {
    SpeechQueue.cancelAll { promise.resolve(null) }
  }

  @ReactMethod
  fun claimVoice(eventKey: String, promise: Promise) = worker.execute {
    try { promise.resolve(SmsStore.claimVoice(reactApplicationContext, eventKey)) }
    catch (_: Exception) { promise.reject("SMS_STORAGE", "Announcement state is unavailable") }
  }

  @ReactMethod
  fun completeVoice(eventKey: String, claim: String, promise: Promise) = worker.execute {
    try {
      SmsStore.finishVoice(reactApplicationContext, eventKey, claim, true)
      promise.resolve(null)
    } catch (_: Exception) { promise.reject("SMS_STORAGE", "Announcement state is unavailable") }
  }

  @ReactMethod
  fun releaseVoice(eventKey: String, claim: String, promise: Promise) = worker.execute {
    try {
      SmsStore.finishVoice(reactApplicationContext, eventKey, claim, false)
      promise.resolve(null)
    } catch (_: Exception) { promise.reject("SMS_STORAGE", "Announcement state is unavailable") }
  }
}

class GebiSmsPackage : ReactPackage {
  override fun createNativeModules(context: ReactApplicationContext): List<NativeModule> =
    listOf(GebiSmsModule(context))
  override fun createViewManagers(context: ReactApplicationContext): List<ViewManager<*, *>> = emptyList()
}

class PaymentReceiver : BroadcastReceiver() {
  override fun onReceive(context: Context, intent: Intent) {
    if (intent.action != Telephony.Sms.Intents.SMS_RECEIVED_ACTION) return
    val application = context.applicationContext
    val pending = goAsync()
    val ended = AtomicBoolean(false)
    val jobId = UUID.randomUUID().toString()
    val deadline = SystemClock.elapsedRealtime() + 8_000
    var timeout: Runnable? = null
    val finish: () -> Unit = {
      if (ended.compareAndSet(false, true)) {
        timeout?.let { main.removeCallbacks(it) }
        pending.finish()
      }
    }
    val timeoutTask = Runnable { SpeechQueue.cancel(jobId); finish() }
    timeout = timeoutTask
    main.postDelayed(timeoutTask, 8_000)
    worker.execute {
      try {
        if (ended.get()) return@execute
        val config = SmsStore.config(application)
        val owner = SmsStore.owner(application)
        if (!config.optBoolean("enabled") || owner == null) {
          finish()
          return@execute
        }
        val payment = parse(application, intent, config)
        if (payment == null || ended.get() || !SmsStore.add(application, payment)) {
          finish()
          return@execute
        }
        val settings = config.getJSONObject("settings")
        showNotification(application, payment, settings)
        if (settings.optBoolean("voice") && !quiet(settings) && !ended.get()) {
          SpeechQueue.enqueue(jobId, application, owner, payment, deadline, finish)
        } else finish()
      } catch (_: Exception) {
        // Unknown, malformed or unreadable input is ignored. Never log raw SMS.
        finish()
      }
    }
  }

  private fun parse(context: Context, intent: Intent, config: JSONObject): JSONObject? {
    val messages = Telephony.Sms.Intents.getMessagesFromIntent(intent)
    if (messages.isEmpty()) return null
    val sender = messages[0].originatingAddress ?: return null
    if (messages.any { it.originatingAddress != sender }) return null
    val body = messages.joinToString("") { it.messageBody ?: "" }
    if (body.length > 2_000
      || Regex("\\b(otp|pin|password|failed|reversed|debited|withdrawn|sent)\\b", RegexOption.IGNORE_CASE)
        .containsMatchIn(body)) return null
    val rules = JSONArray(context.assets.open("gebi-bank-rules.json").bufferedReader().use { it.readText() })
    val accounts = config.optJSONArray("accounts") ?: return null
    for (index in 0 until rules.length()) {
      val rule = rules.getJSONObject(index)
      if (!rule.optBoolean("enabled")) continue
      val senders = rule.optJSONArray("senders") ?: continue
      if ((0 until senders.length()).none { senders.getString(it) == sender }) continue
      val match = Regex(rule.getString("pattern")).matchEntire(body) ?: continue
      val last4 = match.groups["last4"]?.value ?: continue
      val bank = rule.getString("bank")
      if (bank !in supportedBanks || !last4.matches(Regex("\\d{4}"))) continue
      if ((0 until accounts.length()).none {
          val account = accounts.getJSONObject(it)
          account.optString("bank") == bank && account.optString("last4") == last4
        }) continue
      val reference = match.groups["reference"]?.value ?: continue
      if (!reference.matches(Regex("[A-Za-z0-9_./:-]{5,100}"))) continue
      val amountText = match.groups["amount"]?.value?.trim() ?: continue
      if (!amountText.matches(Regex("(?:\\d{1,9}|\\d{1,3}(?:,\\d{3}){1,2})(?:\\.\\d{1,2})?"))) continue
      val amount = BigDecimal(amountText.replace(",", "")).movePointRight(2).longValueExact()
      if (amount <= 0 || amount > 99_999_999_999L) continue
      return JSONObject()
        .put("id", UUID.randomUUID().toString()).put("bank", bank)
        .put("reference", reference).put("amountMinor", amount).put("status", "detected")
        .put("at", SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
          timeZone = TimeZone.getTimeZone("UTC")
        }.format(java.util.Date()))
    }
    return null
  }

  private fun showNotification(context: Context, payment: JSONObject, settings: JSONObject) {
    if (Build.VERSION.SDK_INT >= 33 && context.checkSelfPermission(Manifest.permission.POST_NOTIFICATIONS)
      != PackageManager.PERMISSION_GRANTED) return
    val manager = context.getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (!manager.areNotificationsEnabled()) return
    val silent = !settings.optBoolean("voice") || quiet(settings)
    val channelId = if (silent) "payments-silent" else "payments"
    if (Build.VERSION.SDK_INT >= 26 && manager.getNotificationChannel(channelId) == null) {
      val channel = NotificationChannel(
        channelId, if (silent) "Quiet payment updates" else "Payment alerts",
        if (silent) NotificationManager.IMPORTANCE_LOW else NotificationManager.IMPORTANCE_HIGH
      )
      channel.lockscreenVisibility = Notification.VISIBILITY_PRIVATE
      channel.setBypassDnd(false)
      if (silent) { channel.setSound(null, null); channel.enableVibration(false) }
      manager.createNotificationChannel(channel)
    }
    val language = settings.optString("language", "en")
    val title = when (language) {
      "am" -> "ያልተረጋገጠ የባንክ መልእክት"
      "ti" -> "ዘይተረጋገጸ መልእኽቲ ባንኪ"
      else -> "Unverified bank message"
    }
    val bank = bankName(payment.getString("bank"), language)
    val amount = BigDecimal.valueOf(payment.getLong("amountMinor"), 2).toPlainString()
    val body = if (settings.optBoolean("hideAmount", true)) title else "$amount ETB · $bank"
    val builder = if (Build.VERSION.SDK_INT >= 26) Notification.Builder(context, channelId)
      else Notification.Builder(context)
    val icon = context.resources.getIdentifier("notification_icon", "drawable", context.packageName)
    builder.setSmallIcon(if (icon != 0) icon else android.R.drawable.ic_dialog_info)
      .setContentTitle(title).setContentText(body).setAutoCancel(true)
      .setVisibility(Notification.VISIBILITY_PRIVATE).setOnlyAlertOnce(true)
      .setCategory(Notification.CATEGORY_STATUS)
    val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)
    if (launch != null) {
      builder.setContentIntent(PendingIntent.getActivity(
        context, payment.getString("id").hashCode(), launch,
        PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
      ))
    }
    if (Build.VERSION.SDK_INT < 26 && !silent) builder.setDefaults(Notification.DEFAULT_SOUND)
    manager.notify(payment.getString("id").hashCode(), builder.build())
  }
}

private fun bankName(bank: String, language: String): String = when (bank) {
  "cbe" -> when (language) {
    "am" -> "የኢትዮጵያ ንግድ ባንክ"
    "ti" -> "ንግዳዊ ባንኪ ኢትዮጵያ"
    else -> "Commercial Bank of Ethiopia"
  }
  "telebirr" -> if (language == "en") "telebirr" else "ቴሌብር"
  "awash" -> "Awash Bank"
  "boa" -> "Bank of Abyssinia"
  "dashen" -> "Dashen Bank"
  "mpesa" -> "M Pesa"
  "coop" -> "Cooperative Bank of Oromia"
  else -> bank
}

/**
 * A single native speaker prevents overlapping SMS announcements. Each broadcast
 * has an eight-second deadline. Timed-out/burst messages remain in the encrypted
 * history and can be replayed in the app; background audio is not guaranteed.
 */
private object SpeechQueue {
  private data class Job(
    val id: String, val context: Context, val owner: String, val payment: JSONObject,
    val deadline: Long, val done: () -> Unit,
    var engine: TextToSpeech? = null, var claim: String? = null, var finished: Boolean = false
  )
  private val queue = ArrayDeque<Job>()
  private var active: Job? = null

  fun enqueue(id: String, context: Context, owner: String, payment: JSONObject, deadline: Long, done: () -> Unit) {
    main.post {
      if (queue.size >= 20 || SystemClock.elapsedRealtime() >= deadline) { done(); return@post }
      queue.add(Job(id, context, owner, payment, deadline, done))
      advance()
    }
  }

  fun cancel(id: String) = main.post {
    val current = active
    if (current?.id == id) finish(current, false)
    val iterator = queue.iterator()
    while (iterator.hasNext()) {
      val job = iterator.next()
      if (job.id == id) { iterator.remove(); job.finished = true; job.done() }
    }
  }

  fun cancelAll(onComplete: (() -> Unit)? = null) = main.post {
    val waiting = queue.toList()
    queue.clear()
    waiting.forEach { it.finished = true; it.done() }
    active?.let { finish(it, false) }
    onComplete?.invoke()
  }

  private fun advance() {
    if (active != null || queue.isEmpty()) return
    val job = queue.removeFirst()
    active = job
    worker.execute {
      try {
        val config = SmsStore.config(job.context)
        val settings = config.optJSONObject("settings") ?: JSONObject()
        val key = job.payment.getString("bank") + ":" + job.payment.getString("reference")
        if (SmsStore.owner(job.context) != job.owner || !config.optBoolean("enabled")
          || !settings.optBoolean("voice") || quiet(settings)
          || SystemClock.elapsedRealtime() >= job.deadline) {
          main.post { finish(job, false) }
          return@execute
        }
        val claim = SmsStore.claimVoice(job.context, key)
        main.post {
          if (active !== job || job.finished) {
            if (claim != null) worker.execute {
              try { SmsStore.finishVoice(job.context, key, claim, false) } catch (_: Exception) { }
            }
          } else if (claim == null) finish(job, false)
          else {
            job.claim = claim
            start(job, settings)
          }
        }
      } catch (_: Exception) { main.post { finish(job, false) } }
    }
  }

  private fun start(job: Job, settings: JSONObject) {
    if (SystemClock.elapsedRealtime() >= job.deadline) { finish(job, false); return }
    val language = settings.optString("voiceLanguage", "en")
    val locale = Locale.forLanguageTag(when (language) { "am" -> "am-ET"; "ti" -> "ti-ET"; else -> "en-US" })
    val amount = BigDecimal.valueOf(job.payment.getLong("amountMinor"), 2).toPlainString()
    val bank = bankName(job.payment.getString("bank"), language)
    val text = when (language) {
      "am" -> "ያልተረጋገጠ። ከ$bank $amount ብር ገቢ ተደርጓል።"
      "ti" -> "ዘይተረጋገጸ። ካብ $bank $amount ብር ተቐቢልካ።"
      else -> "Unverified bank message. $amount birr received through $bank."
    }
    try {
      job.engine = TextToSpeech(job.context) { status ->
        main.post callback@{
          if (active !== job || job.finished) return@callback
          val engine = job.engine ?: return@callback
          if (status != TextToSpeech.SUCCESS || SystemClock.elapsedRealtime() >= job.deadline) {
            finish(job, false); return@callback
          }
          // Offline SMS speech uses an installed offline voice in the chosen language.
          val voice = engine.voices?.firstOrNull {
            it.locale.language == locale.language && !it.isNetworkConnectionRequired
          }
          if (voice == null || engine.setVoice(voice) != TextToSpeech.SUCCESS) {
            finish(job, false); return@callback
          }
          engine.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(id: String?) {}
            override fun onDone(id: String?) { main.post { finish(job, true) } }
            override fun onError(id: String?) { main.post { finish(job, false) } }
          })
          if (engine.speak(text, TextToSpeech.QUEUE_FLUSH, null, job.id) != TextToSpeech.SUCCESS) {
            finish(job, false)
          }
        }
      }
    } catch (_: Exception) { finish(job, false) }
  }

  private fun finish(job: Job, completed: Boolean) {
    if (job.finished) return
    job.finished = true
    try { job.engine?.stop() } catch (_: Exception) { }
    try { job.engine?.shutdown() } catch (_: Exception) { }
    val claim = job.claim
    if (claim != null) worker.execute {
      try {
        val key = job.payment.getString("bank") + ":" + job.payment.getString("reference")
        SmsStore.finishVoice(job.context, key, claim, completed)
      } catch (_: Exception) { }
    }
    job.done()
    if (active === job) active = null
    advance()
  }
}
