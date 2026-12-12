# Gebi: implementation research and integration decisions

Research date: 12 December 2026. This document records primary-source findings and engineering recommendations. It is not evidence of a successful live merchant transaction or an Android device acceptance test.

## Product scope

The requested service announces incoming payment alerts from banks the customer selects, initially CBE and telebirr. It does not require bank credentials or linked bank accounts. The business terms supplied for this project are a 15-day trial followed by 20 ETB per month. Subscription collection is through **direct telebirr merchant integration**. Chapa is not the chosen provider.

Recommended onboarding: enter name and phone, verify the phone, receive the server-issued trial entitlement, follow a short highlighted tutorial, choose supported sources, review the notification-access disclosure, enable notification access, and optionally enable the floating alert. Voice preview belongs in Settings. Trial dates, price, eligibility, supported sources and payment status must come from the service; empty history must remain empty until an actual supported alert arrives.

Business configuration and provider protocols are different concerns. A configurable price or bank list should not be confused with fabricating an API, a sender identity, a successful payment, or an OTP delivery. Provider identifiers and supported message rules need explicit versioned configuration and validation.

## 1. Android permissions have different jobs

| Capability | Android mechanism | Meaning for Gebi |
| --- | --- | --- |
| Receive newly posted notifications | `NotificationListenerService`, explicitly enabled by the user | Obtain eligible notification content, then filter locally to selected sources. |
| Display a floating card | `SYSTEM_ALERT_WINDOW` and the overlay settings screen | Draw above other applications. This permission does not grant message access. |
| Receive SMS broadcasts directly | `RECEIVE_SMS`, subject to platform and distribution restrictions | A separate possible capture path; not obtained by granting overlay access. |
| Read historical SMS | `READ_SMS`, subject to restrictions | Not needed for a forward-looking notification announcer. |

