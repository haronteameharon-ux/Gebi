# Gebi · ገቢ

**Your money, heard.** An incoming-payment announcement service for Android and iPhone, with a responsive web interface.

Gebi keeps incoming receipts, saved institution accounts, spoken amounts, and notification status together. CBE and telebirr are featured first. English, Amharic, and Tigrinya interfaces and voice-language choices are included.

## Service behavior

Normal builds start with **no sample accounts and no sample payments**. A configured API, real phone verification, and authorized institution linking are required for live service. An absent integration appears as setup required; saving a masked account does not connect a bank. The app never invents a successful OTP, a payment, or an account link.

- Phone OTP authentication, profile editing, masked account management, and active-session revocation.
- Incoming-payment history with bank/search/date filters, pagination, and server-calculated totals across the full matching history.
- Ordered payment recovery after connection loss, manual refresh, and visible connection/readiness states.
- Queued speech naming the institution and actual ETB amount, voice availability checks, replay, quiet hours, and reduced-motion support.
- Native notification permission recovery, token rotation, separate audible/silent Android channels, and a durable server notification outbox.
- Per-user access checks, signed settlement webhooks, persistent duplicate protection, expiring sessions, encrypted native session storage, and production configuration gates.
- An optional experimental Android SMS receiver, disabled by default with no bank-message patterns supplied.

Subscription screens, pricing configuration, and subscription collection are excluded.

## Start development

Use Node.js **22.13 or later**:

```bash
npm ci
cp .env.example .env
cp server/.env.example server/.env
npm run server
```

In a second terminal, run `npm run dev`. The backend binds to `127.0.0.1:8787` by default. For local development, set `EXPO_PUBLIC_API_URL=http://127.0.0.1:8787` and the server's `WEB_ORIGIN` to the exact browser origin printed by the dev server. A physical phone needs a reachable service address; its localhost is not your development computer.

All provider credentials in the examples are deliberately empty. Configure your authorized OTP adapter and separate server secrets before signing in. Real releases require HTTPS. Never put provider credentials or signing keys in an `EXPO_PUBLIC_*` variable.

On Windows PowerShell, use `npm.cmd` if script execution policy blocks `npm`.

### Explicit UI test mode

Only a deliberately configured test build exposes **Explore demo**. Set `EXPO_PUBLIC_ENABLE_DEMO=1` in the local test environment and restart the development server, or use the EAS `test` profile. Sample events are labelled and are not sent to the service. Keep this flag `0` for service builds; the production release gate rejects `1`.

## Integration and deployment

The Node/SQLite backend stores users, sessions, preferences, linked recipient mappings, payment records, event sequences, push registrations, and durable notification work. It accepts normalized events only from a trusted provider adapter after that adapter verifies the original provider event, settlement, amount, currency, and recipient.

See [Integration contract](docs/INTEGRATION.md) for exact routes and provider boundaries, [Security and reliability decisions](docs/SECURITY.md) for controls and research, [Operational monitoring](docs/OPERATIONS.md) for private readiness checks and privacy-safe security logs, and [Deployment](deploy/README.md) for the HTTPS/container template.

The SQLite deployment is a **single service instance** with persistent storage. Encrypted disks/backups, operational monitoring, provider agreements, reconciliation, and private management access must be configured before customer use. The deployment template has not been exercised on a live host.

## Validate and build

```bash
npm test
npx expo install --check
npm run doctor
npm run build:web
npm run verify:release
```

`verify:release` is expected to fail while the public API address and Expo project ID are blank. It also rejects sample mode, unapproved SMS mode, insecure endpoints, and secret-looking public variables. The EAS production profile runs the same gate after dependency installation.

The web export is written to `dist/`; serve it over HTTP. GitHub Actions checks the locked dependencies, tests, Expo compatibility, and web export. See [Build status](docs/BUILD_STATUS.md) for observed results, separate from device acceptance.

### Android

A standalone Android APK has been built and verified in [this successful workflow run](https://github.com/haronteameharon-ux/Gebi/actions/runs/46148498459). Download **Gebi-android-preview** from the run's artifacts; it contains the APK, checksum, and build information. See [Build status](docs/BUILD_STATUS.md) for the exact source commit and validation. This uses the separate `com.gebi.app.preview` identity and the public debug signing key for device testing, not store release.

Service mode is the default. Optional repository variables `GEBI_API_URL` and `GEBI_EAS_PROJECT_ID` supply public service configuration. If absent, the app shows setup required. The manual workflow has an explicit sample-data input for UI testing. SMS access stays disabled.

For Android push, also supply `GEBI_GOOGLE_SERVICES_FILE` as the path to the Firebase **client** `google-services.json` for the app package, and provision the corresponding FCM V1 server credential in Expo. A project ID alone is insufficient; Gebi reports push setup as incomplete when the client file is absent. Never point this variable at a service-account private key. The supplied GitHub preview has no Firebase file by default; use a fully configured EAS build for push acceptance.

With a configured Android SDK, use `npm run android`. For an EAS APK, initialize your own Expo project and run `npx eas-cli build --platform android --profile preview`.

### iPhone

Use `npm run ios` on macOS with Xcode, or `npx eas-cli build --platform ios --profile development` with an authenticated Expo account and Apple signing. A successful iOS JavaScript export is not an installed or signed iPhone application.

## Speech and payment boundaries

Amounts use integer ETB minor units: `100` means one birr. Verified provider events and unverified SMS detections remain distinct. Only the trusted server integration can create a verified payment. Push payloads trigger an authenticated refresh; the client does not treat a push body as proof of payment.

Device voices, sound settings, permissions, connectivity, and OS background rules affect audio. Gebi checks for a matching installed voice. Reliable Amharic/Tigrinya speech needs target-device and native-speaker validation; no recorded speech assets or provider integration are fabricated. iPhone background/terminated delivery cannot guarantee a dynamically spoken amount.

The outbox tracks provider acceptance, not proof that a person heard a notification. See [Release validation](docs/RELEASE.md) for the remaining live-provider and device gates.

## Source map

| Path | Purpose |
| --- | --- |
| `App.js`, `src/theme.js`, `src/i18n.js` | Screens, styling, and interface languages |
| `src/ui/usePaymentService.js` | Authenticated state, recovery, history, and service controls |
| `src/api.js`, `src/notifications.js`, `src/voice.js` | Secure native state, notifications, and speech |
| `src/domain.cjs` | Money, validation, payment identity, and Ethiopia-time summaries |
| `server/index.cjs`, `server/security.cjs` | HTTP API, data access, and security boundaries |
| `server/push-outbox.cjs` | Durable push retries, tickets, receipts, and cleanup |
| `server/observability.cjs` | Private delivery-readiness checks and privacy-safe security events |
| `native/android/`, `plugins/` | Opt-in Android SMS implementation |
| `tests/`, `.github/workflows/` | Automated validation and build automation |
| `deploy/`, `docs/` | Deployment templates, contracts, and release evidence |
