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
| Native Android compilation | The actual standalone ARM APK compiled successfully in GitHub Actions using React Native 0.88.2. Kotlin compilation, JavaScript embedding, APK signing, identity and notification/overlay/playback permission checks all passed. This supersedes the preliminary local typecheck using bridge stubs. |
| Workflow and deployment syntax | Both workflow YAML files and Compose YAML parsed. The Android workflow's three embedded Python programs compiled. Docker/Caddy were not started. |
| Browser interaction | Connected-browser testing was unavailable in this session; the cloud browser could not reach the workspace's local server. No visual acceptance or successful OTP sign-in is claimed. |
| Expo online dependency check | Passed after installing the five patch versions required by the live Expo compatibility manifest. |

## Dependency updates

The current audit identified newer advisories affecting the previous build dependencies. Narrow overrides now select `cross-spawn` 7.1.2 and `@expo/fingerprint`'s `minimatch` 11.0.12. That initial security patch changed only those two dependency records. The first GitHub run then identified five additional patch versions required by Expo’s current compatibility manifest. After the updates, `npm audit --omit=dev` reported **zero known vulnerabilities**, all 133 tests passed again, the web export completed, and Expo Android fingerprint generation succeeded. This is a point-in-time registry audit, not a security certification.

The initial online CI run passed all 133 tests and the audit, then correctly stopped at the Expo compatibility gate: [first source run](https://github.com/haronteameharon-ux/Gebi/actions/runs/48991563611). The repository now uses the required patches: Expo 58.1.3, expo-dev-client 58.0.23, expo-notifications 58.1.11, expo-secure-store 58.0.4 and React Native 0.88.2, with their resolved transitive dependencies. No new direct dependency was added. With these updates, the **online** compatibility check passed, all 133 tests passed, audit remained zero, and the web export completed (331 modules). The gate was preserved.

## Browser startup follow-up

The development launcher now supports `npm run browser` and the explicit **Gebi: Start in browser** VS Code task. It performs the first dependency installation with visible progress, reuses a successful installation when the lockfile and Node major match, and starts the existing app/API gateway. The container no longer starts a separate background installation. The gateway returns an automatically refreshing starting page while Metro is unavailable.

A real two-launch smoke test on Node 24.24.0 passed after removing the launcher's installation marker:

- First launch completed `npm ci`, created its installation marker, served the app HTML and `/v1/app-config` with HTTP 200, and compiled/served the web bundle through the gateway with HTTP 200.
- Second launch skipped installation and again served the HTML, API and web bundle successfully.
- The initial HTTP 503 HTML page on both launches contained the two-second automatic refresh and a `no-store` cache policy.
- Sending SIGTERM to the launcher stopped its child services; all three development ports could be bound again after each launch.

The task/container JSON parsed, the launcher JavaScript syntax checks passed, and the diff had no whitespace errors. This checks the actual startup processes and HTTP responses, not visual interaction or the user's existing Codespace. Browser access to that session was unavailable. Workspace Trust and connection recovery still require action in the user's browser.

## Successful GitHub builds and Android download

Both workflows passed for application source commit `5b8d48b1cd76d1b2712c100c88f79bbe42426202`:

- [Source checks and web build](https://github.com/haronteameharon-ux/Gebi/actions/runs/48991882589): 133 tests, zero audit findings, online Expo compatibility and web export passed. The `gebi-web-preview` artifact contains the compiled browser files.
- [Android build](https://github.com/haronteameharon-ux/Gebi/actions/runs/48991882588): actual standalone APK built successfully and passed all packaging checks.
- [Download Gebi-android-preview](https://github.com/haronteameharon-ux/Gebi/actions/runs/48991882588/artifacts/16624078557), then extract `Gebi-android-preview.apk`. The artifact ZIP is 38,885,681 bytes and expires on 26 December 2026.

Artifact ZIP SHA-256: `1dcc0c362022cb5209f0f33dc62fdedd5a2e80539e04727075d737d66a1694ab`. This is the ZIP hash, not the APK hash. The archive includes `SHA256SUMS.txt` for the APK and `BUILD-INFO.txt` for the exact build identity and configuration.

The APK is a test build signed with the public Android debug key and uses the separate `com.gebi.app.preview` identity. It contains its own JavaScript bundle and supports the ARM architectures selected by the workflow. It does not need Metro or an Expo account to open. It needs provisioned service configuration for real sign-in, capture and billing. The workflow does not publish an app-store release. Later documentation and browser-development launcher changes do not change the native application in this artifact.

## What the checks do not establish

No real SMS verification code was sent in this revision. No live telebirr charge was made. Neither CBE nor telebirr message recognition is considered active until genuine redacted templates have been reviewed and installed. The shipped configuration intentionally contains no guessed rules.

The Android app still needs acceptance on actual supported phones: notification access, separate alert permission, optional overlay, lock screen, battery management, installed language voices, fallback replay, phone reboot, reconnect, account switch and subscription expiry. A native module is required; Expo Go and the browser cannot provide message capture.

The offline monitoring authorization lasts at most 24 hours and refreshes while the app is active. Open Gebi online daily and after a phone restart. There is no background credential-refresh worker in this revision.

Direct telebirr billing requires the merchant credentials, platform key, callback registration and sandbox/production acceptance. Automatic recurring debit is not implemented; renewals are user-initiated prepaid calendar months. The current build channel is a direct Android APK, not a Google Play billing release.

Production also requires a deployed HTTPS API, authorized OTP provider, stable secret storage, a valid message configuration, matching Android public/server private entitlement keys, support/privacy information and tested backups. Unconfigured services show setup-required states instead of fabricated receipts, verification codes or successful payments.
