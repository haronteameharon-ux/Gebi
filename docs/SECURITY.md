# Security and reliability decisions

Reviewed against the primary sources below on **28 November 2026**. These are implemented safeguards and explicit operating boundaries, not a security certification.

## Controls in this version

| Area | Implemented behavior | Remaining operating requirement |
| --- | --- | --- |
| Phone sign-in | HMAC-protected OTPs, five-minute expiry, five guesses, single use, resend limits, persistent phone/IP throttles | Authorized SMS adapter, delivery monitoring, and abuse response; SMS OTP is not phishing-resistant MFA |
| Sessions | High-entropy opaque bearer tokens; only hashes stored server-side; idle/absolute expiry; account-scoped session list/revocation | Protect devices and server secrets; review high-risk recovery/provisioning workflows |
| Device storage | Native session/cursor data uses device-only SecureStore; completed speech references are scoped per user | Test backup, reinstall, lock/unlock, and key invalidation on real devices |
| API transport | Production rejects insecure API requests, validates exact trusted proxy IPs, ignores untrusted forwarded headers, sends no-store/security headers | Terminate TLS at a controlled edge; protect its private network |
| Access control | Server-side user ownership for accounts, history, settings, sessions, and push registrations | Independently verify recipient ownership before privileged bank linking |
| Incoming events | Exact-body HMAC and freshness check; settled ETB credits only; integer minor units; atomic persistent duplicate/conflict protection | Verify each provider's original signature and verification API before normalization; reconcile reversals/disputes |
| Notification reliability | Payment and notification work commit together; bounded retries/backoff; ticket/receipt polling; invalid-token cleanup; expiring session ownership | Provision Expo/FCM/APNs credentials; alert on failures and backlog; measure actual device receipt |
| Notification privacy | Amount hiding by default; separate audible and silent Android channels; Ethiopia-time quiet hours | Device users can override channel settings; already submitted notifications cannot be recalled reliably |
| Recovery | Durable per-user event sequence, secure cursor, paged catch-up, complete server history aggregates | Preserve database/backups and test restore; on-device speech is not exactly-once delivery |
| Release configuration | Sample mode off; blank provider keys; production gate rejects unsafe public configuration; secrets/databases/signing files ignored | Configure production secrets, signing, provider authorization, backups, and acceptance tests |

The optional Android SMS implementation must stay disabled until its native build, exact message patterns, consent, and distribution permission have been validated. It never upgrades an SMS detection to a verified provider receipt. General account access or a sender name is insufficient evidence of a genuine payment.

## Delivery semantics

An accepted payment is durable in SQLite before the server replies. Notification work moves through `queued`, `submitted`, `provider_accepted`, or `failed`. The worker waits before checking Expo receipts, retries temporary failures, and removes registrations reported as invalid. Terminal notification records are pruned after 30 days.

`provider_accepted` means Expo reported acceptance by APNs/FCM. It does **not** mean the phone displayed the notification, that speech played, or that the user heard it. Failed or ambiguous network requests can cause duplicated OS notifications. The app fetches authoritative events and deduplicates speech references, but process termination or OS suspension can interrupt playback. Users can inspect receipts and replay an announcement.

A full on-device speech queue applies backpressure to delta consumption: the client keeps the fetched receipts visible, stops its cursor before the blocked event, and retries that announcement on the next refresh. Process termination can still interrupt already accepted speech, so this is not an audible-delivery guarantee.

The first signed-in snapshot is history and is silent. A stored cursor lets later connection recovery fetch subsequently received events, including delayed provider events whose payment timestamp is older. History totals are calculated over all matching rows, not just the latest 500 loaded into memory.

## Data and management boundaries

The app never needs bank PINs, passwords, or bank OTPs. It stores masked account suffixes; live recipient identifiers are server-side. Provider secrets, webhook secrets, and operator credentials remain server-side. Logging avoids OTPs, bearer tokens, raw provider responses, and raw bank SMS bodies.

Deleting an account/profile removes its corresponding application data and notification registrations. Opaque replay-protection hashes remain to prevent a previously signed event from becoming a new payment after deletion/relinking. They contain no raw user, account, recipient, reference, or amount columns. This retention must be explained in the deployment's privacy policy; do not promise that every derivative byte is erased.

SQLite files use restrictive permissions, but the database is **not encrypted by this application**. Use encrypted volumes and backups, restricted operator access, and a tested restore procedure. The included public proxy denies `/v1/operator/*`; authorized account provisioning needs a separate private TLS management path. The single-instance SQLite service is not a replicated, multi-region payments platform.

## Sources and applied decisions

The dependency review found the minimatch glob-pattern amplification advisory in Expo's fingerprint build dependency. A narrowly scoped npm override pins that dependency to **11.0.7**, which includes the maintainer's fixes. The project fingerprint operation still succeeds, Expo Doctor passes, and `npm audit --omit=dev` reports no known advisories in this lockfile on the verification date. This is a point-in-time advisory check, not proof that every dependency is defect-free. Review the override when Expo updates its fingerprint dependency.

- [minimatch advisory](https://github.com/advisories/GHSA-g3hv-75wg-m249) and [maintainer 11.0.7 release](https://github.com/isaacs/minimatch/releases/tag/v11.0.7) — patched the transitive build dependency and verified its project fingerprint behavior.
- [Expo: sending push notifications](https://docs.expo.dev/push-notifications/sending-notifications/) — exponential retry for transient errors, tickets versus receipts, invalid-token handling, delayed receipt checks, and no device-delivery guarantee.
- [Expo: notifications API](https://docs.expo.dev/versions/latest/sdk/notifications/) — permissions, Android channels, token events, and notification response handling.
- [Apple: background updates](https://developer.apple.com/documentation/usernotifications/pushing-background-updates-to-your-app) — background execution is controlled and can be throttled by the operating system.
- [Android: background service restrictions](https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start) — background execution constraints; an SMS receiver is not an unconditional speech service.
- [Android: Keystore](https://developer.android.com/privacy-and-security/keystore) — non-exportable key material for device-side cryptographic operations; hardware protection depends on the device.
- [OWASP: REST security](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html) — HTTPS, access control, input validation, management-endpoint isolation, and safe responses.
- [OWASP: session management](https://cheatsheetseries.owasp.org/cheatsheets/Session_Management_Cheat_Sheet.html) — strong session identifiers, lifecycle limits, and secure transport.
- [OWASP: multifactor authentication](https://cheatsheetseries.owasp.org/cheatsheets/Multifactor_Authentication_Cheat_Sheet.html) — short-lived/single-use OTPs and strict guessing limits; SMS limitations.
- [Chapa: webhooks](https://developer.chapa.co/integrations/webhooks) and [telebirr: payment callbacks](https://developer.ethiotelecom.et/docs/H5%20C2B%20Web%20Payment%20Integration%20Quick%20Guide/Notify_Callback) — provider-specific signatures, authorization, and settlement validation. These merchant flows do not establish access to arbitrary personal bank transfers.
