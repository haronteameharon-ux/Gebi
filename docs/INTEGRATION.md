# Integration contract

## Configuration and trust

Use the locked dependency set with Node.js 22.13+. Server secrets belong in a deployment secret manager or ignored `server/.env`; public app values belong in `.env`. Real client builds require an HTTPS API address. Web CORS allows only the exact configured `WEB_ORIGIN`. Local development can bind to a protected interface with `HOST`; do not expose development services publicly.

Production startup requires a durable `DB_PATH`, exact HTTPS `PUBLIC_API_ORIGIN`, explicit `TRUSTED_PROXY_IPS`, an authorized HTTPS OTP adapter/token, Expo access token, and three distinct secrets of at least 32 characters (`OTP_SECRET`, `PAYMENT_WEBHOOK_SECRET`, `OPERATOR_TOKEN`). API requests must arrive over TLS or through the exact trusted proxy forwarding HTTPS. Untrusted forwarded headers cannot establish trust. The unauthenticated `/health` route is a liveness/configuration check; it does not validate bank connectivity.

## Phone verification

The server calls your authorized adapter at `OTP_PROVIDER_URL` with bearer `OTP_PROVIDER_TOKEN` and JSON `{phone,code,expiresInSeconds:300}`. This is Gebi's adapter contract, not a fabricated Ethiopian SMS-provider protocol. Return success only after the provider accepts the SMS. Codes expire in five minutes, permit five guesses, and can be used once. One-minute resend spacing, five requests per phone per rolling hour, and IP request/verification limits are persisted in SQLite.

Gebi phone verification is separate from bank authorization. Never request a bank OTP, PIN, or password. SMS login alone does not independently prove bank-account ownership.

## API routes

All `/v1` user routes require `Authorization: Bearer <session token>` except the two sign-in routes and separately authenticated webhook/operator endpoints.

| Method and route | Input / result |
| --- | --- |
| `POST /v1/auth/start` | `{phone}` → challenge ID and expiry |
| `POST /v1/auth/verify` | `{challenge,code}` → session token, profile, settings |
| `GET /v1/me` | Profile, preferences, masked accounts, up to 500 recent payments, `eventCursor`, `historyLimited`, and service state |
| `PATCH /v1/me` | `{name}` |
| `DELETE /v1/me` | Deletes profile, accounts, payment records, sessions, push work/registrations, and phone OTP records; retains opaque replay hashes as described below |
| `POST /v1/auth/logout` | Revokes the current session and its push registrations/work |
| `GET /v1/sessions` | Current account's nonexpired sessions, public IDs, labels, timestamps, and current-session flag; no bearer tokens |
| `DELETE /v1/sessions/:id` | Revokes a session owned by the authenticated account |
| `POST /v1/accounts`, `PATCH /v1/accounts/:id` | `{bank,nickname,last4}`; changing institution or suffix clears any prior live link |
| `DELETE /v1/accounts/:id` | Removes a saved account and associated payment rows |
| `PATCH /v1/settings` | Validated preference fields; supported time zone is `Africa/Addis_Ababa` |
| `GET /v1/events?after=0&limit=100` | Ordered payment deltas, `nextCursor`, `hasMore` |
| `GET /v1/transactions` | Paged filtered history plus full-result totals and daily totals |
| `POST /v1/push` | `{pushToken}`; associates the current device registration with its current session |
| `DELETE /v1/push` | Removes this session's registrations and pending/recorded push work |
| `GET /v1/health` | Authenticated service/readiness and notification-summary state |

Native tokens/cursors use device-only SecureStore. Web tokens remain in memory. Session defaults are seven days idle and thirty days absolute, with server-validated configuration bounds. Revocation invalidates both API access and future notification work for that session. A notification already handed to an external provider cannot reliably be withdrawn.

Institution IDs are `cbe`, `telebirr`, `awash`, `boa`, `dashen`, `mpesa`, and `coop`. These are supported display/validation identifiers, not claims that each institution is connected.

### Recovery and history

Event cursors represent server insertion order for one account, independent of the original payment timestamp. A delayed event is therefore recoverable even if its `at` timestamp is earlier than payments already seen. The app takes its first snapshot silently, then drains events after its stored cursor on reconnect. A cursor ahead of restored server history returns 409 so the client can resynchronize from a fresh snapshot.

History parameters: `period=today|week|month`, optional `bank=<id>`, `q=<reference or institution search>`, `limit=1..500`, and `before=<nextCursor>`. Week means the latest seven calendar days bounded by midnight in Africa/Addis_Ababa; month means the current Gregorian month in that time zone. Results include `transactions`, `nextCursor`, `hasMore`, `summary:{amountMinor,count}`, `dailyTotals`, and `timeZone`. Aggregates cover the entire filter result, regardless of page size. The rolling in-memory 500-payment list is not the accounting total.

## Authorized account linking

After provider authorization, consent, and independent ownership verification, a trusted server adapter can map a Gebi account UUID to an opaque recipient key through `POST /v1/operator/link-account`, JSON `{accountId,recipientKey}`, bearer `OPERATOR_TOKEN`. Last-four digits are not ownership evidence. Keep this route behind a separate private authenticated TLS management path. The supplied public Caddy proxy blocks it.

