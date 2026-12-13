# Security and privacy boundaries

This document describes the implemented **message-mode SaaS**, reviewed on 12 December 2026. Run the API with `GEBI_SERVICE_MODE=messages`. The current app uses Android notification access, local message parsing, server-managed subscriptions, and direct telebirr checkout for its subscription fees. The retained bank-linking and Expo push code is a legacy path.

## What a detected payment means

Gebi reads newly posted notifications from configured Android packages and exact sender titles after the user grants notification access. It does not connect to a bank account, retrieve an inbox, or ask for a bank password, PIN, or bank OTP. Overlay permission only permits a floating alert; it does not grant permission to read messages.

A matching message produces a **local detected payment**, not a bank-verified receipt or proof of settlement. A package name and sender title are filters, not cryptographic proof that a transfer happened. Spoofed SMS, misleading notifications, changed bank formats, and compromised devices remain risks. Users must check their bank or wallet when confirmation is required. Gebi does not use these detections to issue subscriptions or move money.

Direct telebirr verification applies to payments **to Gebi for its subscription**. It does not provide access to the customer's general telebirr transactions or CBE account.

## Authentication and sessions

New accounts supply a name and an Ethiopian phone number. The name stays on the pending challenge until verification succeeds. A subsequent login does not overwrite an existing nonempty profile name; authenticated profile editing is separate.

The API generates six random decimal digits and sends them through a configured real SMS adapter. It stores an HMAC digest of the code. There is no fallback code, demo account, or successful sign-in when delivery is unconfigured or fails.

| Control | Implemented limit |
| --- | --- |
| Code lifetime | Five minutes; successful verification consumes it |
| Attempts per challenge | At most five |
| Failed guesses across resends | Ten per phone in a one-hour failure window; resend does not reset it |
| Resend interval | At least 60 seconds |
| Phone delivery requests | At most five per hour |
| IP delivery requests | At most 30 per hour |
| IP verification requests | At most 60 per ten minutes |
| General IP requests | 600 per minute by default, configurable within server bounds |
| Authenticated requests | 300 per user per minute |
| Session lifetime | Message service: 30 days idle and 90 days absolute; legacy: seven days idle and 30 days absolute; deployments can shorten both |

Successful verification clears that phone's failed-guess counter. Guess counts and throttles persist across server restarts. General IP/user throttle keys are keyed hashes. Phone challenge/failure records contain the phone number and remain in the restricted server database.

Sessions use 32 random bytes encoded as opaque bearer tokens; the database stores SHA-256 digests. Protected routes check authentication and ownership. Sessions are capped at 20 per user, with account-scoped list/revocation APIs. Native tokens use OS-backed SecureStore. Browser tokens remain in memory, not localStorage; page reload requires sign-in again.

