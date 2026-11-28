# Gebi build status

Verification date: **28 November 2026**.

## Observed checks

| Check | Result |
| --- | --- |
| Automated domain, real HTTP/SQLite API, security/reliability, mobile-adapter, release, UI-service, and monitoring tests | **88 passed; 0 failed**, including session-race, midnight, notification-configuration, speech-backpressure, privacy-safe monitoring, and failure-time migration regressions |
| Dependency advisory check | `npm audit --omit=dev` reports **0 known vulnerabilities** in the current lockfile |
| Expo compatibility/configuration | **20 of 20 Expo Doctor checks passed** |
| Expo project fingerprint after scoped dependency patch | Generated successfully |
| Web, Android, and iOS JavaScript exports | All compiled successfully; native platforms produced Hermes bundles |
| Server/config/plugin JavaScript syntax | Passed |
| Git diff, workflow/deployment YAML, embedded Android verification scripts | Passed |
| Default Android native prebuild and APK compilation | Passed locally for generation and in GitHub Actions for the installable build |
| Optional SMS native integration | Isolated prebuild and CI Kotlin compilation passed; the distributed APK keeps SMS disabled |
| APK packaging, signature, identity, and permissions | Embedded bundle verified, signature verified, `com.gebi.app.preview` confirmed, READ_SMS/RECEIVE_SMS absent |
| iPhone native project generation | Passed in an isolated service-mode copy; app identity, notification entitlement, and transport settings inspected; no CocoaPods/Xcode compilation |
| GitHub source validation | Tests, audit, Expo compatibility, and web export passed on the published source |
| Normal service startup in browser | Setup-required state, no sample accounts/payments, no demo entry when API is blank |
| Service setup languages | English, Amharic, and Tigrinya switching verified |
| Earlier explicit UI test mode | Positive amount/history/receipt, bank/date filters, account add/edit/remove, voice-unavailable feedback, and quiet-hour validation checked |
| Sheet layout | Long forms scroll to Save/Close within their bounded sheet |

The real HTTP/SQLite tests cover authentication, cross-user isolation, strict data validation, signatures, idempotency, deletion/relink replay resistance, 625-event pagination, delayed provider timestamps, full-result totals beyond 500 rows, database restart, persistent throttling, proxy trust, TLS/startup gates, session expiry/revocation, outbox retries/receipts, and token cleanup.

The current source additionally includes private delivery-readiness monitoring and fixed-name production security-event logging. Recent failure counts use recorded failure-transition time; regressions cover late receipt expiry and migration of existing jobs. The verified Android artifact below was built when the suite contained 83 tests; the later monitoring changes affect only the server, its tests, and documentation, not its mobile source.

Tests use synthetic inputs and local/mock provider adapters. They do not send real OTPs/push notifications, connect actual bank accounts, or process money. UI-service/mobile tests exercise the actual modules with React/native/provider adapters replaced; they do not prove device rendering, audibility, hardware key security, or OS background behavior.

Browser checks used a **1363 × 936 desktop viewport**. Real handset layout/accessibility remains device validation. Source targets Expo 58.1.0, React 19.3.0, and React Native 0.88.1. A successful native JavaScript export or prebuild is distinct from compiling/installing a signed application.

## Verified Android artifact

[Android build run 46148498459](https://github.com/haronteameharon-ux/Gebi/actions/runs/46148498459) **succeeded**, including both the default APK and optional SMS Kotlin compilation. The APK was downloaded and independently checked against its uploaded SHA-256 manifest. It contains `assets/index.android.bundle` and needs no Metro server or Expo account to open.

| Artifact detail | Value |
| --- | --- |
| File | `Gebi-android-preview.apk` |
| Size | 38,845,586 bytes |
| Source commit | `fecdd57e30ececf702b596e6e4cf64d0c8f15bcf` |
| Application ID | `com.gebi.app.preview` |
| Architecture / minimum Android | ARM64 and ARMv7 / API 24 (Android 7.0) |
| Signing | Public Android debug key; test use only |
| Sample mode / SMS | Disabled / disabled |
| Service configuration | Unconfigured in this artifact; startup clearly reports setup required |

APK SHA-256:

```text
592916d9542a85d8e041f82e7e614cacef38f07552b545acb3ca2801b6e73161
```

The workflow artifact is named **Gebi-android-preview** and includes the APK, checksum manifest, and build information. GitHub retains this run's artifact until 12 December 2026. The optional SMS-enabled code compiled separately and was not distributed.

The first native attempt failed because the SDK installation requested `platforms;android-37`. Google's stable package is `platforms;android-37.0`. Correcting the package name resolved the failure without changing the SDK/dependency versions. The successful build used Expo 58.1, AGP 9.2.1, Gradle 9.4.1, and JDK 17.

The iPhone check generated `com.gebi.app` in Debug and Release, with APNs entitlement and arbitrary network loads disabled. It did not install CocoaPods, compile in Xcode, sign an IPA, or test real-device notification behavior. Production provisioning/signing must select the correct APNs environment; generated development entitlements alone are not distribution evidence.

## Remaining acceptance

- Real OTP delivery and operational abuse/delivery monitoring through the authorized adapter.
- Institution authorization, ownership linking, settlement verification, corrections/reversals, and reconciliation.
- Physical Android/iPhone installation, speech, push, permissions, token rotation, background/locked/silent-mode behavior, and interrupted/overflowing speech recovery.
- Installed Amharic/Tigrinya voices and native-speaker review.
- Optional SMS authentic-pattern tests, native device behavior, Keystore lifecycle, consent, and store approval; default distribution remains disabled.
- HTTPS deployment, encrypted durable storage/backups, private provisioning access, monitoring, signing, and store submission.

Docker/Caddy deployment files are syntax-checked templates; they have not been run on a host in this workspace. The SQLite database is not application-encrypted. No actual bank/provider/signing secrets are committed. Subscription functionality is excluded.
