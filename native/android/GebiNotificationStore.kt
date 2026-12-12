package com.gebi.capture

import android.content.Context
import android.os.SystemClock
import android.provider.Settings
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyStore
import java.security.MessageDigest
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/** One authenticated encrypted document makes event + replay protection persistence atomic. */
internal object CaptureStore {
  private const val ALIAS = "gebi.notification.capture.v1"
  private const val PREFS = "gebi_notification_capture_encrypted"
  private const val RECORD = "capture-v1"
  private val timePattern = Regex("(?:[01]\\d|2[0-3]):[0-5]\\d")

  private fun keyStore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
  private fun key(): SecretKey {
    (keyStore().getKey(ALIAS, null) as? SecretKey)?.let { return it }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    generator.init(KeyGenParameterSpec.Builder(ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
      .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
      .setRandomizedEncryptionRequired(true).build())
    return generator.generateKey()
  }

  private fun read(context: Context): JSONObject {
    val encoded = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(RECORD, null) ?: return JSONObject()
    require(encoded.length <= 8_000_000 && encoded.startsWith("v1:"))
    val data = Base64.decode(encoded.substring(3), Base64.NO_WRAP)
    require(data.size >= 28)
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, key(), GCMParameterSpec(128, data.copyOfRange(0, 12)))
    cipher.updateAAD(RECORD.toByteArray(Charsets.UTF_8))
    return JSONObject(cipher.doFinal(data.copyOfRange(12, data.size)).toString(Charsets.UTF_8))
  }

