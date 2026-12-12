# Message-mode SaaS operations

This runbook covers Android notification-based Gebi, server-managed access, and direct telebirr subscription checkout. Set `GEBI_SERVICE_MODE=messages` explicitly. Retained bank-linking/Expo push paths are legacy and have different diagnostics.

## Before accepting customers

Use `NODE_ENV=production`, durable `DB_PATH`, a controlled HTTPS edge, exact `TRUSTED_PROXY_IPS`, and `PUBLIC_API_ORIGIN`. Production validation rejects missing required settings. Keep private keys/provider/operator secrets outside the app bundle, repository, public config, and support tickets. Deployment wiring is in [deploy/README.md](../deploy/README.md); variables are listed in [server/.env.example](../server/.env.example).

Provide an operator-owned JSON file through `GEBI_SERVICE_CONFIG_FILE`. The example supplies 15 trial days, ETB 20 monthly, CBE/telebirr names, and **no message templates**. Add approved templates and actual support/privacy/terms details. Configuration loads at startup: replace it atomically, increment its version, validate in staging, and restart the API.

Message-mode production requires independent `OTP_SECRET`, `TRIAL_IDENTITY_SECRET`, and `OPERATOR_TOKEN` values of at least 32 characters, a real HTTPS SMS adapter/token, and an RSA entitlement private key. The matching public key must be bundled into Android. Taking payment additionally requires approved telebirr merchant/app identifiers, app secret, merchant private key, platform public key, API/checkout origins, and a whitelisted HTTPS callback URL.

Trials begin on first successful phone verification, even if message setup is incomplete. **Finish parser/provider setup before inviting customers.** Checkout is blocked without a selected supported rule and signing key, but that safeguard does not defer trial start.

Use `GEBI_DISTRIBUTION_CHANNEL=direct` for direct Android distribution. `web` supports the same checkout; `play` reports unavailable billing until a separate Play billing integration exists.

## Diagnostics actually implemented

| Diagnostic | Implemented output | Meaning and limits |
| --- | --- | --- |
| `GET /health` | `ok`, `otpConfigured`, `webhookConfigured` | Public liveness. `webhookConfigured` is the **legacy payment HMAC**, not telebirr, and may be false in a healthy message-mode service. |
| `GET /v1/app-config` | Plan/catalog, `auth.configured`, `billing.configured`, `messageDetection.configured`, bank `configured`, offline hours | Configuration validation/presence, not live provider or handset checks. Check bank `enabled` too. |
| `GET /v1/subscription` | Authenticated status, access flag, trial/paid dates, `serverTime` | Server-authoritative access for this account. Keep the server clock synchronized. |
| `GET /v1/device/config` | Authenticated signed config/payload | Access and signing issuance. Check selected banks/rule count; a signature does not prove a useful template. |
| `GET /v1/billing/history` | Last 100 owned checkouts | Status, amount, and granted periods; not a full accounting export. |
| Android capture state | `available`, `configured`, `enabled`, `active`, `notificationAccess`, `listenerConnected`, `overlayGranted`, `alertPermission`, `alertChannelEnabled`, `activeRules`, expiry times, `voiceState`, `lastError` | This phone's state. `active` does not prove detection, display, or audible speech. |
| `GET /v1/operator/readiness` | Private operator-authenticated **legacy Expo outbox** counts/ages | Not message-mode or telebirr readiness; do not use as the SaaS probe. |

Legacy readiness returns HTTP 503 if Expo configuration is absent or the oldest queued job is at least 300 seconds old. A message deployment without Expo can therefore return 503 there while its SaaS paths work. Fields are `ok`, `pushConfigured`, `pending`, `queued`, `oldestPendingSeconds`, `oldestQueuedSeconds`, and `failedLast24h`. Submitted receipt polling is excluded from queued age. Recent failures use failure transition time; old migrated failures with unknown timestamps are excluded. The public proxy blocks operator paths; use a private TLS management route.

There is no combined SaaS readiness endpoint, live telebirr probe, fleet capture dashboard, or background reconciliation worker in this version. Monitor the individual boundaries above.

## Failure responses and recovery

HTTP failures contain an `error` string and status, not a standardized machine-readable `code` field. Do not make automation depend on exact English message wording.

