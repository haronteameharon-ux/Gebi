# Gebi SaaS integration

This guide describes `GEBI_SERVICE_MODE=messages`, the current Android notification service. The server manages identity, preferences, trial eligibility, subscription payments and signed device configuration. Android detects selected payment notifications locally. The bank-account linking and normalized bank-payment webhook endpoints return 404 in this mode. Direct telebirr integration collects **Gebi subscription fees**; it does not give Gebi access to customers' arbitrary bank transfers. See [server/index.cjs](../server/index.cjs) and [server/saas.cjs](../server/saas.cjs).

## 1. Development and deployment addresses

From the source branch, `npm ci` followed by `npm run dev` starts a browser gateway on 8081, Metro on 8082 and the API on 8083. The gateway forwards the web interface and API through one origin, including a private Codespaces forwarded URL. It overrides the development server's port, origin and message-service mode. No fake OTP or payment provider is installed. [Development implementation](../scripts/dev.cjs).

`npm run server` starts only the API and reads `server/.env`; its example default is `127.0.0.1:8787`. Native devices need a reachable API address. `localhost` on a phone refers to that phone, not the developer's computer. The development gateway is not the production TLS/reverse-proxy deployment.

Use a public HTTPS API for released apps. A production web export needs an explicit HTTPS `EXPO_PUBLIC_API_URL`; the `same-origin` value is implemented for the development gateway only. Configure `WEB_ORIGIN` to the exact HTTPS browser origin, without a path, when using a separate web deployment. The production API accepts forwarded HTTPS/client identity only from the explicit `TRUSTED_PROXY_IPS` allowlist. [Client transport](../src/api.js), [server transport validation](../server/security.cjs).

## 2. Configuration

Copy the examples only when creating a new local configuration; do not overwrite existing credentials. Keep secret files outside the checkout or in a deployment secret store. Do not put private keys, OTP credentials, bearer tokens or real financial messages in Git or `EXPO_PUBLIC_*` variables.

### Service and authentication

| Setting | Purpose |
| --- | --- |
| `NODE_ENV=production` | Enables HTTPS, persistence and required-secret checks |
| `GEBI_SERVICE_MODE=messages` | Activates the notification SaaS boundary |
| `DB_PATH` | Durable SQLite file; use one API instance per database |
| `PUBLIC_API_ORIGIN` | Exact public HTTPS API origin |
| `HOST`, `PORT` | Private application bind address behind the approved proxy |
| `TRUSTED_PROXY_IPS` | Comma-separated explicit proxy addresses |
| `WEB_ORIGIN` | Exact permitted browser origin, when applicable |
| `GEBI_SERVICE_CONFIG_FILE` | Operator-controlled JSON catalog, plan, support links and vetted rules; required in production |
| `GEBI_DISTRIBUTION_CHANNEL=direct` | Direct APK subscription distribution; `play` disables this external checkout |
| `OTP_PROVIDER_URL`, `OTP_PROVIDER_TOKEN` | Real HTTPS SMS adapter and its bearer credential |
| `OTP_SECRET` | Independent random secret, at least 32 characters, used to protect OTPs |
| `OPERATOR_TOKEN` | Separate random management credential, at least 32 characters |
| `TRIAL_IDENTITY_SECRET` | Separate stable random secret, at least 32 characters, for trial-eligibility hashes |
| `GEBI_ENTITLEMENT_PRIVATE_KEY_FILE` | Server-only RSA entitlement signing private key, at least 2048 bits |

Inline `GEBI_ENTITLEMENT_PRIVATE_KEY` is also supported, with escaped newlines. Prefer a provisioned file/secret mount. Preserve `TRIAL_IDENTITY_SECRET` across upgrades and restoration; replacing it without migrating claims can incorrectly restore trial eligibility. Legacy `PAYMENT_WEBHOOK_SECRET` and `EXPO_ACCESS_TOKEN` are not prerequisites for notification capture in message mode. [Environment example](../server/.env.example), [startup validation](../server/security.cjs).

### Android/public build

| Setting | Purpose |
| --- | --- |
| `EXPO_PUBLIC_API_URL` | Reachable HTTPS API address for a release |
| `GEBI_ENABLE_NOTIFICATION_CAPTURE=1` | Include the native notification module |
| `GEBI_ENABLE_SMS=0` | Keep the separate experimental SMS receiver out of the build |
| `GEBI_ENTITLEMENT_PUBLIC_KEY` | Matching RSA **public** key, PEM or base64-encoded PEM |
| `GEBI_ENTITLEMENT_PUBLIC_KEY_FILE` | Alternative build-time path to that public PEM |
| `GEBI_DISTRIBUTION_CHANNEL=direct` | Match the release's intended subscription distribution |