Phone OTP proves control of a number at that moment. It is not identity proofing or phishing-resistant multifactor authentication, and does not prevent SIM swaps or reassigned-number access. The six-digit choice and strict guessing limits follow the direction of [NIST authentication guidance](https://pages.nist.gov/800-63-4/sp800-63b.html); this is not a certified assurance-level claim.

## Local processing and data

The listener filters packages before reading relevant notification fields. It ignores its own notifications, ongoing/group-summary notifications, messages older than five minutes, and timestamps more than a minute in the future. It does not replay the notification tray on connection. Only a full match of an approved incoming-credit template creates a detection; missing/ambiguous matches and invalid amounts/references are ignored.

The server supplies bounded literal templates, not executable regular expressions or scripts. Each has one amount, one reference, and at most six bounded text fields. The parser uses deterministic literal separators, checks the complete message, represents amounts as integer minor units, and rejects debit/OTP/promotional content in captured free-text fields. Vetted literal safety notices can contain words such as PIN. Templates still need validation against consented, redacted bank examples.

Raw message bodies are neither persisted by this capture module nor uploaded to the API. The current app has no message-ingestion flow. The server stores profiles, preferences, sessions, subscription state, trial claims, and Gebi billing records. Detections stay on the phone.

The native store uses AES-GCM with an Android Keystore key. One committed encrypted document contains the owner, configuration, preferences, history, and duplicate hashes. Android backup is disabled. Device/OS compromise remains outside these guarantees; Keystore hardware protection depends on the device. See [Android Keystore](https://developer.android.com/privacy-and-security/keystore).

| Local data/action | Retention and behavior |
| --- | --- |
| Detected payments | Latest 500 entries: bank, amount, reference, time, announcement status |
| Duplicate suppression | Latest 10,000 hashes of bank plus reference |
| Clear history | Removes entries; preserves duplicate hashes |
| Sign-out/account switch | Clears the local capture session and its encryption key through native cleanup |
| CSV export | User-initiated export of retained entries; the file is outside the encrypted store |

Totals and exports cover retained detections, not a complete bank ledger. Duplicate protection is bounded and resets with sign-out, reinstall, or app-data deletion; it is not permanent or exactly once. Corruption or missing keys make capture fail closed. Native cleanup errors are reported; do not assume erasure succeeded if the device reports a failure.

## Signed access and offline limits

Authenticated `GET /v1/device/config` requires an entitled account. It signs the account ID, issue/expiry times, access end, config version, selected banks, and approved rules. It contains no provider secrets or merchant credentials.

The server signs the base64url payload segment with RSA-SHA256/PKCS#1 v1.5, using an RSA key of at least 2048 bits. Android verifies against the build's public key. This format is separate from telebirr RSA-PSS. The decoded payload is capped at 80,000 bytes.

The lease lasts at most **24 hours**, can be shorter, and never extends beyond trial/paid access. Android checks it before capture/playback. An elapsed-time anchor prevents moving the clock backward from extending a running lease. A changed boot counter invalidates the time anchor and requires a newly issued config. Older same-account configurations cannot replace newer ones.

The app refreshes on foreground entry and every five minutes while open. There is no independent background renewal worker. Users must open Gebi online **before the lease expires and after phone restart**. Expiry stops new processing; missed messages are not imported later.

Remote session revocation cannot immediately recall a cached offline lease. It takes effect on authenticated refresh or lease expiry, at most the remaining configured lease. Local sign-out clears it when native cleanup succeeds. These are not tamper-resistance guarantees for rooted/modified clients.

## Trial identity and deletion

The server example plan provides 5 trial days, then ETB 20 per calendar month. Trial time starts at first successful phone verification, using the server clock. Login, reinstall, deletion, and signup again for the same number do not reset it.

`trial_claims` retains an HMAC-SHA256 identity derived from the normalized phone plus original trial dates. Keep the independent `TRIAL_IDENTITY_SECRET` stable. The tombstone has no raw phone column, but it is pseudonymous data: an operator with the secret can recompute it for a known number.

Profile deletion removes personal account data, sessions, preferences, subscriptions, associated checkout rows, and phone-specific OTP records. The client also clears local capture. Trial tombstones and opaque billing replay hashes intentionally remain, without an automatic purge. Existing legacy webhook replay hashes also remain where applicable.

Deletion neither grants another trial nor preserves the deleted subscription record for later signup. Phone reassignment cannot be distinguished from a returning subscriber merely by the number. Privacy/deletion/support policies must explain these limits and retained identifiers. Telebirr/SMS-provider records, exports, and historical backups follow separate retention procedures; do not promise that every derivative byte is immediately erased.

## Subscription payment security

The server supplies and snapshots the price/currency in a unique checkout. The app cannot choose its amount. Renewals are manual; no automatic debit mandate exists.

The direct adapter signs telebirr merchant requests with RSA-PSS/SHA-256 and a 32-byte salt, as in the official C2B sample. Platform signatures are required on merchant responses and callbacks. Neither a callback nor a browser redirect activates access alone. The API queries the order and checks the exact merchant order, snapshotted amount, ETB currency, and successful status, plus merchant/app identifiers when included in the signed query response.

Only verified success grants a calendar month. A SQLite transaction and retained reference hash prevent duplicate/concurrent grants. Early payment preserves remaining trial/paid time: extension starts at the latest of server time, trial end, and paid-through time, clamping the day to the next month's length.

Missing configuration, provider failure, invalid signatures, or mismatched verification fail closed. Message-mode checkout also requires the entitlement signer and an enabled rule for a selected bank. The Play channel does not expose external checkout; Play billing is not implemented.

Protocol references: [telebirr signatures](https://developer.ethiotelecom.et/docs/MiniApp%20Integration%20with%20Supper%20APP/RequestSignatureProcess), [callbacks](https://developer.ethiotelecom.et/docs/H5%20C2B%20Web%20Payment%20Integration%20Quick%20Guide/Notify_Callback), and [official C2B sample](https://developer.ethiotelecom.et/developer_tools/static/download/C2B_WebCheckoutDemo.zip). See [RESEARCH_SAAS.md](RESEARCH_SAAS.md) for research and merchant acceptance requirements.

## Alerts, infrastructure, and verification limits

Readable source notifications are necessary. Hidden previews, unsupported formats, disabled notifications, missing permission, and OS restrictions can prevent detection. CBE/telebirr catalog names do not prove parsing is configured; example rules are empty.

Speech uses installed offline voices, a bounded queue, application quiet hours, and Android sound restrictions. Background startup depends on Android foreground-service conditions. A visible user-enabled overlay can provide one condition; otherwise the user may need to open/replay from a notification. A detection or started utterance does not prove someone heard it. See [Android foreground-service restrictions](https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start).

Production API requests require HTTPS through explicitly trusted proxies. Private keys/provider/operator credentials remain server-side. The public proxy blocks operator paths. Responses have no-store/security headers. Production security logs contain fixed names, status, and UTC time, not tokens or payloads.

SQLite is **not encrypted by the application**. Use encrypted volumes/backups, restricted access, and tested recovery. This is a single-instance service without built-in replication, a full operator audit system, or automatic billing reconciliation. See [OPERATIONS.md](OPERATIONS.md) for the diagnostics actually implemented.

Message mode disables bank-account routes, operator linking, and the old `/v1/webhooks/payment` route. Legacy tables, history/push helpers, and Expo outbox remain for compatibility; the current UI does not use them for detection. The older optional SMS receiver is not the default listener. Legacy provider-receipt and push-acceptance semantics must not be applied to local detections.

Automated HTTP/SQLite, signature, parser, and client-race tests exercise controlled fixtures. Mock provider responses, compile checks, and synthetic messages do not prove actual bank formats, SMS delivery, merchant acceptance, or handset reliability. Production requires configured providers and physical-device evidence.