| Signal | Meaning | Response |
| --- | --- | --- |
| HTTP 400 | Invalid input/config selection or malformed provider payload | Correct it before retrying. |
| HTTP 401 during OTP verification | Wrong, expired, consumed, or exhausted code | Request another after resend limits; phone failure limits persist. |
| HTTP 401 on protected/device config routes | Expired/revoked/invalid session | App clears authenticated state/local capture; sign in again. |
| HTTP 401 on billing callback | Invalid telebirr signature | Check platform key/payload integrity. Never grant from an unverified callback. |
| HTTP 402 on device config | Trial/paid access expired | Capture pauses; keep the account and resolve payment, then refresh. |
| HTTP 404 on bank-link routes | Disabled legacy path in message mode | Use message preferences/notification access. |
| HTTP 409 on verification | Order/amount/currency/merchant mismatch or replay protection | Keep access unchanged; investigate the merchant ledger. |
| HTTP 426 | Production request not recognized as HTTPS | Repair TLS/proxy configuration; retain the production check. |
| HTTP 429 | Phone/IP/user limit | Back off; honor `Retry-After` when present. Some phone limits return only error text. |
| HTTP 503 | Missing setup, delivery/provider failure, signature failure, unavailable signing, or unsupported Play billing | Diagnose the affected route; this is not successful sign-in or payment. |
| Native `NATIVE_ANDROID_REQUIRED` | Browser/unsupported platform/build without capture module | Use the installed Android build for capture. |
| Native `REFRESH_REQUIRED` | Lease/signature/time validation failure or phone reboot | Open online and refresh; check phone/server time and matching keys. |
| Native `CAPTURE_UNAVAILABLE` | Native config/storage/action failure | Check state/permissions and refresh. Export needed history before clearing app data. |
| Native `SETTINGS_UNAVAILABLE` | Cannot open permission screen | Open the relevant Android settings manually. |

Temporary public-config/account fetch failures preserve stored login for retry. Terminal authenticated 401 invalidates it. Device-config 402 pauses capture without deleting the profile. Do not respond to ordinary network failure by repeatedly deleting app data or requesting OTPs.

## Daily phone operation

Signed leases last at most 24 hours and never beyond subscription end; `offlineEntitlementHours` can shorten this. Open Gebi online before expiry and after every restart. Foreground entry and the five-minute timer while open refresh access. **No background worker renews a lease while the app remains closed.**

Check selected bank support, enabled capture, notification access, and listener connection. Overlay access is optional and governs floating alerts, not reading. Gebi alert permission/channel governs its own notifications. The source app must post readable text with the configured title/format.

Only new notifications are processed. No inbox import or tray replay fills a permission/lease/restart gap. History retains 500 entries; totals/CSV cover that local set. Clear history keeps up to 10,000 duplicate hashes. Sign-out/account switching clears local capture. Export first when these records are needed elsewhere.

For missing voice, check enabled speech, selected language, installed offline voice, quiet hours, Android sound/DND settings, and background-service conditions. Voice testing belongs in Settings. A fallback alert may require opening/replay. State or utterance start does not prove audibility. [Android foreground-service restrictions](https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start) apply.

## Updating bank formats

Use consented, redacted examples and verify the actual package/title on a physical phone. Keep names, account numbers, balances, and real transaction references out of fixtures/logs/source control. A bank catalog name alone does not prove an integration.

Templates use one `{amount}`, one `{reference}`, and at most six `{text}` fields with literal separators. Ambiguous separators are rejected. The present validator requires an ETB/birr literal and an incoming English credit/received/deposit phrase; additional language formats require deliberate parser work. Do not broaden templates into generic number matching.

Test legitimate credits alongside debits, OTPs, failed/reversed transfers, duplicate updates, grouped notifications, changed footers, decimal/grouped amounts, and ambiguous matches. Unknown formats must fail closed. Version the config, restart the API, and refresh phones. Offline devices retain their signed rules until refresh/expiry; urgent removal cannot recall an already issued lease.

## Subscription and telebirr incidents

Checkout creates a unique merchant order and immutable server price snapshot. Repeated checkout requests reuse unfinished orders. Payment is manual; no recurring debit is scheduled. Merchant requests use separate merchant/platform keys, signed preorder/query calls, verified responses, and callbacks that trigger an authoritative query.

After checkout, use the app's payment-verification action. `POST /v1/billing/verify` takes an owned checkout `id`. Redirects, screenshots, detected messages, and callbacks alone cannot grant access. Exact order, amount, ETB currency, and success status must match. Concurrent/repeated verification grants one period only.

For pending orders, retain the ID and retry verification when the provider is available. A valid terminal query status such as `ORDER_CLOSED` closes the order locally, allowing a new checkout. Unknown/mismatched results grant nothing. No periodic reconciliation worker is implemented; callbacks and explicit verify requests drive updates. A creation timeout may require merchant investigation using the existing order reference. Do not discard an ambiguous order just to request another payment.

If payment succeeded but access did not change, compare the merchant order and stored snapshot through authorized support, repair configuration/signature failures, then retry verification. Automatic refunds, disputes, chargebacks, and operator entitlement editing are not provided. Follow the merchant support process and retain appropriate evidence.

