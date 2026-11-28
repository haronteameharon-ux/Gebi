# Single-instance HTTPS deployment template

This template places the API behind Caddy, keeps its port off the public host, uses a persistent SQLite volume, runs the API as a non-root user, and restricts container privileges. Its YAML and embedded scripts are checked locally. **Docker/Caddy have not been run in the development workspace**, so validate this template on a staging host before customer traffic.

## Configure

Use a Linux host with current Docker/Compose, a domain pointing to it, and inbound ports 80/443 available for Caddy's HTTPS certificate flow. Use encrypted host storage and keep private backups.

From the repository root:

```bash
cp server/.env.example server/.env
cp deploy/.env.example deploy/.env
```

Set `GEBI_DOMAIN` in `deploy/.env` to your API hostname, without a scheme or path. Choose a non-overlapping private subnet/proxy IP if the supplied network conflicts with the host. The Compose template passes the exact edge-container IP to `TRUSTED_PROXY_IPS`; do not trust every address or arbitrary client forwarding headers.

Set these values in `server/.env` through your secret-management process:

- Three **distinct**, cryptographically random values of at least 32 characters: `OTP_SECRET`, `PAYMENT_WEBHOOK_SECRET`, and `OPERATOR_TOKEN`.
- Your authorized HTTPS `OTP_PROVIDER_URL` and `OTP_PROVIDER_TOKEN`.
- `EXPO_ACCESS_TOKEN` with Expo enhanced push security enabled, plus the project’s separately provisioned Android/iOS push credentials.
- An exact HTTPS `WEB_ORIGIN` only if the browser interface will access the API.

The Compose file overrides `NODE_ENV`, database path, bind address, public origin, and trusted edge IP. Missing production configuration causes startup to fail. Do not replace provider adapters with demo responses.

## Start and verify

```bash
docker compose --env-file deploy/.env -f deploy/compose.yaml config --quiet
docker compose --env-file deploy/.env -f deploy/compose.yaml up --build -d
docker compose --env-file deploy/.env -f deploy/compose.yaml ps
```

Check the public HTTPS `/health` response, certificate chain, firewall, provider delivery, and authenticated `/v1/health`. The health route is a liveness/configuration signal, not proof of successful bank integration. Do not expose port 8787 on the host. Check that public `/v1/operator/link-account` returns 404.

The Caddy configuration overwrites forwarded client IP/protocol headers. Keep Caddy as the direct public edge for this template. If adding a CDN or another proxy, explicitly redesign and test that trust boundary; do not blindly enable all forwarded headers.

## Private account provisioning

`/v1/operator/link-account` is deliberately blocked at the public proxy. Before deploying a real institution adapter, provide a **separate private authenticated TLS management path** reachable only by authorized provisioning services/operators, with audit logging and verified recipient ownership. An operator bearer token alone is not a reason to expose this management route publicly. Last-four account digits do not prove ownership.

This template does not invent an institution's account-verification workflow or a management-network identity. Complete that integration with the authorized provider.

## Operations and data

Run one API instance per SQLite database. Do not mount one SQLite file into independent replicas. Outbox rows and event sequences persist in the same database as payment records, so protect the volume throughout upgrades.

Use a consistent SQLite backup method that accounts for WAL transactions; copying only a live `.sqlite` file can lose recent records. Test encrypted backups and restoration to a separate staging instance. Define retention for payment/account records and the opaque replay hashes retained after deletion. Keep production data out of source control and test fixtures.

Monitor service liveness, disk capacity, OTP delivery failures, outbox pending/failed counts, provider errors, and reconciliation discrepancies. Do not log phone codes, session tokens, provider secrets, or raw financial messages. Alerts/monitoring integrations are operational configuration and are not provisioned by this repository.

Review/update container base images and dependencies deliberately. Pin tested image digests in the actual deployment for reproducible production releases. The `node:22-bookworm-slim` and `caddy:2` tags in this starting template are updateable tags, not immutable attestations.

Reference: [Caddy reverse proxy documentation](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy), [automatic HTTPS](https://caddyserver.com/docs/automatic-https), and the repository's [security decisions](../docs/SECURITY.md).
