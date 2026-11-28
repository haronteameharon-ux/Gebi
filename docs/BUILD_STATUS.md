# Gebi build status

Verification date: **28 November 2026**.

## Observed checks

| Check | Result |
| --- | --- |
| Automated domain, real HTTP/SQLite API, security/reliability, mobile-adapter, release, and UI-service tests | **83 passed; 0 failed**, including the final session-race, midnight, notification-configuration, and speech-backpressure regressions |
| Dependency advisory check | `npm audit --omit=dev` reports **0 known vulnerabilities** in the current lockfile |
| Expo compatibility/configuration | **20 of 20 Expo Doctor checks passed** |
| Expo project fingerprint after scoped dependency patch | Generated successfully |
| Web, Android, and iOS JavaScript exports | All compiled successfully; native platforms produced Hermes bundles |
| Server/config/plugin JavaScript syntax | Passed |
| Git diff, workflow/deployment YAML, embedded Android verification scripts | Passed |
| Default Android native prebuild | Generated successfully in an isolated checkout with SMS disabled |
| SMS-enabled native prebuild | Generated separately; encrypted-store source, receiver, asset rules, and package registration checked; compilation remains a separate check |
| Normal service startup in browser | Setup-required state, no sample accounts/payments, no demo entry when API is blank |
| Service setup languages | English, Amharic, and Tigrinya switching verified |
| Earlier explicit UI test mode | Positive amount/history/receipt, bank/date filters, account add/edit/remove, voice-unavailable feedback, and quiet-hour validation checked |
| Sheet layout | Long forms scroll to Save/Close within their bounded sheet |

The real HTTP/SQLite tests cover authentication, cross-user isolation, strict data validation, signatures, idempotency, deletion/relink replay resistance, 625-event pagination, delayed provider timestamps, full-result totals beyond 500 rows, database restart, persistent throttling, proxy trust, TLS/startup gates, session expiry/revocation, outbox retries/receipts, and token cleanup.

Tests use synthetic inputs and local/mock provider adapters. They do not send real OTPs/push notifications, connect actual bank accounts, or process money. UI-service/mobile tests exercise the actual modules with React/native/provider adapters replaced; they do not prove device rendering, audibility, hardware key security, or OS background behavior.

Browser checks used a **1363 × 936 desktop viewport**. Real handset layout/accessibility remains device validation. Source targets Expo 58.1.0, React 19.3.0, and React Native 0.88.1. A successful native JavaScript export or prebuild is distinct from compiling/installing a signed application.

## Native build pipeline

The GitHub Actions Android preview workflow verifies an embedded bundle, APK signature, separate preview app identity, and absence of SMS permissions before uploading a test APK. A subsequent step compiles the optional SMS native integration without distributing that variant. Record the actual workflow result and artifact link after the run; configuration alone is not evidence that a binary exists.

The preview uses the public Android debug signing key. No production signing or iPhone signing has occurred in this workspace. No APK or IPA is claimed until an actual corresponding build succeeds.

## Remaining acceptance

- Real OTP delivery and operational abuse/delivery monitoring through the authorized adapter.
- Institution authorization, ownership linking, settlement verification, corrections/reversals, and reconciliation.
- Physical Android/iPhone installation, speech, push, permissions, token rotation, background/locked/silent-mode behavior, and interrupted/overflowing speech recovery.
- Installed Amharic/Tigrinya voices and native-speaker review.
- Optional SMS authentic-pattern tests, native device behavior, Keystore lifecycle, consent, and store approval; default distribution remains disabled.
- HTTPS deployment, encrypted durable storage/backups, private provisioning access, monitoring, signing, and store submission.

Docker/Caddy deployment files are syntax-checked templates; they have not been run on a host in this workspace. The SQLite database is not application-encrypted. No actual bank/provider/signing secrets are committed. Subscription functionality is excluded.
