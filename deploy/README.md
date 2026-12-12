# Deploy the message-based Gebi service

This is a single-instance Node/SQLite API behind Caddy HTTPS. It keeps the API port private, uses a persistent data volume, and runs the API without root privileges. **Docker/Caddy have not been exercised on a staging host in this revision.** Validate the template and actual integrations before customer traffic. The web bundle is hosted separately; the Android app connects to the public API.

## Prepare configuration

Use a Linux host with Docker/Compose, an API domain pointing to the host, inbound ports 80/443, encrypted storage and private backups. From the repository root:

```bash
cp server/.env.example server/.env
cp deploy/.env.example deploy/.env
mkdir -p server/private
cp server/service-config.example.json server/private/service-config.json
```

Set `GEBI_DOMAIN` in `deploy/.env` to the API hostname without a scheme or path. Select a nonconflicting private subnet and exact Caddy container IP. Compose overrides production mode, message-service mode, the database path, listening address, public API origin and trusted proxy address.

Configure `server/.env` with three independent random secrets of at least 32 characters: `OTP_SECRET`, `OPERATOR_TOKEN`, and `TRIAL_IDENTITY_SECRET`. Preserve the trial-identity secret across deployments. Configure an authorized HTTPS SMS adapter with `OTP_PROVIDER_URL` and `OTP_PROVIDER_TOKEN`. Set `WEB_ORIGIN` to the exact HTTPS web app origin if using the browser interface.

Generate an RSA entitlement signing key of at least 2048 bits through your operator key-management process. Place the private key at `server/private/entitlement-private.pem`. The matching public key goes in the Android build variable `GEBI_ENTITLEMENT_PUBLIC_KEY`. This key is separate from the telebirr merchant signing key. Set permissions so the container's non-root `node` user can read the mounted files without making private keys public.

Compose mounts `server/private` read-only at `/run/gebi`, and selects `/run/gebi/service-config.json` and `/run/gebi/entitlement-private.pem`. The directory must already exist; it is excluded from Git and Docker image builds. Do not bake credentials into an image.

The sample service configuration supplies the requested 15-day trial and ETB20/calendar-month plan, CBE and telebirr names, and **no active message patterns**. Add reviewed rules from redacted real incoming messages as documented in [Integration](../docs/INTEGRATION.md). Add operator support and legal links. Empty rules leave detection and subscription checkout unavailable.

## Activate direct telebirr payments

Obtain the approved merchant application credentials and platform verification key from Ethio telecom. Configure every `TELEBIRR_*` setting listed in `server/.env.example`, including the correct sandbox or production API and hosted checkout addresses. Keep sandbox and production environments separate.

For mounted keys, for example:

```dotenv
TELEBIRR_MERCHANT_PRIVATE_KEY_FILE=/run/gebi/telebirr-merchant-private.pem
TELEBIRR_PLATFORM_PUBLIC_KEY_FILE=/run/gebi/telebirr-platform-public.pem
```

Place those actual provisioned files in `server/private`. Register the exact HTTPS callback ending in `/v1/webhooks/billing` with the merchant service. Use `GEBI_DISTRIBUTION_CHANNEL=direct` for the direct APK release. Live payment capture requires merchant acceptance testing; a successful development build does not activate payments. See [Research](../docs/RESEARCH_SAAS.md) for the official contract sources.

## Start and verify

```bash
docker compose --env-file deploy/.env -f deploy/compose.yaml config --quiet
docker compose --env-file deploy/.env -f deploy/compose.yaml up --build -d
docker compose --env-file deploy/.env -f deploy/compose.yaml ps
```

Verify public HTTPS `/health`, `/v1/app-config`, OTP delivery, authenticated `/v1/me`, signed device configuration and telebirr sandbox payment verification. `/health` is liveness, not proof of phone monitoring or successful payments. Keep port 8787 private. Public `/v1/operator/*` must return 404; message mode rejects old bank-account provisioning routes independently.

Caddy overwrites the forwarded client address and protocol. If adding a CDN or another proxy, redesign and test the trust boundary; do not trust arbitrary forwarded headers.

## Operate safely

Run one API process per SQLite database. Use a SQLite-aware backup that includes committed WAL state, and test restoration. Preserve subscription/trial records, invoice snapshots and the trial-identity secret. The database is not encrypted by this application; use encrypted disks/backups with restricted access. Local parsed phone history stays on each device and is not a server backup.

Monitor disk capacity, API/OTP errors, signed configuration readiness, payment verification failures, stale pending checkouts and backups. Logs must exclude codes, tokens, raw financial messages and provider secrets. The legacy push-readiness endpoint is not message-monitoring health; [Operations](../docs/OPERATIONS.md) explains the actual boundaries.

Review container updates and pin tested image digests in the deployment. The `node:22-bookworm-slim` and `caddy:2` template tags are not immutable release attestations.