The plugin embeds a normalized SPKI public PEM as `gebi-entitlement-public.pem`. It rejects private keys and RSA keys shorter than 2048 bits. The app must be rebuilt when its pinned verification key changes. Expo/EAS project credentials are needed when using those build services; cloud push credentials are separate from local notification capture. [Android plugin](../plugins/withGebiNotifications.js), [app configuration](../app.config.js).

### Direct telebirr merchant values

| Setting | Purpose |
| --- | --- |
| `TELEBIRR_API_BASE_URL` | Merchant environment API base |
| `TELEBIRR_CHECKOUT_BASE_URL` | Provisioned hosted-checkout address |
| `TELEBIRR_FABRIC_APP_ID` | Fabric application ID sent as `X-APP-Key` |
| `TELEBIRR_APP_SECRET` | Fabric token secret |
| `TELEBIRR_APP_ID` | Payment merchant application ID |
| `TELEBIRR_MERCHANT_CODE` | Provisioned merchant code |
| `TELEBIRR_MERCHANT_PRIVATE_KEY_FILE` | Merchant signing private PEM |
| `TELEBIRR_PLATFORM_PUBLIC_KEY_FILE` | Ethio telecom platform verification public PEM |
| `TELEBIRR_NOTIFY_URL` | Exact public HTTPS callback URL ending `/v1/webhooks/billing`, configured/allowlisted by telebirr |

Inline `TELEBIRR_MERCHANT_PRIVATE_KEY` and `TELEBIRR_PLATFORM_PUBLIC_KEY` are supported alternatives. Obtain the credentials and provider key through merchant onboarding. Never reuse public demo credentials or treat a merchant's own public key as the platform verification key. [Client implementation](../server/telebirr.cjs).

