# Release validation

## Completed in the source

Service mode has no seeded accounts/payments. The source includes real API persistence, strict receipt validation, per-user access checks, session revocation, durable notification retries/receipt checks, ordered event recovery, complete history aggregates, configuration gates, and build automation. See [Build status](BUILD_STATUS.md) for observed verification and [Security decisions](SECURITY.md) for the exact boundaries.

## Before real customers

1. Obtain authorized CBE/telebirr (or relevant merchant provider) and OTP integrations. Implement and validate ownership/consent, provider signature verification, settlement checks, and the normalized adapter. Do not infer a live link from a saved masked account.
2. Deploy the API with HTTPS, independent secrets, a private management path, durable encrypted storage/backups, monitoring, and tested restoration. The supplied deployment template has not been run on a live host.
3. Provision Expo/FCM/APNs credentials, set Android's `GEBI_GOOGLE_SERVICES_FILE` to its Firebase client configuration, enable enhanced push security, set the public API/Expo project values, and run `npm run verify:release`. Keep sample mode and optional SMS off.
4. Test real settled payments, delayed events, duplicate events, conflicting amounts, wrong recipients, provider outages, revocation, deletion/relinking, and reconciliation. Complete institution-specific corrections/reversals/disputes before operational dependence.
5. Install signed apps on physical Android and iPhone devices and validate actual notification/voice behavior. Measure detection-to-audio latency in foreground, background, locked, battery saver, silent/DND, poor connectivity, and concurrent-payment conditions. A successful export or mocked native test is insufficient evidence of device behavior.
6. Review translations and announcements with native English/Amharic/Tigrinya speakers. Confirm voice availability on target devices; arrange licensed recorded speech or an authorized speech service if a required voice is absent.
7. Configure release signing and complete store, privacy, consent, account-deletion, financial-feature, and data-safety disclosures matching the actual deployment. The preview APK's public debug key is unsuitable for a store release.

## Device and accessibility acceptance

Check narrow/large phones, portrait/landscape, tablet, large text, screen readers, keyboard focus, reduced motion, contrast, and touch targets. Confirm forms scroll to Save/Close. Test connection failure during sign-in/restore, invalid/expired OTPs, notification denial/recovery, silent channels, cold-start notification taps, multiple devices, token rotation, and queued speech interruptions. Confirm startup/history refresh never produces fictional receipts or a burst of old payments.

## Optional Android SMS

Keep disabled until authentic sender/pattern testing, native compilation, encrypted-storage/key-lifecycle tests, consent, and distribution approval are complete. Never parse OTPs or promote an SMS to a provider-verified receipt. Confirm the default APK has neither READ_SMS nor RECEIVE_SMS.

[Google Play SMS permissions policy](https://support.google.com/googleplay/android-developer/answer/10208820) limits allowed uses and requires qualifying approval. [Android background restrictions](https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start) constrain execution. [Apple background notification guidance](https://developer.apple.com/documentation/usernotifications/pushing-background-updates-to-your-app) does not guarantee delivery. [Expo speech documentation](https://docs.expo.dev/versions/latest/sdk/speech/) describes voice/silent-mode limitations. Validate current [Apple review requirements](https://developer.apple.com/app-store/review/guidelines/) and store targets at submission time.

## Source and build discipline

Use `npm ci`, run automated tests, dependency audit, Expo Doctor, web/native exports, and the Android workflow. Keep secrets, production data, real bank-message samples, database files, and signing keys out of Git. Source changes are proposed on a development branch of `haronteameharon-ux/Gebi`; release publication is a separate operation.

Subscription screens, pricing, and collection remain excluded by the owner's requirement.
