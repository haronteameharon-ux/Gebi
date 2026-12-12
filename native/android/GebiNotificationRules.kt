package com.gebi.capture

import android.content.Context
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import java.math.BigDecimal
import java.security.KeyFactory
import java.security.Signature
import java.security.interfaces.RSAPublicKey
import java.security.spec.X509EncodedKeySpec
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID

/** No executable regular expression arrives from the server. Literal templates use deterministic delimiters. */
internal object CaptureRules {
  private val safeId = Regex("[A-Za-z0-9_-]{1,80}")
  private val packageId = Regex("[A-Za-z][A-Za-z0-9_]*(?:\\.[A-Za-z][A-Za-z0-9_]*)+")
  private val rejected = Regex("\\b(?:otp|pin|password|verification[ -]?code|one[ -]?time|debited|withdrawn|withdrawal|reversed|reversal|refund|failed|unsuccessful|sent|send|loan|offer|promotion)\\b", RegexOption.IGNORE_CASE)
  private val tokens = Regex("\\{(amount|reference|text)\\}")
  private val incoming = Regex("\\b(?:credit(?:ed)?|received|deposit(?:ed)?)\\b", RegexOption.IGNORE_CASE)
  private val currency = Regex("\\b(?:ETB|birr)\\b", RegexOption.IGNORE_CASE)
  private const val amountRegex = "(?:[0-9]{1,9}|[0-9]{1,3}(?:,[0-9]{3}){1,2})(?:\\.[0-9]{1,2})?"
  private const val referenceRegex = "[A-Za-z0-9_./:-]{5,100}"

  fun strings(array: JSONArray, limit: Int, maximumLength: Int): List<String> {
    require(array.length() in 1..limit)
    return (0 until array.length()).map {
      val value = array.getString(it)
      require(value.isNotBlank() && value.length <= maximumLength && !value.any { c -> c.code < 32 || c.code == 127 })
      value
    }.also { require(it.toSet().size == it.size) }
  }

  data class Template(val fields: List<String>, val literals: List<String>, val caseSensitive: Boolean) {
    /** Consume the FIRST literal delimiter only. No regex backtracking or guessing between multiple matches. */
    fun match(body: String): Triple<String, String, List<String>>? {
      if (!body.startsWith(literals.first(), ignoreCase = !caseSensitive)) return null
      var offset = literals.first().length
      var amount: String? = null
      var reference: String? = null
      val textFields = mutableListOf<String>()
      for (i in fields.indices) {
        val delimiter = literals[i + 1]
        val end = if (i == fields.lastIndex) {
          if (!body.endsWith(delimiter, ignoreCase = !caseSensitive)) return null
          body.length - delimiter.length
        } else body.indexOf(delimiter, offset, ignoreCase = !caseSensitive)
        if (end < offset) return null
        val value = body.substring(offset, end)
        when (fields[i]) {
          "amount" -> { if (!Regex(amountRegex).matches(value)) return null; amount = value }
          "reference" -> { if (!Regex(referenceRegex).matches(value)) return null; reference = value }
          "text" -> { if (value.length > 120 || value.contains('\n') || value.contains('\r')) return null; textFields.add(value) }
        }
        offset = end + delimiter.length
      }
      if (offset != body.length || amount == null || reference == null) return null
      return Triple(amount, reference, textFields)
    }
  }

  fun template(value: String, caseSensitive: Boolean = false): Template {
    require(value.length in 10..800)
    require(!value.any { it == '\u0000' || it == '\r' })
    val found = tokens.findAll(value).toList()
    require(found.count { it.groupValues[1] == "amount" } == 1)
    require(found.count { it.groupValues[1] == "reference" } == 1)
    require(found.count { it.groupValues[1] == "text" } <= 6)
    val literal = tokens.replace(value, "")
    require(!literal.contains('{') && !literal.contains('}'))
    require(incoming.containsMatchIn(literal) && currency.containsMatchIn(literal))
    val fields = mutableListOf<String>()
    val literals = mutableListOf<String>()
    var offset = 0
    for (part in found) {
      val delimiter = value.substring(offset, part.range.first)
      // A real literal separator between placeholders makes parsing deterministic.
      require(fields.isEmpty() || delimiter.isNotBlank())
      literals.add(delimiter)
      fields.add(part.groupValues[1])
      offset = part.range.last + 1
    }
    literals.add(value.substring(offset))
    for (i in 0 until fields.lastIndex) {
      val delimiter = literals[i + 1]
      if (fields[i] == "amount") require(delimiter.any { it !in "0123456789,." })
      if (fields[i] == "reference") require(delimiter.any { !it.isLetterOrDigit() && it !in "_./:-" })
    }
    return Template(fields, literals, caseSensitive)
  }

