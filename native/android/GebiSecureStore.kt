package com.gebi.sms

import android.content.Context
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyStore
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

/**
 * Parsed SMS records and preferences only. Raw SMS/OTP bodies are never stored.
 * Values use AES-GCM; the non-exportable AES key belongs to this app's Keystore.
 */
internal object SmsStore {
  private const val KEY_ALIAS = "gebi.sms.storage.v1"
  private const val PREFS_NAME = "gebi_sms_encrypted"
  private const val LEGACY_PREFS_NAME = "gebi_sms"

  private fun prefs(context: Context) =
    context.getSharedPreferences(PREFS_NAME, Context.MODE_PRIVATE)

  private fun keyStore() = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }

  private fun secretKey(): SecretKey {
    val store = keyStore()
    (store.getKey(KEY_ALIAS, null) as? SecretKey)?.let { return it }
    val generator = KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore")
    generator.init(
      KeyGenParameterSpec.Builder(
        KEY_ALIAS, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT
      )
        .setBlockModes(KeyProperties.BLOCK_MODE_GCM)
        .setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE)
        .setRandomizedEncryptionRequired(true)
        .build()
    )
    return generator.generateKey()
  }

  private fun read(context: Context, name: String, fallback: String): String {
    val encoded = prefs(context).getString(name, null) ?: return fallback
    require(encoded.startsWith("v1:")) { "Unsupported encrypted record" }
    val bytes = Base64.decode(encoded.substring(3), Base64.NO_WRAP)
    require(bytes.size >= 28) { "Invalid encrypted record" }
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.DECRYPT_MODE, secretKey(), GCMParameterSpec(128, bytes.copyOfRange(0, 12)))
    cipher.updateAAD(name.toByteArray(Charsets.UTF_8))
    return cipher.doFinal(bytes.copyOfRange(12, bytes.size)).toString(Charsets.UTF_8)
  }

  private fun write(context: Context, name: String, value: String) {
    val cipher = Cipher.getInstance("AES/GCM/NoPadding")
    cipher.init(Cipher.ENCRYPT_MODE, secretKey())
    cipher.updateAAD(name.toByteArray(Charsets.UTF_8))
    val encrypted = cipher.iv + cipher.doFinal(value.toByteArray(Charsets.UTF_8))
    val encoded = "v1:" + Base64.encodeToString(encrypted, Base64.NO_WRAP)
    check(prefs(context).edit().putString(name, encoded).commit()) { "SMS storage unavailable" }
  }

  @Synchronized
  fun owner(context: Context): String? = read(context, "owner", "").ifBlank { null }

  @Synchronized
  fun setOwner(context: Context, userId: String) {
    require(userId.matches(Regex("[A-Za-z0-9_-]{1,80}")))
    val old = try { owner(context) } catch (_: Exception) { null }
    if (old != userId) {
      clear(context)
      write(context, "owner", userId)
    }
    // Discard any unencrypted records from the unreleased early prototype.
    context.getSharedPreferences(LEGACY_PREFS_NAME, Context.MODE_PRIVATE).edit().clear().commit()
  }

  @Synchronized
  fun configure(context: Context, config: JSONObject) {
    require(owner(context) != null) { "A signed-in account is required" }
    write(context, "config", config.toString())
  }

  @Synchronized
  fun config(context: Context) = JSONObject(read(context, "config", "{}"))

  @Synchronized
  fun events(context: Context) = JSONArray(read(context, "events", "[]"))

  @Synchronized
  fun add(context: Context, payment: JSONObject): Boolean {
    val existing = events(context)
    for (index in 0 until existing.length()) {
      val event = existing.getJSONObject(index)
      if (event.optString("reference") == payment.optString("reference")
        && event.optString("bank") == payment.optString("bank")) return false
    }
    val updated = JSONArray().put(payment)
    for (index in 0 until minOf(499, existing.length())) updated.put(existing.getJSONObject(index))
    write(context, "events", updated.toString())
    return true
  }

  @Synchronized
  fun claimVoice(context: Context, eventKey: String): String? {
    require(eventKey.matches(Regex("[a-z]+:[A-Za-z0-9_./:-]{1,100}")))
    require(owner(context) != null)
    val history = JSONObject(read(context, "announcements", "{}"))
    val now = System.currentTimeMillis()
    val existing = history.optJSONObject(eventKey)
    if (existing != null && (existing.optBoolean("completed")
        || now - existing.optLong("at") < 45_000)) return null
    val claim = UUID.randomUUID().toString()
    history.put(eventKey, JSONObject().put("claim", claim).put("at", now).put("completed", false))
    val oldest = history.keys().asSequence().toList()
      .sortedBy { history.getJSONObject(it).optLong("at") }
    oldest.take(maxOf(0, oldest.size - 512)).forEach { history.remove(it) }
    write(context, "announcements", history.toString())
    return claim
  }

  @Synchronized
  fun finishVoice(context: Context, eventKey: String, claim: String, completed: Boolean) {
    val history = JSONObject(read(context, "announcements", "{}"))
    val record = history.optJSONObject(eventKey) ?: return
    if (record.optString("claim") != claim) return
    if (completed) record.put("completed", true).put("at", System.currentTimeMillis())
    else if (!record.optBoolean("completed")) history.remove(eventKey)
    write(context, "announcements", history.toString())
  }

  @Synchronized
  fun clear(context: Context) {
    val cleared = prefs(context).edit().clear().commit()
    context.getSharedPreferences(LEGACY_PREFS_NAME, Context.MODE_PRIVATE).edit().clear().commit()
    // Erase the key as well: old copied ciphertext cannot be reopened.
    keyStore().deleteEntry(KEY_ALIAS)
    check(cleared) { "SMS storage unavailable" }
  }
}
