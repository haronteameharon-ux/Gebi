package com.gebi.capture

import android.app.NotificationManager
import android.app.Service
import android.content.Context
import android.content.Intent
import android.content.pm.ServiceInfo
import android.media.AudioAttributes
import android.media.AudioFocusRequest
import android.media.AudioManager
import android.os.Build
import android.os.IBinder
import android.os.SystemClock
import android.speech.tts.TextToSpeech
import android.speech.tts.UtteranceProgressListener
import org.json.JSONObject
import java.math.BigDecimal
import java.util.ArrayDeque
import java.util.Locale

internal object CaptureAudio {
  @Volatile var service: GebiAnnouncementService? = null
  fun stop(context: Context) {
    captureMain.post {
      service?.cancel()
      context.stopService(Intent(context, GebiAnnouncementService::class.java))
    }
  }
  fun fallback(context: Context, id: String, reason: String = "tap_to_announce") {
    captureWorker.execute {
      try {
        val current = CaptureStore.current(context) ?: return@execute
        val events = CaptureStore.events(context)
        val event = (0 until events.length()).map { events.getJSONObject(it) }.firstOrNull { it.optString("id") == id } ?: return@execute
        CaptureStore.voiceState(context, reason, id)
        CaptureAlerts.show(context, event, current.second, true)
        CaptureRuntime.emit()
      } catch (_: Exception) { }
    }
  }

  /** Start only for real, short-lived playback. Android retains the final decision to allow the start. */
  fun start(context: Context, id: String) {
    val running = service
    if (running != null) { running.enqueue(id); return }
    // Android decides whether this start is allowed. Do not reject legitimate starts in advance:
    // e.g. a user-approved battery-optimization exemption can allow background playback.
    // If the system denies it, a private notification offers a user-initiated playback action.
    try {
      val intent = Intent(context, GebiAnnouncementService::class.java).putExtra("eventId", id)
      if (Build.VERSION.SDK_INT >= 26) context.startForegroundService(intent) else context.startService(intent)
    } catch (_: Exception) { fallback(context, id) }
  }
}

/** Bounded media playback, not a persistent background keepalive. The service stops as soon as speech finishes. */
class GebiAnnouncementService : Service() {
  private data class Job(val id: String, val deadline: Long)
  private val queue = ArrayDeque<Job>()
  private var active: Job? = null
  private var engine: TextToSpeech? = null
  private var timeout: Runnable? = null
  private var focus: AudioFocusRequest? = null
  private var focusListener: AudioManager.OnAudioFocusChangeListener? = null
  private var cancelled = false
  private var stopping = false
  private var owner = ""