No institution-specific ownership/OAuth protocol has been obtained or invented. A production integration needs its own verified linking workflow, consent/audit records, and recipient lifecycle handling.

## Payment verification adapter

This endpoint is a **normalized trusted-adapter contract**, not a direct CBE, telebirr, or Chapa webhook implementation. Each authorized adapter must validate the original provider signature, call that provider's authoritative verification API where required, confirm settlement, currency, exact amount, and intended recipient, then submit:

```json
{"bank":"cbe","recipientKey":"cbe:opaque-recipient","reference":"PROVIDER-12345","amountMinor":1000,"currency":"ETB","status":"settled","direction":"credit","at":"2026-11-28T10:00:00Z"}
```

POST `/v1/webhooks/payment` with `x-gebi-timestamp` (Unix seconds) and `x-gebi-signature` (hex HMAC-SHA256 over `timestamp + '.' + exact raw JSON body`, keyed by `PAYMENT_WEBHOOK_SECRET`). The timestamp must be within five minutes of server time. Never sign a client assertion before provider verification.

Only linked recipients, settled credits, ETB, and positive safe integer minor units are accepted. Duplicate institution+recipient+reference events return success without creating another payment. Conflicting amounts/payloads or receipt ownership reject. Payment insertion and notification enqueue are atomic.

Replay protection survives account/profile deletion and relinking. The `webhook_receipts` table retains opaque event/payload hashes and a timestamp, without raw user, account, recipient, reference, or amount columns. Explain this retention in the deployed privacy policy. Provider-level corrections, reversals, disputes, and reconciliation are not implemented as an institution-specific protocol in this version; complete them with the authorized provider before treating this as the operational record.

[Chapa webhooks](https://developer.chapa.co/integrations/webhooks) cover payments that Chapa handles. [telebirr merchant callbacks](https://developer.ethiotelecom.et/docs/H5%20C2B%20Web%20Payment%20Integration%20Quick%20Guide/Notify_Callback) concern authorized merchant payment flows. Neither establishes access to arbitrary personal CBE/telebirr transfers. Bank/provider secrets stay on the server.

## Push delivery

Configure an Expo project, FCM/APNs credentials, enhanced push security, and the server's `EXPO_ACCESS_TOKEN`. Android also requires `GEBI_GOOGLE_SERVICES_FILE` pointing to its Firebase client `google-services.json`; this configures `android.googleServicesFile` during prebuild. The production EAS gate checks that the file targets `com.gebi.app` and rejects a service-account private key. FCM V1 server credentials belong in Expo's credential service, never in that bundled client file. A preview using `com.gebi.app.preview` needs a separate matching Firebase client entry if configured for push. Follow [Expo's FCM credential instructions](https://docs.expo.dev/push-notifications/fcm-credentials/). Devices register tokens only after permission is granted. Token changes update the current session registration. Sign-out, session revocation, registration removal, and invalid-token responses remove corresponding future delivery work.

The SQLite outbox batches requests, retries temporary network/429/5xx failures with bounded backoff, stores Expo ticket IDs, checks receipts after fifteen minutes, and expires missing receipt checks by the provider retention window. States are `queued`, `submitted`, `provider_accepted`, or `failed`. The authenticated service summary shows pending/failed counts and last provider acceptance time. Terminal outbox records are pruned after thirty days.

`provider_accepted` does not assert phone delivery or audible playback. The push data contains an event identifier as a refresh hint. The app obtains receipt facts from its authenticated API. Notification amounts are hidden by default. Android uses separate `payments` and `payments-silent` channels so quiet-hour notifications do not rely on changing an existing channel's immutable sound configuration.

## Optional Android SMS

`GEBI_ENABLE_SMS=0` is the normal build setting. Opt-in builds can add `RECEIVE_SMS` only; historical inbox access (`READ_SMS`) remains blocked. `native/android/bank-rules.json` is intentionally empty.

Do not guess sender names or patterns. With consent and authorization, obtain genuine credit/debit/OTP/reversal examples, independently verify sender identifiers, and create strict full-message patterns with named `amount`, `reference`, and `last4` groups. Require an exact institution/account match. Messages without a reliable account identifier cannot be automatically attributed by this receiver. Rules require explicit enablement and device/policy validation.

SMS detections remain unverified. The receiver does not persist raw message bodies or OTPs. Native storage/queue details and actual build evidence are recorded in [Build status](BUILD_STATUS.md); optional SMS is not approved for a production release. iPhone and browser cannot use this Android receiver.

## Speech and time zone

The client selects an installed voice matching `en-US`, `am-ET`, or `ti-ET`, with same-language fallback only. Missing voices produce feedback. Speech is serialized, bounded, cancelable, and deduplicated by scoped references; manual replay is available. Speech completion is not a financial verification signal. App termination, queue pressure, permission changes, DND/silent mode, and OS background restrictions affect whether an amount is heard.

The first snapshot is silent; subsequent delta recovery can announce new events while the app can execute. On iPhone, background/terminated notifications are OS-controlled and do not guarantee a dynamically spoken amount. Android SMS background speech is also best effort and requires device validation. Consistent quiet hours and calendar totals use **Africa/Addis_Ababa**, independent of the phone's current time zone.

See [Security decisions and sources](SECURITY.md), [Deployment](../deploy/README.md), and [Release validation](RELEASE.md).
