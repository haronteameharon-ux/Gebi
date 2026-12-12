package com.gebi.capture

import org.json.JSONArray
import org.json.JSONObject
import java.security.KeyPairGenerator
import java.security.Signature
import java.util.Base64

/** Real native parser and signature tests using synthetic message templates, not claimed bank production formats. */
fun main() {
  var checks = 0
  fun verify(ok: Boolean, message: String) { check(ok) { message }; checks++ }
  fun rejects(message: String, action: () -> Unit) {
    var rejected = false
    try { action() } catch (_: Exception) { rejected = true }
    verify(rejected, message)
  }
  val now = 1_800_000_000_000L
  fun rule() = JSONObject().put("id", "synthetic-credit-v1").put("bankId", "test-bank")
    .put("bankName", "Synthetic Test Bank").put("enabled", true).put("currency", "ETB")
    .put("packageNames", JSONArray().put("example.test.sms"))
    .put("senderNames", JSONArray().put("TESTBANK"))
    .put("creditTemplate", "You received ETB {amount}. Reference: {reference}.")
  fun payload() = JSONObject().put("version", 1).put("userId", "test-user")
    .put("issuedAt", now).put("expiresAt", now + 60_000).put("accessUntil", now + 120_000)
    .put("configVersion", "test-1").put("selectedBankIds", JSONArray().put("test-bank"))
    .put("rules", JSONArray().put(rule()))
  val body = "You received ETB 1,234.50. Reference: TEST-12345."
  fun parse(value: String = body, packageName: String = "example.test.sms", sender: String = "TESTBANK", config: JSONObject = payload()) =
    CaptureRules.parse(config, packageName, sender, value, now)
  val parsed = parse()
  verify(parsed != null && parsed.getLong("amountMinor") == 123450L, "Minor-unit amount must be exact")
  verify(parsed?.getString("status") == "detected", "A message is never settlement verification")
  verify(parsed?.has("body") == false, "No raw bank message may be stored")
  verify(parse(packageName = "evil.forged.app") == null, "Lookalike package must not match")
  verify(parse(sender = "TESTBANK plus") == null, "Sender must exactly match configured sender")
  verify(parse(value = body.replace("1,234.50", "1,23.50")) == null, "Malformed grouping must not be accepted")
  verify(parse(value = body.replace("1,234.50", "0.00")) == null, "Zero credit is not a payment")
  verify(parse(value = body.replace("1,234.50", "-50.00")) == null, "Debit amount cannot become income")
  verify(parse(value = body.replace("1,234.50", "1e6")) == null, "Scientific notation cannot become income")
  verify(parse(value = body.replace("1,234.50", "1.235")) == null, "Sub-cent amounts rejected")
  verify(parse(value = body.replace("received", "sent")) == null, "Sent messages excluded")
  verify(parse(value = "$body OTP 123456") == null, "One-time codes excluded")
  verify(parse(value = "$body offer") == null, "Promotional content excluded")
  verify(parse(value = "$body trailing text") == null, "Full template must match")
  val duplicateRules = payload().put("rules", JSONArray().put(rule()).put(rule().put("id", "second-rule")))
  verify(parse(config = duplicateRules) == null, "Ambiguous bank rules cannot produce money")
  val nameRule = rule().put("creditTemplate", "Dear {text}, you received ETB {amount}. Reference: {reference}.")
  val withName = payload().put("rules", JSONArray().put(nameRule))
  verify(parse(value = "Dear A customer, you received ETB 7.50. Reference: TEST-12345.", config = withName)?.getLong("amountMinor") == 750L, "Bounded recipient field supported")
  verify(parse(value = "Dear " + "A".repeat(121) + ", you received ETB 7.50. Reference: TEST-12345.", config = withName) == null, "Free text remains bounded")
  val footerRule = rule().put("creditTemplate", "You received ETB {amount}. Reference: {reference}. Never share your PIN.")
  verify(parse(value = "You received ETB 7.50. Reference: TEST-12345. Never share your PIN.", config = payload().put("rules", JSONArray().put(footerRule)))?.getLong("amountMinor") == 750L, "Exact approved security footer does not block a real credit template")
  verify(parse(value = "Dear OTP 123456, you received ETB 7.50. Reference: TEST-12345.", config = withName) == null, "Wildcard OTP content is excluded")
  val dotted = parse(value = "You received ETB 2.50. Reference: TEST.12345.")
  verify(dotted?.getLong("amountMinor") == 250L && dotted.getString("reference") == "TEST.12345", "Terminal suffix must not truncate decimals/references")
  rejects("Ambiguous decimal delimiter rejected") { CaptureRules.template("Received ETB {amount}.{reference}") }
  rejects("Ambiguous reference delimiter rejected") { CaptureRules.template("Received: {reference}.{text} ETB {amount}") }
  rejects("Adjacent placeholders rejected") { CaptureRules.template("Received ETB {amount}{text} Reference {reference}") }
  rejects("Unknown placeholder rejected") { CaptureRules.template("Received ETB {amount} for {secret}. Reference {reference}.") }
  rejects("Templates need a positive receipt phrase") { CaptureRules.template("ETB {amount}. Reference {reference}.") }
  rejects("Templates need explicit currency") { CaptureRules.template("Received {amount}. Reference {reference}.") }
  val literalRegex = rule().put("creditTemplate", "Received ETB {amount}. (a+)+ Reference: {reference}.")
  val literalConfig = payload().put("rules", JSONArray().put(literalRegex))
  verify(parse(value = "Received ETB 1.00. aaaa Reference: TEST-12345.", config = literalConfig) == null, "Regex-looking operators are literals")

  val pair = KeyPairGenerator.getInstance("RSA").apply { initialize(2048) }.generateKeyPair()
  val pem = "-----BEGIN PUBLIC KEY-----\n" + Base64.getEncoder().encodeToString(pair.public.encoded) + "\n-----END PUBLIC KEY-----"
  fun token(input: JSONObject): String {
    val content = Base64.getUrlEncoder().withoutPadding().encodeToString(input.toString().toByteArray(Charsets.UTF_8))
    val signature = Signature.getInstance("SHA256withRSA").apply { initSign(pair.private); update(content.toByteArray(Charsets.US_ASCII)) }.sign()
    return content + "." + Base64.getUrlEncoder().withoutPadding().encodeToString(signature)
  }
  val signed = token(payload())
  verify(CaptureLicense.verifyKey(pem, signed, now).getString("userId") == "test-user", "Real RSA signature must verify")
  rejects("Expired trial config rejected") { CaptureLicense.verifyKey(pem, token(payload().put("accessUntil", now)), now) }
  rejects("Expired offline lease rejected") { CaptureLicense.verifyKey(pem, signed, now + 60_000) }
  rejects("Lease beyond access rejected") { CaptureLicense.verifyKey(pem, token(payload().put("expiresAt", now + 180_000)), now) }
  rejects("Lease longer than 24 hours rejected") { CaptureLicense.verifyKey(pem, token(payload().put("expiresAt", now + 86_400_001).put("accessUntil", now + 99_000_000)), now) }
  rejects("Future-issued config rejected") { CaptureLicense.verifyKey(pem, token(payload().put("issuedAt", now + 61_000).put("expiresAt", now + 90_000)), now) }
  val components = signed.split('.')
  val tampered = Base64.getUrlEncoder().withoutPadding().encodeToString(payload().put("userId", "attacker").toString().toByteArray()) + "." + components[1]
  rejects("Modified signed data rejected") { CaptureLicense.verifyKey(pem, tampered, now) }
  rejects("Nonselected bank rule rejected") { CaptureLicense.verifyKey(pem, token(payload().put("selectedBankIds", JSONArray().put("other-bank"))), now) }
  verify(CaptureTime.effective(now - 600_000, 32_000, now, 2_000, 7, 7) == now + 30_000, "Clock rollback cannot extend a cached lease")
  val expiredMonotonic = CaptureTime.effective(now - 600_000, 62_000, now, 2_000, 7, 7)
  rejects("Same-token replay with rolled-back wall clock stays expired") { CaptureLicense.verifyKey(pem, signed, expiredMonotonic) }
  rejects("Reboot invalidates cache even if new uptime exceeds old anchor") { CaptureTime.effective(now, 200_000, now, 2_000, 8, 7) }
  rejects("Reversed uptime invalidates cache") { CaptureTime.effective(now, 1_000, now, 2_000, 7, 7) }
  println("Native message parser, clock and RSA entitlement: $checks checks passed.")
}
