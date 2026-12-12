# Release acceptance for the notification SaaS

The current source implements name/phone verification, guided setup, selected-source Android notification capture, local history, a 15-day trial, and manual 20 ETB monthly renewal through direct telebirr. A source implementation is not a live-service or handset acceptance result. Keep exact tested commits, commands, workflow runs and remaining failures in [BUILD_STATUS.md](BUILD_STATUS.md); do not reuse evidence from an earlier bank-linking or SMS build as proof for the current module.

## 1. Provision the real service

Deploy `GEBI_SERVICE_MODE=messages` behind HTTPS with persistent SQLite storage, an explicit trusted proxy boundary and the production values in [INTEGRATION.md](INTEGRATION.md). Use independent OTP, operator and stable trial-identity secrets. Configure real support, privacy and terms links. Test backup and restore before collecting customer data. The development gateway on port 8081 is not a production deployment.

Provision and test the authorized SMS adapter. A new user must receive a real six-digit code. Confirm invalid, expired, repeated and excessive attempts fail; resend does not reset cumulative guessing limits. Confirm a successful verification followed by a network interruption does not require reusing the consumed code. No test OTP, bypass account or seeded receipt should be reachable in a distributed app.

Configure direct telebirr merchant access, merchant signing key, platform verification key, API/checkout environment and the approved public callback URL. Sandbox and production values must be intentionally selected. Verify the actual provisioned responses against [the implemented contract](../server/telebirr.cjs); a configured flag only means values exist. The two RSA uses must stay separate: **PKCS#1 v1.5 for Gebi entitlements; PSS for telebirr**.

## 2. Validate the message catalog before charging

The bundled catalog has **no enabled message templates**. Obtain authorized, redacted source examples for CBE and telebirr; verify their exact source package, sender/title, incoming wording, amount and reference. Add additional institutions through validated configuration. Document which message languages and notification formats were actually tested.

For each enabled source, test a genuine incoming credit and contrasting outgoing transfer, failed payment, reversal, OTP, promotional text, unrelated notification, altered sender and truncated/grouped notification. A broad phrase or an application label alone must not become payment proof. Confirm duplicate notifications do not duplicate history or speech, ambiguous templates are rejected, and the wrong selected bank is ignored. Keep authentic customer messages and account data out of Git and test fixtures.

Verify that no source can be advertised as ready just because it appears in the catalog. Paid checkout must stay unavailable without the entitlement signer and a configured selected source. Locally detected alerts must retain their detection label and never update subscription status.

## 3. Test subscription accounting and ownership

| Scenario | Required result |
| --- | --- |
| First verified signup | One 15-day trial, based on server time |
| Sign out/in, restart server, delete/recreate same phone | Original trial eligibility preserved |
| Successful authorized telebirr order | Exactly one paid calendar-month extension after authoritative verification |
| Early renewal | Remaining trial/paid time preserved |
| Month-end renewal | Calendar-month day clamped consistently, rather than a hidden fixed 30-day term |
| Duplicate callback, refresh or verification | No second entitlement extension |
| Bad signature, wrong order/currency/amount, pending/failed payment | No paid entitlement |
| Lost callback | Explicit authenticated order verification can reconcile a successful payment |
| Provider outage or interrupted checkout | Visible unresolved state; no fabricated success or new accidental order |
| Another user's checkout/session ID | Access denied |
| Account switch during an asynchronous response | Previous account's invoices, sessions and detections are not rendered |

The hosted C2B flow is manual renewal. Wording must not imply automatic monthly debits. Test real sandbox and approved production flows before enabling live collection; mock provider tests cannot establish merchant onboarding or network compatibility.

## 4. Install and test the actual Android build

Use a physical Android phone and the exact intended APK. The browser and Expo Go do not contain the custom capture service. Build with a reachable HTTPS API, `GEBI_ENABLE_NOTIFICATION_CAPTURE=1`, `GEBI_ENABLE_SMS=0`, and the matching public entitlement key. Confirm the private key is absent from all app assets.

Exercise the three independent grants: notification-listener access, Gebi notification posting, and optional display-over-other-apps permission. Test each grant and denial, returning from Android Settings without granting, later revocation, and a disabled notification channel. Overlay access must never be described as message-reading access. Confirm neither `READ_SMS` nor `RECEIVE_SMS` nor an accessibility-scraping service appears in the normal build.

Test detection and speech in foreground, background, with the screen locked, while another app plays audio, during calls, under battery saver, and with DND/silent settings. Test both floating alerts on and off. Where background playback cannot start, verify the tap-to-announce fallback and its notification permission. Observe what happens when the source bank/messaging app hides notification contents or groups messages. Record results by OS version and phone model; do not promise guaranteed delivery or audibility.

Install matching offline English, Amharic and Tigrinya voices where available. Have speakers of the languages assess the announcements and interface. A voice-test result from the foreground speech API alone does not establish offline/background native playback. Voice tests belong in Settings; missing voices must produce a useful state rather than a claimed success.

## 5. Validate leases, privacy and controls

The offline monitoring lease is at most 24 hours, capped by the trial or subscription expiry. There is no native background refresh. Confirm the app tells users to **open Gebi online at least daily and after restarting the phone**.

Test expiry while the app is closed, expiry during queued speech, reboot, backward wall-clock changes, and recovery after reopening online. Confirm unsigned, tampered, expired or wrong-key configurations cannot enable capture. Verify behavior after remote session revocation: API access must fail, while an existing offline lease cannot be recalled instantly and expires or is cleared at refresh.

Test Pause, voice off, amount privacy, quiet hours in Ethiopia time, bank-selection changes, clear history, sign-out and account deletion. Confirm stale network responses cannot restore older settings. Local history is limited to the most recent 500 detections and does not synchronize to the browser. Clear-history behavior preserves bounded duplicate hashes; sign-out clears local capture ownership. Test encrypted-store failure and account switching without exposing the preceding user's data.

Check phone and desktop layouts, scrolling sheets, large text, screen-reader labels, keyboard focus, contrast and touch targets. Exercise the tutorial, highlighted navigation, billing recovery, session list, support links and failure messages through the rendered application.

## 6. Build and publish deliberately

Run the project checks against the final source revision:

```bash
npm ci
npm test
npm audit --omit=dev --audit-level=moderate
npx expo install --check
npm run doctor
npm run build:web
npm run verify:release
```

Release verification is expected to fail while required production values are absent. Record its actual result. JavaScript export, native project generation, native compilation, APK installation and handset acceptance are separate evidence stages.

The [Android preview workflow](../.github/workflows/android-preview.yml) generates a standalone test APK with `com.gebi.app.preview`, an embedded JavaScript bundle and a public debug signing key. Its artifact is **Gebi-android-preview**. Use a successful run for the exact source commit; verify the checksum and inspect the packaged permission/service boundaries. This artifact is for device testing and is not a production signing identity.

The EAS `production` profile is a **directly distributed Android APK**. Configure controlled release signing, protected signing-key backups and an explicit versioned distribution/update process. A build does not publish the app or deploy its API. The current external telebirr subscription flow is not a completed Google Play billing implementation; a Play release needs an eligible billing approach and corresponding disclosures. [Google Play Payments policy](https://support.google.com/googleplay/android-developer/answer/9858738?hl=en).

An iOS/web export does not provide Android notification access, overlays or equivalent payment-message capture on iPhone. Do not market those platforms as having the Android monitoring capability. Review [the research findings](RESEARCH_SAAS.md), [security controls](SECURITY.md) and [operational guide](OPERATIONS.md) alongside recorded test evidence before enabling customer use.
