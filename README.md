# Gebi · ገቢ

**Your money, heard.** Gebi is an Android payment-message announcer with a browser interface for signing in, learning the app, managing preferences and renewing a subscription.

The service starts with CBE and telebirr in its configurable bank catalog. Customers choose which supported sources to monitor. Android processes matching incoming-payment notifications locally; no bank-account connection, banking password or bank PIN is requested. A detected message is labelled as a detection, not independently verified bank settlement.

The plan is **5 days free, then 20 ETB per calendar month**, renewed manually through **direct telebirr merchant checkout**. The price, trial duration, bank catalog and message rules come from the server. There are no sample payments, constant login codes or simulated successful subscriptions in the app.

## Open the app in a browser

### Start in GitHub Codespaces

**[Open Gebi in GitHub Codespaces](https://codespaces.new/haronteameharon-ux/Gebi/tree/codex/gebi-mobile-foundation)**

This opens GitHub's creation page with the application branch selected. Choose **Create codespace**. When the editor opens:

1. If the **Restricted Mode** banner appears, select **Manage** and trust the current Gebi folder.
2. Press **Ctrl+Shift+P**, choose **Tasks: Run Task**, then **Gebi: Start in browser**. You can also press **Ctrl+Shift+B** or enter `npm run browser` in the terminal.
3. Keep the task running. Port **8081** is configured to open in your browser. If it does not, use **Ports → 8081 → Open in Browser**.

The task shows installation progress on the first run and starts the app and API together. Later runs reuse the installed dependencies when the lockfile and Node major version are unchanged. Installation is started by this task rather than a background container setup command. If the browser opens before the app is ready, the starting page refreshes itself.

If the editor stays empty or the terminal has no prompt, use **Ctrl+Shift+P → Developer: Reload Window**. Repository changes cannot approve Workspace Trust or repair a disconnected Codespaces session. The link above creates a new environment with the latest setup; an existing Codespace must first pull the application branch's changes into its checkout, and container configuration changes require a rebuild to take effect.

### Get the source branch

The application source is in [haronteameharon-ux/Gebi, branch codex/gebi-mobile-foundation](https://github.com/haronteameharon-ux/Gebi/tree/codex/gebi-mobile-foundation). If GitHub shows only a README on `main`, change the branch selector to that branch. An empty `Gebi-app` repository is not the source checkout.

For a new checkout:

```bash
git clone --branch codex/gebi-mobile-foundation https://github.com/haronteameharon-ux/Gebi.git
cd Gebi
```

If you already have this repository, fetch and switch to the source branch without discarding local changes:

```bash
git fetch origin
git switch codex/gebi-mobile-foundation
```

### Install and run

Use Node.js **22.13 or later**. With `nvm` installed:

```bash
nvm install 22
nvm use 22
npm run browser
```

Run those commands from the folder containing **both `package.json` and `package-lock.json`**. The browser command installs dependencies as needed. You can still use `npm ci` followed by `npm run dev` for an explicit clean installation. If `npm ci` says that the lockfile is missing, check the repository, branch and current folder first. Generating a new lockfile in an empty repository will not recover the application code.

Open the URL printed after **Gebi browser**. Locally this is `http://localhost:8081`. In GitHub Codespaces, open the **Ports** panel and choose **Open in Browser** for port **8081**. Keep the port private; the gateway uses the same browser origin for the app and its API.

| Development process | Default port | Open it directly? |
| --- | --- | --- |
| Browser gateway | `8081` | Yes |
| Metro web development server | `8082` | No; the gateway forwards to it |
| Gebi API | `8083` | No; the gateway forwards `/v1/` and `/health` |

Both `npm run browser` and `npm run dev` start all three; `browser` also handles first-run installation. Leave that terminal running while using the app; it is a server, so it does not finish like an installation. Stop it with **Ctrl+C**. To use another set of ports, run `npm run browser -- --port 8091`; the other processes use 8092 and 8093. See [scripts/browser.cjs](scripts/browser.cjs) for installation and [scripts/dev.cjs](scripts/dev.cjs) for the gateway behavior.

### What works before provider setup

The browser can display the real service's sign-in and configuration state. Sending an authentication code requires a configured SMS adapter. Payment collection requires an approved telebirr merchant integration. Missing services are shown as unavailable; development does not bypass phone verification.

A browser **cannot read phone notifications or SMS, display Android overlays, or reproduce background Android speech**. Detection history is stored on the Android device and is not synchronized to the browser. A fresh device has an empty history.

For first-time server configuration, copy `server/.env.example` to `server/.env`, fill in your own provisioned values, and restart development. Preserve an existing `server/.env`. The [integration guide](docs/INTEGRATION.md) describes the exact adapter contract and keys.

## Customer flow

1. Enter a name and Ethiopian phone number; verify a real **six-digit** SMS code.
2. Start the server-managed trial and follow the short lessons and highlighted controls.
3. Select supported banks, enable Android notification access, and allow Gebi to post its own alerts.
4. Grant optional **display over other apps** permission for the recommended floating alert. After explicit consent and Android permission, Gebi enables the setting. Notification access reads incoming notification text; overlay permission only displays alerts.
5. Review locally detected payments and filtered totals. Configure voice, quiet hours, amount privacy and the voice test in **Settings**.
6. Renew through telebirr when needed. Subscription activation follows a verified server-to-server payment query, never an SMS or a browser redirect.

## Install the Android app

Notification capture is a custom native module. It requires a compiled Android application; the browser and Expo Go do not include it.

Configure the public HTTPS API address and the API operator's **public entitlement verification key** before building. The matching private key stays on the server. Set `GEBI_ENABLE_NOTIFICATION_CAPTURE=1`, keep `GEBI_ENABLE_SMS=0`, and use the direct distribution channel. See [.env.example](.env.example), [server/.env.example](server/.env.example), and [the integration guide](docs/INTEGRATION.md).

With a configured Android SDK, run `npm run android`. An authenticated Expo/EAS project can build an APK with `npx eas-cli build --platform android --profile preview`. The production profile also targets a directly distributed APK and runs the release configuration gate. Release signing and provider configuration remain the operator's responsibility.

The [Android preview workflow](.github/workflows/android-preview.yml) builds a standalone test APK and checks its embedded bundle, identity, signing and permission boundaries. A successful run produces the **Gebi-android-preview** artifact. It uses the separate `com.gebi.app.preview` identity and a public debug signing key. Check the exact commit and run in [BUILD_STATUS.md](docs/BUILD_STATUS.md); an older APK is not evidence that the current notification implementation has been built or tested.

**12 December build:** [download Gebi-android-preview](https://github.com/haronteameharon-ux/Gebi/actions/runs/48991882588/artifacts/16624078557), extract the ZIP, then install `Gebi-android-preview.apk` on an ARM Android phone. The artifact expires on 26 December 2026. Both the [Android build](https://github.com/haronteameharon-ux/Gebi/actions/runs/48991882588) and [source checks/web build](https://github.com/haronteameharon-ux/Gebi/actions/runs/48991882589) passed. This is an installable test package; the real services and bank templates still require the setup below.

### Online refresh and device limits

**Open Gebi while online at least once each day, and again after restarting the phone.** The signed offline monitoring lease lasts at most 24 hours and never outlives the trial or paid subscription. The foreground app refreshes it; there is no native background entitlement-renewal service. Phone reboot invalidates the cached lease.

Automatic speech uses a matching installed offline voice. Android background-start rules, permission settings, notification visibility, audio focus and battery management affect playback. When automatic playback cannot start, a permitted Gebi notification can offer a tap-to-announce action. Validate the actual phone behavior; a successful web export does not establish that a payment will be heard.

## Complete the service setup

[server/service-config.example.json](server/service-config.example.json) contains the requested plan and initial bank names. Its **`rules` array is intentionally empty**. Collect authorized, redacted notification examples and validate the exact application package, sender/title and incoming-message template before enabling a bank. Until then the app displays those sources as awaiting setup and does not collect a subscription for an unusable selected source.

Production needs a deployed HTTPS API, persistent SQLite storage, a real SMS adapter, separate server secrets, matching entitlement keys, verified message rules, and direct telebirr merchant credentials/callback configuration. None of these external services is created by installing npm dependencies. Current capture is Android-specific; the iPhone/browser interface does not provide equivalent message monitoring.

## Validation and documentation

```bash
npm test
npx expo install --check
npm run doctor
npm run build:web
npm run verify:release
```

The web export goes to `dist/`. Release verification is expected to reject missing production configuration. Automated tests and exports are separate from real OTP delivery, merchant payment acceptance and physical-device testing. Observed results belong in [BUILD_STATUS.md](docs/BUILD_STATUS.md), without treating unavailable checks as passed.

| Guide / source | Purpose |
| --- | --- |
| [Integration](docs/INTEGRATION.md) | Environment variables, API, templates, entitlement signatures and telebirr |
| [Release acceptance](docs/RELEASE.md) | Required provider, phone and packaging evidence |
| [Operations](docs/OPERATIONS.md) | HTTPS deployment, persistence, recovery and readiness |
| [Security](docs/SECURITY.md) | Authentication, privacy and trust boundaries |
| [Research](docs/RESEARCH_SAAS.md) | Primary-source Android, OTP, telebirr and distribution findings |
| [SaasApp](src/ui/SaasApp.js), [useSaasService](src/ui/useSaasService.js) | Customer screens and authenticated state |
| [messageCapture](src/messageCapture.js), [native Android capture](native/android/) | Permission bridge, local matching, history and speech |
| [saas.cjs](server/saas.cjs), [telebirr.cjs](server/telebirr.cjs) | Trial/subscription ledger, signed device configuration and merchant payments |

### Store distribution
The existing direct APK is not a Play Store or App Store release. See [store readiness](docs/STORE_READINESS.md) for the platform-specific blockers. Five-day trials apply to new verified numbers; existing trial end dates are preserved. Native login persists across normal restarts, subject to the configured server session limits.