  override fun onBind(intent: Intent?): IBinder? = null
  override fun onCreate() { super.onCreate(); CaptureAudio.service = this }
  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    if (stopping) return START_NOT_STICKY
    try {
      val notification = CaptureAlerts.playback(this)
      if (Build.VERSION.SDK_INT >= 29) startForeground(CaptureAlerts.PLAYBACK_ID, notification, ServiceInfo.FOREGROUND_SERVICE_TYPE_MEDIA_PLAYBACK)
      else startForeground(CaptureAlerts.PLAYBACK_ID, notification)
    } catch (_: Exception) {
      intent?.getStringExtra("eventId")?.let { CaptureAudio.fallback(applicationContext, it) }
      finishService(); return START_NOT_STICKY
    }
    val id = intent?.getStringExtra("eventId")
    if (id == null || !id.matches(Regex("[A-Za-z0-9_-]{1,80}"))) finishService() else enqueue(id)
    return START_NOT_STICKY
  }

  fun enqueue(id: String) {
    if (stopping || cancelled) { CaptureAudio.fallback(applicationContext, id); return }
    if (active?.id == id || queue.any { it.id == id }) return
    if (queue.size >= 20) { CaptureAudio.fallback(applicationContext, id); return }
    queue.add(Job(id, SystemClock.elapsedRealtime() + 30_000))
    advance()
  }

  private fun advance() {
    if (active != null || stopping) return
    if (queue.isEmpty()) { finishService(); return }
    val job = queue.removeFirst()
    active = job
    timeout = Runnable { finish(job, "tap_to_announce") }.also {
      captureMain.postDelayed(it, maxOf(1, job.deadline - SystemClock.elapsedRealtime()))
    }
    captureWorker.execute {
      try {
        val current = CaptureStore.current(applicationContext)
        if (current == null || !captureAccess(applicationContext) || !current.second.optBoolean("enabled")) {
          captureMain.post { finish(job, "tap_to_announce") }; return@execute
        }
        val (payload, settings) = current
        val account = payload.getString("userId")
        if (owner.isNotEmpty() && owner != account) { captureMain.post { cancel() }; return@execute }
        owner = account
        val events = CaptureStore.events(applicationContext)
        val event = (0 until events.length()).map { events.getJSONObject(it) }.firstOrNull { it.optString("id") == job.id }
        if (event == null || event.optString("announcementStatus") == "spoken") {
          captureMain.post { finish(job, "skipped") }; return@execute
        }
        val selected = payload.getJSONArray("selectedBankIds")
        if ((0 until selected.length()).none { selected.getString(it) == event.getString("bank") }) {
          captureMain.post { finish(job, "skipped") }; return@execute
        }
        if (!settings.optBoolean("voice") || captureQuiet(settings)) {
          captureMain.post { finish(job, "muted") }; return@execute
        }
        captureMain.post {
          if (active !== job || stopping) return@post
          // A trial/config that expires during playback stops that playback too.
          val remaining = minOf(job.deadline - SystemClock.elapsedRealtime(), payload.getLong("expiresAt") - System.currentTimeMillis())
          if (remaining <= 0) { finish(job, "tap_to_announce"); return@post }
          timeout?.let { captureMain.removeCallbacks(it) }
          timeout = Runnable { finish(job, "tap_to_announce") }.also { captureMain.postDelayed(it, remaining) }
          begin(job, event, settings)
        }
      } catch (_: Exception) { captureMain.post { finish(job, "tap_to_announce") } }
    }
  }

  private fun begin(job: Job, event: JSONObject, settings: JSONObject) {
    if (SystemClock.elapsedRealtime() >= job.deadline) { finish(job, "tap_to_announce"); return }
    val audio = getSystemService(Context.AUDIO_SERVICE) as AudioManager
    val manager = getSystemService(Context.NOTIFICATION_SERVICE) as NotificationManager
    if (audio.ringerMode != AudioManager.RINGER_MODE_NORMAL
      || audio.getStreamVolume(AudioManager.STREAM_MUSIC) == 0
      || manager.currentInterruptionFilter != NotificationManager.INTERRUPTION_FILTER_ALL) {
      finish(job, "muted"); return
    }
    val attrs = AudioAttributes.Builder().setUsage(AudioAttributes.USAGE_MEDIA).setContentType(AudioAttributes.CONTENT_TYPE_SPEECH).build()
    val listener = AudioManager.OnAudioFocusChangeListener { change ->
      if (change == AudioManager.AUDIOFOCUS_LOSS || change == AudioManager.AUDIOFOCUS_LOSS_TRANSIENT)
        captureMain.post { finish(job, "tap_to_announce") }
    }
    focusListener = listener
    val granted = try {
      if (Build.VERSION.SDK_INT >= 26) {
        val request = AudioFocusRequest.Builder(AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
          .setAudioAttributes(attrs).setOnAudioFocusChangeListener(listener, captureMain)
          .setAcceptsDelayedFocusGain(false).build()
        focus = request
        audio.requestAudioFocus(request)
      } else {
        @Suppress("DEPRECATION")
        audio.requestAudioFocus(listener, AudioManager.STREAM_MUSIC, AudioManager.AUDIOFOCUS_GAIN_TRANSIENT_MAY_DUCK)
      }
    } catch (_: Exception) { AudioManager.AUDIOFOCUS_REQUEST_FAILED }
    if (granted != AudioManager.AUDIOFOCUS_REQUEST_GRANTED) { finish(job, "tap_to_announce"); return }
    val language = settings.optString("voiceLanguage", "en")
    val amount = BigDecimal.valueOf(event.getLong("amountMinor"), 2).toPlainString()
    val bank = event.getString("bankName")
    val text = when (language) {
      "am" -> "የባንክ መልእክት። ከ$bank $amount ብር ገቢ ተደርጓል።"
      "ti" -> "መልእኽቲ ባንኪ። ካብ $bank $amount ብር ተቐቢልካ።"
      else -> "Bank message. $amount birr received through $bank."
    }
    try {
      engine = TextToSpeech(applicationContext) { status ->
        captureMain.post callback@{
          if (active !== job || stopping) return@callback
          val tts = engine ?: return@callback
          if (status != TextToSpeech.SUCCESS || SystemClock.elapsedRealtime() >= job.deadline) {
            finish(job, "voice_unavailable"); return@callback
          }
          val voice = tts.voices?.firstOrNull { it.locale.language == language && !it.isNetworkConnectionRequired }
          if (voice == null || tts.setVoice(voice) != TextToSpeech.SUCCESS) { finish(job, "voice_unavailable"); return@callback }
          tts.setAudioAttributes(attrs)
          tts.setOnUtteranceProgressListener(object : UtteranceProgressListener() {
            override fun onStart(id: String?) {
              captureMain.post {
                if (active !== job || stopping) return@post
                val account = owner
                captureWorker.execute {
                  try {
                    if (account.isNotEmpty() && CaptureStore.owner(applicationContext) == account) {
                      CaptureStore.voiceState(applicationContext, "speaking", job.id); CaptureRuntime.emit()
                    }
                  } catch (_: Exception) { }
                }
              }
            }
            override fun onDone(id: String?) { captureMain.post { finish(job, "spoken") } }
            override fun onError(id: String?) { captureMain.post { finish(job, "tap_to_announce") } }
          })
          if (tts.speak(text, TextToSpeech.QUEUE_FLUSH, null, job.id) != TextToSpeech.SUCCESS) finish(job, "tap_to_announce")
        }
      }
    } catch (_: Exception) { finish(job, "voice_unavailable") }
  }

  private fun releaseEngine() {
    timeout?.let { captureMain.removeCallbacks(it) }; timeout = null
    try { engine?.stop(); engine?.shutdown() } catch (_: Exception) { }; engine = null
    val audio = getSystemService(Context.AUDIO_SERVICE) as AudioManager
    try {
      if (Build.VERSION.SDK_INT >= 26) focus?.let { audio.abandonAudioFocusRequest(it) }
      else focusListener?.let { @Suppress("DEPRECATION") audio.abandonAudioFocus(it) }
    } catch (_: Exception) { }
    focus = null; focusListener = null
  }

  private fun finish(job: Job, outcome: String) {
    if (active !== job) return
    releaseEngine(); active = null
    val account = owner
    captureWorker.execute {
      try {
        if (CaptureStore.owner(applicationContext) != account || account.isEmpty()) return@execute
        if (outcome != "skipped") CaptureStore.voiceState(applicationContext, outcome, job.id)
        CaptureRuntime.emit()
        val current = CaptureStore.current(applicationContext)
        if (current != null) {
          val events = CaptureStore.events(applicationContext)
          val event = (0 until events.length()).map { events.getJSONObject(it) }.firstOrNull { it.optString("id") == job.id }
          if (event != null) CaptureAlerts.show(applicationContext, event, current.second, outcome !in setOf("spoken", "muted", "skipped"))
        }
      } catch (_: Exception) { }
    }
    advance()
  }

  fun cancel() {
    cancelled = true
    queue.clear()
    active = null
    releaseEngine()
    finishService()
  }
  private fun finishService() {
    if (stopping) return
    stopping = true
    CaptureAudio.service = null
    if (Build.VERSION.SDK_INT >= 24) stopForeground(STOP_FOREGROUND_REMOVE) else @Suppress("DEPRECATION") stopForeground(true)
    stopSelf()
  }
  override fun onDestroy() {
    queue.clear(); active = null; releaseEngine()
    if (CaptureAudio.service === this) CaptureAudio.service = null
    super.onDestroy()
  }
}