  private fun write(context: Context, value: JSONObject) {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, key())
    cipher.updateAAD(RECORD.toByteArray(Charsets.UTF_8))
    val encrypted = cipher.iv + cipher.doFinal(value.toString().toByteArray(Charsets.UTF_8))
    check(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
      .putString(RECORD, "v1:" + Base64.encodeToString(encrypted, Base64.NO_WRAP)).commit())
  }

  fun preferences(input: JSONObject): JSONObject {
    val start = input.optString("quietStart", "22:00")
    val end = input.optString("quietEnd", "06:00")
    val language = input.optString("voiceLanguage", "en")
    require(timePattern.matches(start) && timePattern.matches(end))
    require(language in setOf("en", "am", "ti"))
    return JSONObject().put("enabled", input.optBoolean("enabled", false))
      .put("voice", input.optBoolean("voice", false)).put("voiceLanguage", language)
      .put("hideAmount", input.optBoolean("hideAmount", true))
      .put("quiet", input.optBoolean("quiet", false)).put("quietStart", start).put("quietEnd", end)
      .put("overlay", input.optBoolean("overlay", false))
  }

  @Synchronized fun configure(context: Context, token: String, settings: JSONObject): JSONObject {
    val wall = System.currentTimeMillis()
    var payload = CaptureLicense.verify(context, token, wall)
    val owner = payload.getString("userId")
    var record = try { read(context) } catch (_: Exception) { JSONObject() }
    if (record.optString("owner") != owner) record = JSONObject()
    val previousIssued = record.optLong("issuedAt", 0)
    require(payload.getLong("issuedAt") >= previousIssued) { "Stale monitoring configuration" }
    val now = if (previousIssued > 0) {
      try { effectiveNow(context, record) }
      catch (_: Exception) {
        // Reboot/time-anchor recovery requires a freshly issued server config, not replay of the same lease.
        require(payload.getLong("issuedAt") > previousIssued) { "Refresh monitoring after restarting the phone" }
        wall
      }
    } else wall
    payload = CaptureLicense.verify(context, token, now)
    val boot = Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT, -1)
    require(boot >= 0) { "A trustworthy device boot counter is required" }
    record.put("owner", owner).put("token", token).put("preferences", preferences(settings))
      .put("issuedAt", payload.getLong("issuedAt"))
      .put("anchorWall", maxOf(now, payload.getLong("issuedAt")))
      .put("anchorElapsed", SystemClock.elapsedRealtime()).put("bootCount", boot)
      .put("lastError", "")
    write(context, record)
    return payload
  }

  /** Monotonic clock keeps a backwards device clock from extending an existing entitlement. */
  private fun effectiveNow(context: Context, record: JSONObject): Long = CaptureTime.effective(
    System.currentTimeMillis(), SystemClock.elapsedRealtime(), record.optLong("anchorWall", 0),
    record.optLong("anchorElapsed", -1),
    Settings.Global.getInt(context.contentResolver, Settings.Global.BOOT_COUNT, -1), record.optInt("bootCount", -2)
  )

  @Synchronized fun current(context: Context): Pair<JSONObject, JSONObject>? {
    val record = read(context)
    val token = record.optString("token")
    if (token.isEmpty()) return null
    val payload = CaptureLicense.verify(context, token, effectiveNow(context, record))
    require(payload.getString("userId") == record.getString("owner"))
    return payload to preferences(record.optJSONObject("preferences") ?: JSONObject())
  }

  @Synchronized fun publicState(context: Context): JSONObject {
    val record = read(context)
    val token = record.optString("token")
    var payload: JSONObject? = null
    var issue = record.optString("lastError", "")
    try { if (token.isNotEmpty()) payload = CaptureLicense.verify(context, token, effectiveNow(context, record)) }
    catch (_: Exception) { issue = "REFRESH_REQUIRED" }
    val settings = preferences(record.optJSONObject("preferences") ?: JSONObject())
    return JSONObject().put("configured", payload != null)
      .put("enabled", settings.getBoolean("enabled"))
      .put("voiceState", record.optString("voiceState", "idle"))
      .put("lastError", issue)
      .put("detectedCount", (record.optJSONArray("events") ?: JSONArray()).length())
      .put("accessUntil", payload?.optLong("accessUntil") ?: 0)
      .put("configExpiresAt", payload?.optLong("expiresAt") ?: 0)
      .put("activeRules", payload?.optJSONArray("rules")?.length() ?: 0)
      .put("preferences", settings)
  }

  @Synchronized fun setPreferences(context: Context, settings: JSONObject) {
    val record = read(context)
    val existing = record.optJSONObject("preferences") ?: JSONObject()
    for (name in settings.keys()) existing.put(name, settings.get(name))
    record.put("preferences", preferences(existing))
    write(context, record)
  }

  @Synchronized fun owner(context: Context): String = read(context).optString("owner")
  @Synchronized fun events(context: Context): JSONArray = read(context).optJSONArray("events") ?: JSONArray()

  private fun replayKey(event: JSONObject): String = MessageDigest.getInstance("SHA-256")
    .digest((event.getString("bank") + "\u0000" + event.getString("reference")).toByteArray(Charsets.UTF_8))
    .joinToString("") { "%02x".format(it.toInt() and 255) }

  @Synchronized fun add(context: Context, event: JSONObject): Boolean {
    val record = read(context)
    val key = replayKey(event)
    val seen = record.optJSONArray("seen") ?: JSONArray()
    for (i in 0 until seen.length()) if (seen.getString(i) == key) return false
    val nextSeen = JSONArray().put(key)
    for (i in 0 until minOf(seen.length(), 9999)) nextSeen.put(seen.getString(i))
    val history = record.optJSONArray("events") ?: JSONArray()
    val nextHistory = JSONArray().put(event)
    for (i in 0 until minOf(history.length(), 499)) nextHistory.put(history.getJSONObject(i))
    record.put("seen", nextSeen).put("events", nextHistory)
    write(context, record)
    return true
  }

  @Synchronized fun voiceState(context: Context, value: String, eventId: String? = null) {
    val record = read(context)
    if (record.optString("owner").isEmpty()) return
    val events = record.optJSONArray("events") ?: JSONArray()
    if (eventId != null && (0 until events.length()).none { events.getJSONObject(it).optString("id") == eventId }) return
    record.put("voiceState", value)
    if (eventId != null) {
      for (i in 0 until events.length()) {
        val event = events.getJSONObject(i)
        if (event.optString("id") == eventId) event.put("announcementStatus", value)
      }
    }
    write(context, record)
  }

  @Synchronized fun clearHistory(context: Context) {
    val record = read(context).put("events", JSONArray())
    // Keep hashed replay keys so clearing the list does not announce old message updates again.
    write(context, record)
  }

  @Synchronized fun clear(context: Context) {
    check(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().clear().commit())
    keyStore().deleteEntry(ALIAS)
  }
}