The notification service is bound using `BIND_NOTIFICATION_LISTENER_SERVICE`. Check actual access state and wait for the listener to connect; returning from a settings screen does not establish that the user granted permission. Android exposes a dedicated notification-listener settings action and an access-state API. Overlay access has its own settings action and `Settings.canDrawOverlays` check. [Notification listener reference](https://developer.android.com/reference/android/service/notification/NotificationListenerService), [NotificationManager reference](https://developer.android.com/reference/android/app/NotificationManager), [Android permissions reference](https://developer.android.com/reference/android/Manifest.permission).

Notification access is broad at the operating-system boundary. The honest disclosure is that Android permits the listener to receive notifications, while Gebi processes only selected payment sources. Filter before persistence, speech and network transfer; discard unrelated content and OTPs. Do not suggest that Android itself limits this grant to the two selected banks. Prominent explanation and consent must precede the permission flow, and declining should leave a usable settings/account experience. [Google Play user data policy](https://support.google.com/googleplay/android-developer/answer/10144311), [Permission disclosure guidance](https://support.google.com/googleplay/android-developer/answer/11150561).

Google Play restricts SMS permissions. Its listed exception categories include SMS-based money management, but category eligibility is not automatic approval for every payment announcer. A Play release needs its declared core use and permission review to match the product. A notification-based release can avoid requesting SMS permissions; it still requires disclosure, consent and accurate data-safety statements. [SMS and Call Log permissions policy](https://support.google.com/googleplay/android-developer/answer/10208820?hl=en).

### Reliability and background speech

Native Android capture and speech should not depend on a JavaScript screen remaining mounted. Keep a bounded, deduplicated local queue, native parsing and a visible service while speech is genuinely playing. Handle process recreation and revoked permissions. Android 12 and later restrict foreground-service starts from the background; Android 15 narrows the overlay exemption to cases with a currently visible overlay. Catch denied starts and offer a user-triggered playback notification. An invisible overlay or silent audio loop is not an appropriate keepalive. [Background foreground-service restrictions](https://developer.android.com/develop/background-work/services/fgs/restrictions-bg-start).

Use a foreground-service type that accurately describes actual audio playback and its declared permission. Android 15 limits starting a media-playback foreground service from boot. Audio focus on newer target versions may also require a foreground app or foreground service. Test speech on physical devices with the screen locked, ordinary calls, another audio app, permission revocation and vendor battery management. [Foreground-service types](https://developer.android.com/develop/background-work/services/fgs/service-types), [Audio focus](https://developer.android.com/media/optimize/audio-focus).

Android can redact sensitive OTP content from untrusted notification listeners. Payment announcements should not rely on retrieving authentication codes through notification access. [Android 15 behavior changes](https://developer.android.com/about/versions/15/behavior-changes-all).

## 2. Supported sources: what has actually been verified

| Source | Verified identifier | Evidence and limits |
| --- | --- | --- |
| CBE Android app | `com.combanketh.mobilebanking` | [Official Commercial Bank of Ethiopia Play listing](https://play.google.com/store/apps/details?id=com.combanketh.mobilebanking). The listing verifies publisher and package; it does not guarantee transaction notification wording. |
| telebirr Android app | `cn.tydic.ethiopay` | [Official Ethio telecom Play listing](https://play.google.com/store/apps/details?id=cn.tydic.ethiopay). Merchant/partner applications are separate products and need separate explicit support. |
| telebirr transaction SMS | `127` | Ethio telecom identifies this sender for transaction notifications in its [telebirr FAQ](https://www.ethiotelecom.et/telebirr-new/). Other telecom confirmation messages, such as airtime messages from `994`, should not be treated as incoming payments. |
| CBE transaction SMS | Not independently verified from a primary sender specification in this research | Do not call a guessed `CBE` header or USSD code an authenticated sender. Validate the actual sender and sanitized incoming examples on the intended device/network before enabling production rules. |

Ethio telecom's terms state that successful transfers notify sender and receiver by SMS and include a receipt number and updated balance. They do not publish a complete exact grammar for every language and payment type. No primary, complete CBE or telebirr incoming-message template catalog was located. [telebirr service terms](https://www.ethiotelecom.et/telebirr/telebirr/).

Recommended parser behavior: require a supported source plus a specific incoming-credit pattern, an unambiguous amount and currency, and a transaction reference where provided. Reject debit, transfer-out, failed, reversed, promotional and OTP messages. Deduplicate on provider/source/reference, with a carefully bounded fallback for messages lacking a reference. SMS application notifications need sender extraction as well as the messaging application's package check; a messaging app package alone does not identify the bank. Preserve only the minimal fields needed for history and announcements, with retention and deletion controls.

An announced message is evidence that a compatible alert was received. It is not a cryptographically verified bank settlement. Do not label locally parsed alerts as independently verified funds, and never use them to activate a paid Gebi subscription. The merchant subscription must use the payment-provider verification path below.

## 3. Phone authentication

Use at least **six random decimal digits**, rather than three. Current NIST guidance requires at least six digits for out-of-band authentication secrets, acceptance within at most ten minutes, single use, and rate limiting for short secrets. Generating another secret must not reset the accumulated failed-attempt count. [NIST SP 800-63B-4](https://pages.nist.gov/800-63-4/sp800-63b.html).

Recommended service choices: a five-minute expiry, cryptographically random codes, a protected hash/HMAC rather than plaintext storage, a resend cooldown, cumulative per-phone attempt limits, IP/device abuse controls, and atomic one-time consumption. Normalize Ethiopian phone numbers before creating identity records. Set the trial start only once for the verified identity. Do not accept a constant development code, echo the code to the browser, or say an SMS was sent when the configured provider rejected it. Production needs a real SMS provider and approved sender configuration.

## 4. Direct telebirr merchant payment contract

### Evidence quality

The current official portal's public [Tools page](https://developer.ethiotelecom.et/user/product) links [C2B_WebCheckoutDemo.zip](https://developer.ethiotelecom.et/developer_tools/static/download/C2B_WebCheckoutDemo.zip). That archive was downloaded successfully and inspected as source code, without executing it or publishing its bundled credentials. It provides the most concrete hosted-checkout implementation reference found. Its relevant files are `Server/service/createOrderService.js`, `Server/utils/tools.js`, `Server/config/config.js` and the bundled signing library.

Several documentation leaves returned HTTP 404 on direct retrieval during this research even though current search indexes exposed their text. The contract below distinguishes the downloadable sample from indexed documentation. Sandbox and production merchant acceptance tests remain necessary. Do not copy the sample's disabled TLS verification, request/token logging, fixed demo credentials or weak nonce generation.

### Token and endpoints

| Setting | Verified value |
| --- | --- |
| Sandbox API base | `https://developerportal.ethiotelebirr.et:38443/apiaccess/payment/gateway` |
| Production API base | `https://superapp.ethiomobilemoney.et:38443/apiaccess/payment/gateway` |
| Token endpoint | `POST /payment/v1/token` |
| Token header | `X-APP-Key`: the Fabric App ID |
| Token JSON | `appSecret`: the merchant's provisioned secret |
| Payment authorization | Pass the returned token as `Authorization`; sample responses already include the `Bearer` prefix. |

The token response also has `effectiveDate` and `expirationDate`. Do not accidentally construct `Bearer Bearer ...`. Production credentials must come from Ethio telecom's administrator, not public demo configuration. Cache conservatively or renew rather than assuming an undocumented date timezone. Keep TLS certificate verification enabled. [Official Apply Fabric Token guide](https://developer.ethiotelecom.et/docs/MiniApp%20Integration%20with%20Supper%20APP/ApplyFabricToken).

### Create the prepaid order and checkout URL

The downloadable C2B sample uses `POST /payment/v1/merchant/preOrder`, with JSON and the token plus `X-APP-Key` headers. Its outer fields are `timestamp`, `nonce_str`, `method: payment.preorder`, `version: 1.0`, `biz_content`, `sign`, `sign_type: SHA256WithRSA`. Its `biz_content` fields are `notify_url`, `appid`, `merch_code`, `merch_order_id`, `trade_type: Checkout`, `title`, `total_amount`, `trans_currency: ETB`, `timeout_express: 120m`. Amounts are decimal birr strings: the Gebi fee is `20.00`, not `2000`.

Read `biz_content.prepay_id` only from a successful response. Checkout signs exactly five fields: `appid`, `merch_code`, `nonce_str`, `prepay_id`, `timestamp`. Add `sign` and `sign_type` afterward; append `version=1.0` and `trade_type=Checkout` to the URL. The sample's sandbox checkout base is `https://developerportal.ethiotelebirr.et:38443/payment/web/paygate?`. It concatenates query values directly. A production implementation should preserve the signed raw values while encoding transport values correctly; verify this behavior in the merchant sandbox. The production checkout origin was not independently primary-verified here and must be provisioned explicitly. [Official C2B sample](https://developer.ethiotelecom.et/developer_tools/static/download/C2B_WebCheckoutDemo.zip).

### Signatures

Despite the wire label `SHA256WithRSA`, official code uses **RSA-PSS with SHA-256/MGF1**, not the default PKCS#1 v1.5 mode of some RSA helpers. The signing guide flattens `biz_content` one level, excludes `sign`, `sign_type`, `header`, `refund_info`, `openType`, `raw_request`, `biz_content`, and `wallet_reference_data`, sorts field names by ASCII, and joins raw `key=value` pairs with `&`. Base64-encode the resulting signature. The downloaded sample has the same exclusions except the newer `wallet_reference_data` entry. [Official signature guide](https://developer.ethiotelecom.et/docs/MiniApp%20Integration%20with%20Supper%20APP/RequestSignatureProcess).

The bundled library's default PSS salt length equals the message hash length, hence 32 bytes for SHA-256. Use a platform cryptography implementation with the same settings. Keep the merchant private key only on the server and exchange its public counterpart with Ethio telecom. Provider responses and notifications are verified using the separately provisioned provider public key. Reject nonscalar unexpected signed fields and ambiguous duplicate flattened keys. Do not accept arbitrary key material or callback destinations from clients.

### Notify and query before granting entitlement

The callback is a POST to the configured `notify_url`; Ethio telecom must whitelist/configure that endpoint. The documented flat JSON contains merchant and provider order IDs, optional merchant/app/amount/currency fields, timestamps, `trade_status`, `sign` and `sign_type`. The successful callback status is **`Completed`**. Signature fields are mandatory in its table. The documentation associates HTTP 200 with successful processing but does not establish an exact literal acknowledgment body. Its timestamp prose says seconds while examples use 13 digits; retain original values for verification. [Official Notify guide](https://developer.ethiotelecom.et/docs/H5%20C2B%20Web%20Payment%20Integration%20Quick%20Guide/Notify_Callback).

Use `POST /payment/v1/merchant/queryOrder`, signed outer fields with `method: payment.queryorder`, and `biz_content` containing `appid`, `merch_code`, `merch_order_id`. The query response documents a provider signature and an outer `result: SUCCESS`, `code: 0`; these alone do not indicate payment completion. The published success example uses `biz_content.order_status: PAY_SUCCESS`, while its table also refers to `trade_status`. Validate the actual contracted response shape. Match the merchant order, ETB currency, decimal amount and provider transaction/order reference before fulfillment. [Official Query Order guide](https://developer.ethiotelecom.et/docs/In%20App%20SDK%20Integration/queryOrder).

Recommended fulfillment: verify callback signature, identify an existing locally created payment, query the provider with merchant credentials, verify the signed query result, then atomically mark that payment settled and extend the subscription once. Enforce unique provider transaction references and idempotency. A browser redirect is only a prompt to refresh status. It is never payment proof. Invalid signatures, unexpected amounts, missing references and unresolved provider statuses must leave entitlement unchanged. Store a minimal billing audit record without raw customer bank messages or credentials.

### Configuration and commercial limits

Provision the Fabric App ID, app secret, merchant app ID, merchant code, merchant signing private key, provider verification public key, API environment, explicitly approved checkout origin, and public callback URL. Merchant status, selected payment product access and callback allowlisting must be enabled with Ethio telecom. The public portal describes organization approval and key exchange; its forum includes customer-submitted failing requests, which are not an authoritative alternative protocol. [Official portal FAQ and onboarding answers](https://developer.ethiotelecom.et/user/faqs).

The verified C2B flow represents an individual authorized checkout. It does not establish a recurring debit mandate. Implement prepaid monthly renewal with clear expiry until an appropriate recurring product and customer mandate are separately available. Define whether a term is a calendar month or a stated number of days, and use the same definition in UI, configuration and ledger. A 15-day free trial must not imply automatic charging where none exists.

## 5. Distribution and platform limits

Google Play generally requires its billing system for paid digital in-app functionality and subscriptions, subject to its listed exceptions and eligible programs. Direct telebirr web/APK distribution and Google Play distribution need separate billing decisions. Do not embed an external digital-subscription purchase route in a Play release on the assumption that choosing a local currency creates an exception. [Google Play Payments policy](https://support.google.com/googleplay/android-developer/answer/9858738?hl=en).

A browser can support account management, tutorials, billing and settings previews. It cannot grant an Android notification listener or overlay capability to a normal webpage. The Android capture features require the native app. Apple's default carrier messaging APIs currently have regional and entitlement requirements, including EU account/device eligibility in the cited framework; that is not a general iPhone solution for Ethiopian customers. [Apple TelephonyMessagingKit](https://developer.apple.com/documentation/TelephonyMessagingKit).

## 6. Comparable products and implications

| Primary product page | Relevant pattern | Design implication |
| --- | --- | --- |
| [FetanSMS](https://play.google.com/store/apps/details?id=com.bluetech.fetansms), [publisher site](https://fetantech.com.et/) | Ethiopian bank-credit message filtering, with a trial offer and optional forwarding features. | Bank selection, clear onboarding and narrow filtering fit the local use case. Forwarding should require a separate purpose and consent. |
| [My Soundbox](https://play.google.com/store/apps/details?id=in.mysoundbox.app) | Announces payment notifications without itself processing the payment. | Explain capture status, sound settings and notification-access setup directly. |
| [Paytm Soundbox](https://business.paytm.com/support/what-is-a-soundbox) | A payment-provider-linked confirmation device. | Provider settlement verification is a different trust model from parsing another app's messages. |

These are comparisons of the publishers' stated functionality, not independent security audits or evidence that every claim applies to Gebi.

## Acceptance evidence still required

Before calling the product live, obtain a real configured SMS delivery test, a merchant sandbox payment with authentic signed callback and query responses, retry/duplicate/wrong-amount rejection, and a physical Android run with sanitized genuine CBE/telebirr incoming alerts. Verify sender headers, multilingual templates, notification visibility, deduplication, background speech, permission denial/revocation and subscription expiry. These are concrete integration gaps; a passing local unit test cannot substitute for unavailable credentials, provider onboarding or device behavior.
