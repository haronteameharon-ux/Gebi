# Gebi message-service revision — validation status

Validation date: **12 December 2026**. This document describes the new notification-based SaaS source, not the previous November APK.

## Observed checks

| Check | Result and scope |
| --- | --- |
| JavaScript / API regression suite | `npm test`: **133 passed**, zero failed. Includes real local HTTP/SQLite auth, trial, billing and ownership tests; signature/duplicate-payment checks; UI service races; existing legacy regressions. |
| Web compilation | `npm run build:web` completed successfully. This is a compile/export result, not a full visual browser acceptance test. |
| Local development gateway | Started `scripts/dev.cjs` and retrieved both web HTML and `/v1/app-config` through its single port with HTTP 200. The returned 15-day/ETB20 plan and CBE/telebirr configuration matched the operator file. Missing real adapters were reported as unconfigured. |
| Android JavaScript/plugin boundary | Nine checks pass within the full suite: no simulated browser capture, no SMS/Accessibility permission request, exact public-key packaging, independent overlay/listener/alert permissions, and allowlisted bridge fields. |
| Native Kotlin parser/security harness | **39 checks passed** against actual Kotlin code, covering currency parsing, ambiguous templates, non-credit exclusions, RSA signatures, entitlement expiry, clock rollback and reboot boundaries. |
| Native Android source typecheck | All six Kotlin source files typechecked with Kotlin 2.2 against real Android 15 API classes. React Native interfaces were stubbed because the actual React Android 0.88.1 AAR request returned HTTP 403. This is not proof of full APK compilation. |
| Workflow and deployment syntax | Both workflow YAML files and Compose YAML parsed. The Android workflow's three embedded Python programs compiled. Docker/Caddy were not started. |
| Browser interaction | Connected-browser testing was unavailable in this session; the cloud browser could not reach the workspace's local server. No visual acceptance or successful OTP sign-in is claimed. |
| Expo online dependency check | Passed after installing the five patch versions required by the live Expo compatibility manifest. |

## Dependency updates

The current audit identified newer advisories affecting the previous build dependencies. Narrow overrides now select `cross-spawn` 7.1.2 and `@expo/fingerprint`'s `minimatch` 11.0.12. That initial security patch changed only those two dependency records. The first GitHub run then identified five additional patch versions required by Expo’s current compatibility manifest. After the updates, `npm audit --omit=dev` reported **zero known vulnerabilities**, all 133 tests passed again, the web export completed, and Expo Android fingerprint generation succeeded. This is a point-in-time registry audit, not a security certification.

The initial online CI run passed all 133 tests and the audit, then correctly stopped at the Expo compatibility gate: [first source run](https://github.com/haronteameharon-ux/Gebi/actions/runs/48991563611). The repository now uses the required patches: Expo 58.1.3, expo-dev-client 58.0.23, expo-notifications 58.1.11, expo-secure-store 58.0.4 and React Native 0.88.2, with their resolved transitive dependencies. No new direct dependency was added. With these updates, the **online** compatibility check passed, all 133 tests passed, audit remained zero, and the web export completed (331 modules). The gate was preserved.

Remote Android build evidence will be recorded after its execution. Do not reuse the previous November artifact as evidence for these changed Android files.

## What the checks do not establish

No real SMS verification code was sent in this revision. No live telebirr charge was made. Neither CBE nor telebirr message recognition is considered active until genuine redacted templates have been reviewed and installed. The shipped configuration intentionally contains no guessed rules.

The Android app still needs acceptance on actual supported phones: notification access, separate alert permission, optional overlay, lock screen, battery management, installed language voices, fallback replay, phone reboot, reconnect, account switch and subscription expiry. A native module is required; Expo Go and the browser cannot provide message capture.

The offline monitoring authorization lasts at most 24 hours and refreshes while the app is active. Open Gebi online daily and after a phone restart. There is no background credential-refresh worker in this revision.

Direct telebirr billing requires the merchant credentials, platform key, callback registration and sandbox/production acceptance. Automatic recurring debit is not implemented; renewals are user-initiated prepaid calendar months. The current build channel is a direct Android APK, not a Google Play billing release.

Production also requires a deployed HTTPS API, authorized OTP provider, stable secret storage, a valid message configuration, matching Android public/server private entitlement keys, support/privacy information and tested backups. Unconfigured services show setup-required states instead of fabricated receipts, verification codes or successful payments.