  fun validate(payload: JSONObject) {
    require(payload.getInt("version") == 1)
    require(safeId.matches(payload.getString("userId")))
    require(payload.getString("configVersion").length in 1..100)
    val selectedArray = payload.getJSONArray("selectedBankIds")
    require(selectedArray.length() <= 100)
    val selected = (0 until selectedArray.length()).map { selectedArray.getString(it) }.toSet()
    require(selected.size == selectedArray.length() && selected.all { safeId.matches(it) })
    val rules = payload.getJSONArray("rules")
    require(rules.length() <= 100)
    val ids = mutableSetOf<String>()
    for (i in 0 until rules.length()) {
      val rule = rules.getJSONObject(i)
      require(rule.getBoolean("enabled"))
      require(rule.getString("currency") == "ETB")
      require(safeId.matches(rule.getString("id")) && ids.add(rule.getString("id")))
      require(rule.getString("bankId") in selected)
      require(rule.getString("bankName").length in 1..100)
      require(!rule.getString("bankName").any { it.code < 32 || it.code == 127 })
      require(strings(rule.getJSONArray("packageNames"), 20, 150).all { packageId.matches(it) })
      strings(rule.getJSONArray("senderNames"), 30, 100)
      template(rule.getString("creditTemplate"), rule.optBoolean("caseSensitive", false))
    }
  }

  fun parse(payload: JSONObject, packageName: String, sender: String, body: String, at: Long): JSONObject? {
    if (sender.length !in 1..100 || body.length !in 1..2000
      || body.any { it == '\u0000' || it == '\u202E' || it == '\u202D' }) return null
    val rules = payload.getJSONArray("rules")
    var candidate: JSONObject? = null
    for (i in 0 until rules.length()) {
      val rule = rules.getJSONObject(i)
      if (!rule.optBoolean("enabled")) continue
      val packages = rule.getJSONArray("packageNames")
      if ((0 until packages.length()).none { packages.getString(it) == packageName }) continue
      val senders = rule.getJSONArray("senderNames")
      if ((0 until senders.length()).none { senders.getString(it) == sender }) continue
      val match = template(rule.getString("creditTemplate"), rule.optBoolean("caseSensitive", false)).match(body) ?: continue
      // Negative transaction/OTP text can never enter through a wildcard. Vetted literal safety footers are allowed.
      if (match.third.any { rejected.containsMatchIn(it) }) continue
      val amountText = match.first
      val amount = try { BigDecimal(amountText.replace(",", "")).movePointRight(2).longValueExact() }
        catch (_: Exception) { continue }
      if (amount <= 0 || amount > 99_999_999_999L) continue
      val reference = match.second
      if (!reference.matches(Regex(referenceRegex))) continue
      // More than one matching rule is a configuration error; never guess the institution.
      if (candidate != null) return null
      candidate = JSONObject()
        .put("id", UUID.randomUUID().toString()).put("bank", rule.getString("bankId"))
        .put("bankName", rule.getString("bankName")).put("reference", reference)
        .put("amountMinor", amount).put("status", "detected").put("source", "notification")
        .put("announcementStatus", "pending")
        .put("at", SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
          timeZone = TimeZone.getTimeZone("UTC")
        }.format(Date(at)))
    }
    return candidate
  }
}

internal object CaptureLicense {
  const val MAX_OFFLINE_MS = 86_400_000L

  /** Signature is over the ASCII base64url payload segment, matching the server contract. */
  fun verify(context: Context, token: String, now: Long): JSONObject {
    val pem = context.assets.open("gebi-entitlement-public.pem").bufferedReader().use { it.readText() }
    return verifyKey(pem, token, now)
  }

  fun verifyKey(pem: String, token: String, now: Long): JSONObject {
    require(token.length in 50..120_000)
    val parts = token.split('.')
    require(parts.size == 2 && parts.all { Regex("[A-Za-z0-9_-]+").matches(it) })
    val encoded = pem.replace("-----BEGIN PUBLIC KEY-----", "")
      .replace("-----END PUBLIC KEY-----", "").replace(Regex("\\s"), "")
    require(encoded.isNotEmpty())
    val publicKey = KeyFactory.getInstance("RSA").generatePublic(X509EncodedKeySpec(Base64.decode(encoded, Base64.DEFAULT)))
    require(publicKey is RSAPublicKey && publicKey.modulus.bitLength() >= 2048)
    val verifier = Signature.getInstance("SHA256withRSA")
    verifier.initVerify(publicKey)
    verifier.update(parts[0].toByteArray(Charsets.US_ASCII))
    require(verifier.verify(Base64.decode(parts[1], Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)))
    val json = Base64.decode(parts[0], Base64.URL_SAFE or Base64.NO_WRAP or Base64.NO_PADDING)
    require(json.size <= 80_000)
    val payload = JSONObject(json.toString(Charsets.UTF_8))
    val issued = payload.getLong("issuedAt")
    val expires = payload.getLong("expiresAt")
    val access = payload.getLong("accessUntil")
    require(issued > 0 && issued <= now + 60_000 && expires > now && access > now)
    require(expires > issued && expires - issued <= MAX_OFFLINE_MS && expires <= access)
    CaptureRules.validate(payload)
    return payload
  }
}

/** Epoch time progresses with device uptime; a reboot invalidates the cached offline lease. */
internal object CaptureTime {
  fun effective(wall: Long, elapsed: Long, anchorWall: Long, anchorElapsed: Long, boot: Int, anchorBoot: Int): Long {
    require(boot >= 0 && boot == anchorBoot) { "Refresh monitoring after restarting the phone" }
    require(anchorWall > 0 && anchorElapsed >= 0 && elapsed >= anchorElapsed) { "Refresh monitoring after restarting the phone" }
    return maxOf(wall, anchorWall + elapsed - anchorElapsed)
  }
}