Verified API bases are `https://developerportal.ethiotelebirr.et:38443/apiaccess/payment/gateway` for sandbox and `https://superapp.ethiomobilemoney.et:38443/apiaccess/payment/gateway` for production. The official C2B sample uses sandbox checkout `https://developerportal.ethiotelebirr.et:38443/payment/web/paygate`. Obtain the production checkout address from the assigned merchant integration; this repository does not guess it. [Official token guide](https://developer.ethiotelecom.et/docs/MiniApp%20Integration%20with%20Supper%20APP/ApplyFabricToken), [official sample downloads](https://developer.ethiotelecom.et/user/product).

## 3. Name and phone verification

`POST /v1/auth/start` accepts `{name, phone}`. Names are 1–60 characters for signup; Ethiopian mobile numbers are normalized to `+251…`. The server generates a cryptographically random six-digit code, protects it with an HMAC, and calls the configured adapter:

```json
{"phone":"<normalized phone>","code":"<generated six digits>","expiresInSeconds":300}
```

The adapter receives `Authorization: Bearer <OTP_PROVIDER_TOKEN>`. This is **Gebi's adapter contract**, not an invented Ethiopian SMS-provider API. Implement the adapter against the chosen provider's actual authorized interface and return success only after that provider accepts delivery. Failure removes the challenge and does not report a code as sent.

Codes expire after five minutes and are single-use. The service enforces five guesses per challenge, cumulative phone failure limits across resends, a one-minute resend interval, per-phone request limits and IP throttling. Six digits follow the current minimum in [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html). There is no constant test code in application runtime.

Successful verification returns a session token, profile, settings, subscription and onboarding/bank preferences. Native tokens use SecureStore; browser tokens remain in memory and disappear on reload. Message-service defaults are 30 days idle and 90 days absolute; legacy limits remain seven and thirty days. Existing session expiry timestamps are preserved. [Authentication implementation](../server/index.cjs), [client storage](../src/api.js).

## 4. Customer API

Authenticated routes use `Authorization: Bearer <session token>`. Public configuration and sign-in routes are exceptions. The billing callback authenticates the provider signature separately.

| Method and route | Contract |
| --- | --- |
| `GET /v1/app-config` | Plan, bank availability, support links, OTP/billing/detection configuration state |
| `POST /v1/auth/start` | `{name,phone}` → `{challenge,expiresIn}` |
| `POST /v1/auth/verify` | `{challenge,code,deviceLabel?}` → session and initial account snapshot |
| `GET /v1/me` | Profile, settings, subscription and selected-bank/onboarding state |
| `PATCH /v1/me` | `{name}` |
| `DELETE /v1/me` | Delete personal service records and sessions; retain protected eligibility/replay records |
| `POST /v1/auth/logout` | Revoke current session |
| `GET /v1/sessions` | `{sessions:[…]}` with public IDs, labels, times and `current` flag |
| `DELETE /v1/sessions/:id` | Revoke a session owned by this user |
| `PATCH /v1/preferences` | `{selectedBankIds?,onboardingCompleted?}` |
| `PATCH /v1/settings` | Validated voice, language, amount-privacy, quiet-hour, enabled and overlay preferences |
| `GET /v1/subscription` | Server time, trial/paid dates, access allowance, current plan and manual renewal mode |
| `GET /v1/device/config` | Server-signed entitlement and selected message rules; rejects expired access |
| `POST /v1/billing/checkout` | Creates/reuses the user's pending subscription order; no client-supplied price |
| `POST /v1/billing/verify` | `{id}` → owned checkout status and refreshed entitlement after provider verification |
| `GET /v1/billing/history` | **`{checkouts:[…]}`**, newest first, at most 100 |
| `POST /v1/webhooks/billing` | Signed direct telebirr notification, followed by authoritative order query |

`/health` is liveness, and configuration flags indicate provisioned values rather than proof of delivery. Operational readiness and proxy/private-management setup are described in [OPERATIONS.md](OPERATIONS.md). Local detected-payment history is not a server `/v1/transactions` feed; the current SaaS UI obtains it from the Android module. [Route implementation](../server/index.cjs), [client service hook](../src/ui/useSaasService.js).

## 5. Bank catalog and message templates

Copy [service-config.example.json](../server/service-config.example.json) to a controlled configuration file. It supplies the 5-day trial, `amountMinor: 2000` (20 ETB), monthly interval, CBE/telebirr catalog, support-link fields and a 24-hour offline lease. **`rules: []` is deliberate.** There is no production sender/template catalog in the repository. Configuration is loaded at server startup; restart the API after a validated change and let devices fetch the new signed version.

A rule defines `id`, `bankId`, `enabled`, `currency: ETB`, `packageNames`, `senderNames`, `creditTemplate`, and optional `caseSensitive`. The server adds the catalog's `bankName`. A template is literal text containing exactly one `{amount}`, exactly one `{reference}`, and at most six bounded `{text}` slots. Adjacent/ambiguous slots and executable regular expressions are rejected. Current validation requires literal English incoming-credit wording and `ETB` or `birr`; non-English message grammars need explicit parser changes and fixtures. Interface/voice language choices do not establish support for every SMS language. [Server rule validation](../server/saas.cjs), [native parser](../native/android/GebiNotificationRules.kt).

Collect authorized **redacted** examples of incoming credit, outgoing transfer, failure, reversal, OTP and promotional notifications. Preserve punctuation and notification structure while removing real names, balances, account/phone numbers and references. Independently verify the actual sender/title and source package. Test these examples privately before enabling a rule; do not commit authentic customer messages.

The official application packages are CBE `com.combanketh.mobilebanking` and telebirr `cn.tydic.ethiopay`; telebirr's FAQ identifies transaction SMS sender `127`. These facts do not specify every notification title/body. SMS displayed by a messaging application needs that application's exact package plus the bank's extracted sender; the messaging application's package alone is insufficient. [CBE listing](https://play.google.com/store/apps/details?id=com.combanketh.mobilebanking), [telebirr listing](https://play.google.com/store/apps/details?id=cn.tydic.ethiopay), [telebirr FAQ](https://www.ethiotelecom.et/telebirr-new/).

Android requires an exact source match and a complete template match. Unmatched/ambiguous messages are ignored. OTPs and negative transaction wording in wildcard fields are rejected. Local detections remain unverified; a matching notification cannot activate a subscription.

## 6. Device entitlements, permissions and offline operation

| Cryptographic use | Algorithm / key boundary |
| --- | --- |
| Gebi device entitlement | RSA-SHA256 **PKCS#1 v1.5**; Gebi private key on server, matching public key bundled in Android |
| Direct telebirr requests/responses | RSA-PSS SHA-256, MGF1 and 32-byte salt; merchant private key and provider public key remain on server |

These are separate protocols and keys. The device token is `base64url(JSON payload).base64url(signature)`, with the signature over the ASCII payload segment. It is not a three-part JWT. Payload fields include owner, issue/expiry/access times, configuration version, selected banks and rules. Android validates the signature, ownership, grammar and time bounds before use. [Entitlement generation](../server/saas.cjs), [native verification](../native/android/GebiNotificationRules.kt).

Users separately grant notification-listener access, Gebi's own notification-posting permission, and optional overlay access. Overlay permission only allows the floating card. No accessibility scraping or historical SMS inbox reading is used by this release. Denial/revocation must be reflected in readiness. [Android registration](../plugins/withGebiNotifications.js), [permission bridge](../src/messageCapture.js).

The lease lasts **at most 24 hours**, capped by the trial/paid expiry. The open foreground app refreshes periodically and on return. There is **no native background renewal**: users must reopen Gebi online at least daily and after a phone restart. A reboot invalidates the cached lease; wall-clock rollback must not extend it. Remote revocation invalidates API access, but an already issued offline lease can remain usable until refresh/expiry. [Refresh hook](../src/ui/useSaasService.js), [native clock/lease checks](../native/android/GebiNotificationRules.kt).

Android stores up to 500 recent detections and 10,000 hashed duplicate references in an authenticated encrypted local record. History totals/export cover retained detections, not a bank ledger. Clearing history preserves duplicate hashes; sign-out/account changes clear local ownership and captured records. Raw notification bodies and bank credentials are not sent to the SaaS. [Local store](../native/android/GebiNotificationStore.kt).

## 7. Trial and subscription collection

The server starts the trial at first successful signup and retains a keyed phone-eligibility claim after account deletion. Repeat registration does not reset the original trial. Verified payment adds one UTC calendar month, clamping the day at month-end; early renewal starts after the latest of current time, remaining trial and existing paid expiry. There is no automatic debit. [Subscription ledger](../server/saas.cjs).

The server obtains a telebirr token, signs `payment.preorder`, and creates a hosted checkout from the returned `prepay_id`. The fee comes from the immutable checkout snapshot. A signed callback or explicit user verification triggers `payment.queryorder`; signature, order, status, ETB currency and exact amount must match before an atomic, idempotent entitlement update. Browser navigation and bank-message detections are never settlement proof. Incomplete merchant credentials, absent entitlement signing or no configured selected rule block paid checkout. [Direct integration](../server/telebirr.cjs), [official protocol research](RESEARCH_SAAS.md).

Use a directly distributed APK for this integration. Google Play's digital subscription rules need a separate supported billing design; setting the server channel to `play` disables direct checkout and does not implement Play Billing. [Google Play Payments policy](https://support.google.com/googleplay/android-developer/answer/9858738?hl=en).

Run the live-provider and physical-device acceptance in [RELEASE.md](RELEASE.md) before customer use. Mock tests and configuration checks do not prove merchant approval, SMS delivery or audible Android playback.


## Android announcement acceptance (payment-announcement fix)
- Use the installed native APK, not the browser or Expo Go. Sign in through a provisioned HTTPS API and select a bank with reviewed rules. A real SMS adapter and the matching entitlement public/private key pair are required; never commit secrets.
- Android 30+ structured messaging notifications are matched using the newest current message sender and text. Historic messages, attachments, missing sender and stale timestamps are ignored. Older devices use the standard notification title and text. Exact signed source and template validation and duplicate-reference suppression remain mandatory.
- In Settings, enable voice, grant notification access and Gebi alerts, choose an installed offline voice, and check media volume and Do Not Disturb. Enable the optional floating alert for better background playback on recent Android versions. The app does not override silent mode or system restrictions.
- Receive an authorized small real incoming payment on the phone. Confirm one detected record, the correct amount and bank, and audible speech. Repeat with Gebi foregrounded, backgrounded, screen locked and with multiple distinct incoming transactions. Confirm duplicate notifications are not re-announced and outgoing transfers, OTPs, reversals, and promotions are ignored. If Android denies automatic playback, tap **Read aloud** on the private Gebi notification. Confirm the fallback speaks only a still-authorized stored detection.
- The above are physical-device acceptance checks; successful compilation is not evidence that a real transfer has been recognized or announced. Do not call a debug-signed preview a production release.
