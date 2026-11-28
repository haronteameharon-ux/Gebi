# Operational monitoring

The private `GET /v1/operator/readiness` endpoint requires the existing operator bearer credential and must only be reached via the private TLS management path. The public Caddy configuration blocks all operator paths. It reports aggregate queue counts and age, recent failures and push configuration; HTTP 503 indicates absent push configuration or queued work at least five minutes old. Submitted receipt polling is deliberately excluded from the stale-queue threshold. Readiness does not prove handset delivery or bank connectivity.

`failedLast24h` counts jobs by the time they entered the failed state, including late receipt failures for notifications created more than a day earlier. The additive migration preserves existing jobs. Older failed jobs with no recorded failure timestamp are excluded from this time-window count because their actual failure time is unknown.

Configure external monitoring of this endpoint, alert on repeated 503s and nonzero or rising failedLast24h, and periodically test restore and live device delivery. Do not expose operator credentials to mobile clients. Production security events are fixed-name JSON records (status and UTC time only), without phone numbers, IP addresses, account identifiers, transaction amounts or payloads. Restrict log access and configure retention at the hosting layer. These aggregate logs are not a substitute for a full audited operator identity system.

Sources: [OWASP REST security](https://cheatsheetseries.owasp.org/cheatsheets/REST_Security_Cheat_Sheet.html), [OWASP logging](https://cheatsheetseries.owasp.org/cheatsheets/Logging_Cheat_Sheet.html), [Expo push delivery](https://docs.expo.dev/push-notifications/sending-notifications/).