Before live charges, validate whitelist, API/checkout origins, decimal ETB amounts, RSA-PSS, and hosted URL encoding in the approved sandbox. Obtain the production checkout origin from the merchant configuration. See [RESEARCH_SAAS.md](RESEARCH_SAAS.md).

## Monitoring and logs

Use hosting/provider tools to monitor API availability/latency, authenticated success, SMS delivery failures, telebirr verification errors, pending-order age, disk space, and backup completion. Log necessary metadata only: no bearer tokens, OTPs, raw provider bodies, or notification text. Keep customer-specific investigations private.

Production security events have `type: "gebi.security"`, fixed `event`, HTTP `status`, and UTC `at`. Implemented names include `auth_start`, `auth_verify`, `profile_delete`, `session_revoke`, `rate_limited`, and `server_failure`; legacy names are `operator_link`, `payment_ingest`, `push_register`, and `push_remove`. HTTP 5xx maps to `server_failure`, 429 to `rate_limited`.

Dedicated billing-success/pending, lease, and device-delivery metrics are **not implemented**. Missing success logs do not prove failure, and quiet logs do not prove handset operation. Use safe host/proxy metrics and authorized read-only database/provider inspection where needed. Restrict log access/retention; see [OWASP logging guidance](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html).

## SQLite backup and recovery

Run one API instance on a durable local SQLite volume. The service enables WAL, foreign keys, and a five-second busy timeout. Data includes phone/profile details, sessions, preferences, subscription dates, checkouts, OTP limits, trial claims, and billing replay hashes. File permissions are restrictive; database encryption is not provided. Use encrypted storage/backups and limited access.

Take consistent backups with SQLite's online backup API, CLI `.backup`, or another documented SQLite-aware method. Do not copy only the live main file while writes continue: committed data can remain in the WAL. See [SQLite backup](https://sqlite.org/backup.html) and [WAL documentation](https://sqlite.org/wal.html). Scheduling backups is an operator responsibility; no backup service is included.

For a restore drill:

1. Restore to isolated staging with compatible application/schema versions. Disable external SMS/payment side effects there.
2. Run SQLite integrity checks; verify representative entitlement periods, checkout statuses, and trial-claim counts without logging customer records.
3. Confirm a previously used phone gets no new trial and a used payment grants no second period. Preserve `trial_claims`, `billing_receipts`, and the stable trial secret during migrations.
4. For an actual restore, stop writes and preserve the current DB/WAL for investigation. Restore to a clean location; do not combine an old DB with unrelated WAL/SHM files.
5. Reconcile merchant payments newer than the backup before normal operation. An old backup can lose entitlement and replay records; the provider ledger must resolve the gap.

Include config/key-version references and recovery instructions in the operational plan. Keep secrets in the approved secret manager, separate from public backup locations. Historical backups can contain deleted profiles; retention/expiry must follow the published policy. Profile deletion does not immediately erase every backup.

## Credential rotation

| Credential | Rotation requirement |
| --- | --- |
| `OTP_SECRET` | Replacing it invalidates pending OTP digests and changes general throttle keys. Keep trial identity independent. Existing session digests do not use this key. |
| `OTP_PROVIDER_TOKEN` | Rotate with the adapter and verify real delivery without logging codes/tokens. |
| `TRIAL_IDENTITY_SECRET` | Keep stable. No key-versioning/dual-key migration exists. A simple swap makes old tombstones unrecognizable and can reset trials. Migration must account for deleted users whose raw phone no longer exists. |
| Entitlement RSA key | Coordinate server private key and Android bundled public key. There is no trust-key ring: a server-only swap breaks existing builds. Plan the upgrade window and outstanding leases. |
| telebirr merchant/app credentials | Follow merchant rotation procedures; validate signed preorder/query/callback behavior. Keep merchant signing and platform-verification keys distinct. |
| telebirr platform public key | Obtain authenticated provider key updates; never trust a key in an incoming callback. |
| `OPERATOR_TOKEN` | Rotate through the secret manager and update private management clients. Never bundle it in the app. |

For compromised sessions, use the existing authenticated revocation API or a controlled incident procedure. Remote revocation applies on API refresh; a disconnected phone can retain its remaining signed lease. Local sign-out attempts immediate cleanup. Instant fleet-wide offline revocation is not provided.

## Release evidence

Controlled HTTP/SQLite, billing-signature/replay, parser, and client-race tests exercise implementation. Native compile checks do not prove phone behavior. Record actual SMS verification, approved CBE/telebirr notification samples, merchant sandbox/live acceptance, and physical-device results across foreground/background, reboot, permission changes, hidden previews, sound settings, and lease expiry before launch.

No configuration flag substitutes for these checks. Publish the actual retention/support terms, keep incomplete integrations visibly unconfigured, and do not charge for a selected bank the app cannot detect.
