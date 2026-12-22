# Deploying Ducat

This guide covers running Ducat in production using **Docker** or **Render**, every environment variable the server accepts, and the third-party services you need API keys for.

For local development (embedded PGlite database, hot reload, demo seed data), see [README.md](README.md).

---

## Architecture overview

Ducat is a Node.js (22+, recommended 24) application backed by **PostgreSQL** (16+, tested on Postgres 17 and PlanetScale Postgres). It does **not** require Redis — live updates and sync coordination run through Postgres.

You can deploy it in either of two topologies:

| Topology | How it runs | When to use |
| --- | --- | --- |
| **Single service** (default in [Dockerfile](Dockerfile) & [compose.prod.yaml](compose.prod.yaml)) | One Node process (`pnpm --filter @florin/server start`) serves the API (`/api`, `/mcp`, `/oauth`, `/webhooks`, `/health`) **and** the built web app (`web/dist`) on a single origin. | Self-hosting with Docker, VPS, Fly.io, Railway, ECS, or any single-container host. |
| **Two-service split** (default in [render.yaml](render.yaml)) | `ducat-api` runs `pnpm --filter @florin/server start`; `ducat-web` runs `pnpm --filter @florin/server web`, serves `web/dist`, and proxies `/api` to `ducat-api` over a private network. | Platforms like Render where you want the stateless web proxy scaled or deployed independently of the API. |

> **HTTPS is required in production.** Session cookies, WebAuthn passkeys/security keys, Sign in with Apple, OAuth 2.1 (Claude MCP), and provider webhooks all require HTTPS. Terminate TLS at a reverse proxy (Caddy, nginx, Cloudflare Tunnel) or your cloud load balancer.

---

## Docker deployment

Two Docker setups live in this repository:

- **Production:** [Dockerfile](Dockerfile) + [compose.prod.yaml](compose.prod.yaml) — multi-stage build, compiles `web/dist`, installs production dependencies only, includes `ffmpeg` for iMessage audio/HEIC conversion, runs as non-root `node`, exposes `/health` healthcheck, and uses a 120s graceful shutdown window so in-flight iMessage replies finish draining.
- **Local development:** [Dockerfile.dev](Dockerfile.dev) + [compose.yaml](compose.yaml) — mounts source code for hot reload (`pnpm dev:docker`). Do not use in production.

### Option A: Single-host Docker Compose (bundled Postgres)

1. **Create your `.env` file** from the template:
   ```bash
   cp .env.example .env
   ```

2. **Set the required production values in `.env`:**
   ```dotenv
   # Postgres credentials used by compose.prod.yaml
   POSTGRES_USER=ducat
   POSTGRES_PASSWORD=<strong-random-password>
   POSTGRES_DB=ducat

   # Public HTTPS URLs (behind your reverse proxy)
   PUBLIC_API_URL=https://app.yourdomain.com
   PUBLIC_WEB_URL=https://app.yourdomain.com

   # 32+ random bytes for encrypting credentials and file keys at rest
   # Generate: node -e "console.log(require('crypto').randomBytes(32).toString('base64'))"
   FLORIN_SECRET_KEY=<generated-base64-key>
   ```
   Add any optional third-party keys you want enabled (see [Environment variables](#environment-variables) and [Third-party services & API keys](#third-party-services--api-keys)).

3. **Build, run migrations, and start:**
   ```bash
   docker compose -f compose.prod.yaml up -d --build
   ```
   This starts Postgres (`db`), runs TypeORM migrations via the one-shot `migrate` service, and starts `app` on `127.0.0.1:4000` (configurable via `APP_BIND_HOST` and `APP_PORT`).

4. **Put HTTPS in front of `127.0.0.1:4000`:**
   Point your reverse proxy (e.g. Caddy or nginx) at `http://127.0.0.1:4000` and preserve `Host`, `X-Forwarded-For`, and `X-Forwarded-Proto`.

5. **Verify startup:**
   ```bash
   curl -f http://127.0.0.1:4000/health
   # {"ok":true}
   docker compose -f compose.prod.yaml logs app
   ```
   Check the startup banner in the logs — it prints which features are active (database, model, billing, R2, KMS, Inngest, Photon, Telegram, OAuth, passkey RP ID, and web app).

6. **Upgrading to a new release:**
   ```bash
   git pull
   docker compose -f compose.prod.yaml up -d --build
   ```
   The `migrate` service runs automatically before `app` restarts.

### Option B: Standalone Docker image with external Postgres

Use this when deploying to Fly.io, Railway, AWS ECS/Fargate, Google Cloud Run, Kubernetes, or any host with a managed Postgres database (PlanetScale Postgres, RDS, Neon, Supabase).

1. **Build and push the image:**
   ```bash
   docker build -t ghcr.io/<org>/ducat:latest .
   docker push ghcr.io/<org>/ducat:latest
   ```

2. **Run database migrations before starting the new version:**
   If your Postgres host uses PgBouncer (such as PlanetScale Postgres), point `MIGRATIONS_DATABASE_URL` at the **direct port (5432)** and `DATABASE_URL` at the **pooled port (6432)**:
   ```bash
   docker run --rm --env-file .env ghcr.io/<org>/ducat:latest pnpm migrate
   ```

3. **Start the server:**
   ```bash
   docker run -d \
     --name ducat \
     --restart unless-stopped \
     --stop-timeout 120 \
     -p 4000:4000 \
     --env-file .env \
     -e NODE_ENV=production \
     ghcr.io/<org>/ducat:latest
   ```
   - `--stop-timeout 120` matches `DRAIN_MS` (100s) in `server/src/photon.ts` so in-flight iMessage answers finish before the container exits.
   - Configure your orchestrator's health check against `GET /health` (returns HTTP 200 `{"ok":true}` after verifying `SELECT 1` against Postgres).

### Option C: Two-service split in Docker (`api` + `web`)

The same image can run the web host separately so the web tier holds no secrets and never connects to Postgres:

- **API container:** default `CMD` (`pnpm --filter @florin/server start`), listening on `PORT` (default `4000`), with all database and third-party secrets.
- **Web container:** override command to `pnpm --filter @florin/server web`, listening on `FLORIN_WEB_PORT` (or `PORT` when `NODE_ENV=production`, default `4173`), with only:
  ```dotenv
  NODE_ENV=production
  FLORIN_API_URL=http://api:4000
  ```

---

## Render deployment

[render.yaml](render.yaml) defines a production two-service Render Blueprint (`ducat-api` and `ducat-web`) linked over Render's private network:

1. Push the repository to GitHub.
2. In Render, choose **New → Blueprint** and select the repository.
3. Provide the required environment variables when prompted (`DATABASE_URL`, `MIGRATIONS_DATABASE_URL`, `OPENROUTER_API_KEY`; Render auto-generates `FLORIN_SECRET_KEY`).
4. Keep both services in the **same region** and on a **paid plan** (free instances sleep, cannot use the private network, and skip `preDeployCommand: pnpm migrate`).
5. Once custom domains are attached, set `PUBLIC_WEB_URL`, `PUBLIC_API_URL`, `PUBLIC_SHORT_URL`, and `PUBLIC_MCP_URL` accordingly.

For PlanetScale Postgres:
- Use the **PgBouncer port (`6432`)** for `DATABASE_URL` (`?sslmode=verify-full`).
- Use the **direct port (`5432`)** for `MIGRATIONS_DATABASE_URL` (`?sslmode=verify-full`).
- PlanetScale's strict mode can stay on; no statement runs an `UPDATE` or `DELETE` without a `WHERE`.

---

## Production startup guardrails

When `NODE_ENV=production`, the server enforces several safety checks at boot:

- **Refuses to start** if `INNGEST_DEV` is set (would disable `/api/inngest` signature verification).
- **Refuses to start** if `STRIPE_BILLING_SECRET_KEY` is set without `STRIPE_BILLING_WEBHOOK_SECRET`.
- **Refuses to start** on Render if `NODE_ENV !== 'production'`.
- **Refuses to store credentials** without `FLORIN_SECRET_KEY` (or AWS KMS).
- **Refuses to start** if AWS KMS is configured (`KMS_*`) but unreachable or unauthorized.
- **Disables** the demo bank provider, automatic demo seeding, disk file uploads (requires Cloudflare R2), and console email fallback (requires Resend).

---

## Environment variables

All environment variables read by the application are listed below. Copy [.env.example](.env.example) as a starting point.

### 1. Core server, database & URLs

| Variable | Required in prod | Default | Description |
| --- | --- | --- | --- |
| `NODE_ENV` | **Yes** | — | Set to `production` in production. Controls security headers, cookie flags, and startup guardrails. |
| `PORT` | No | `4000` | Port the API server listens on (and `ducat-web` on hosted platforms when `FLORIN_WEB_PORT` is unset). |
| `DATABASE_URL` | **Yes** | Embedded PGlite | PostgreSQL connection string. Use PgBouncer port `6432` on PlanetScale. Without it, falls back to local PGlite (not suitable for production). |
| `MIGRATIONS_DATABASE_URL` | Recommended | `DATABASE_URL` | Direct PostgreSQL connection string (port `5432`) used by `pnpm migrate` so DDL does not go through a pooler. |
| `PUBLIC_API_URL` | **Yes** | `RENDER_EXTERNAL_URL` or `http://localhost:4000` | Public HTTPS base URL of the API (used for webhooks, mobile OAuth callbacks, and MCP fallback). |
| `PUBLIC_WEB_URL` | **Yes** | `RENDER_EXTERNAL_URL` or `http://localhost:5173` | Public HTTPS base URL of the web app (used for OAuth callbacks, emails, links in texts, and default Passkey RP ID). |
| `PUBLIC_SHORT_URL` | No | `PUBLIC_WEB_URL` | Base URL for short links sent in texts (e.g. `https://ducat.tax` → `ducat.tax/go/<slug>`). Host must route `/go` to the app. |
| `PUBLIC_MCP_URL` | No | `<PUBLIC_API_URL>/mcp` | Public URL advertised to MCP clients (e.g. `https://mcp.books.ducat.tax/mcp`). |
| `FLORIN_API_URL` | Split mode only | `http://localhost:4000` | Upstream API URL used by the standalone web proxy (`pnpm --filter @florin/server web`). |
| `FLORIN_WEB_PORT` | No | `4173` (or `PORT` in prod) | Port for the standalone web proxy service. |
| `OUTBOUND_IPS` | No | `74.220.48.0/24,74.220.56.0/24` | Comma-separated static outbound IPs/CIDRs shown in Settings to customers whose bank API keys support IP allowlisting. |
| `FLORIN_SYNC_INTERVAL_MS` | No | `21600000` (6h) | Polling interval in ms for bank connections when Inngest/webhooks are not used. |
| `FLORIN_DATA_DIR` | No (dev only) | `./.data/pglite` | Directory for embedded PGlite database when `DATABASE_URL` is unset. |
| `FLORIN_SEED_DEMO` | No (dev only) | enabled in dev | Set to `off` to skip seeding the demo company on a fresh local database (never seeds in production). |

### 2. Encryption & AWS KMS

| Variable | Required in prod | Default | Description |
| --- | --- | --- | --- |
| `FLORIN_SECRET_KEY` | **Yes** (unless KMS is fully migrated) | — | 32+ random bytes (base64). Encrypts bank/processor credentials, AI keys, authenticator secrets, and (unless `FILES_MASTER_KEY` is set) wraps file keys. **Never lose or change without migrating.** |
| `FILES_MASTER_KEY` | No | Derived from `FLORIN_SECRET_KEY` | Dedicated master key for wrapping per-file AES-256-GCM keys when not using KMS. |
| `FILES_MASTER_KEYS_PREVIOUS` | No | — | Comma-separated old `FILES_MASTER_KEY` values for zero-downtime key rotation (server rewraps on startup). |
| `AWS_REGION` | If using KMS | `AWS_DEFAULT_REGION` | AWS region hosting your KMS keys (e.g. `us-west-2`). |
| `KMS_FILES_KEY_ID` | If using KMS | `KMS_KEY_ID` | KMS key ARN or alias (e.g. `alias/ducat-files`) for wrapping per-file encryption keys. See [docs/kms.md](docs/kms.md). |
| `KMS_SECRETS_KEY_ID` | If using KMS | `KMS_KEY_ID` | KMS key ARN or alias (e.g. `alias/ducat-secrets`) for wrapping the database secrets key. |
| `KMS_KEY_ID` | No | — | Fallback KMS key ARN/alias if using one key for both files and secrets. |
| `AWS_ROLE_ARN` | If using KMS OIDC | — | IAM Role ARN assumed via web identity (OIDC) without static AWS credentials. |
| `AWS_WEB_IDENTITY_TOKEN_FILE` | If using KMS OIDC | — | Path to the OIDC JWT file written by your host (standard AWS SDK env var). |
| `AWS_WEB_IDENTITY_TOKEN` | If using KMS OIDC | — | Raw OIDC JWT string (alternative to `AWS_WEB_IDENTITY_TOKEN_FILE`). |

### 3. AI models & merchant search

| Variable | Required in prod | Default | Description |
| --- | --- | --- | --- |
| `OPENROUTER_API_KEY` | Recommended | — | Server-wide OpenRouter API key powering AI categorization, Ask Ducat, file auto-parsing, scheduled prompts, and messaging agents. Without it, only companies bringing their own AI key get AI features. |
| `FLORIN_MODEL` | No | `anthropic/claude-opus-5.5` | Default OpenRouter model slug. |
| `EXA_API_KEY` | No | — | Exa web search API key used by the categorizer to identify unknown merchants and locate vendor websites/logos. |

### 4. Authentication, passkeys & bot protection

| Variable | Required in prod | Default | Description |
| --- | --- | --- | --- |
| `GOOGLE_CLIENT_ID` | No | — | Google OAuth 2.0 Web Application client ID. |
| `GOOGLE_CLIENT_SECRET` | No | — | Google OAuth 2.0 Web Application client secret. |
| `APPLE_CLIENT_ID` | No | — | Apple Services ID with Sign in with Apple enabled. |
| `APPLE_TEAM_ID` | No | — | 10-character Apple Developer Team ID. |
| `APPLE_KEY_ID` | No | — | Key ID for your Sign in with Apple `.p8` key. |
| `APPLE_PRIVATE_KEY` | No | — | Contents of the Apple `.p8` private key, with newlines encoded as `\n`. |
| `PASSKEY_RP_ID` | No | Hostname of `PUBLIC_WEB_URL` | WebAuthn Relying Party ID. Set to a registrable parent domain (e.g. `ducat.tax`) **before** users register passkeys if you may move subdomains later. |
| `TURNSTILE_SITE_KEY` | Recommended | Test keys in dev, off in prod | Cloudflare Turnstile site key for web password sign-in/sign-up bot protection. |
| `TURNSTILE_SECRET_KEY` | Recommended | Test keys in dev, off in prod | Cloudflare Turnstile secret key (both site and secret keys must be set together). |
| `TURNSTILE` | No (dev only) | — | Set to `off` to disable Turnstile in local development. |
| `TRUST_CLOUDFLARE` | No | Off | Set to `on` to take each caller's address from Cloudflare's `CF-Connecting-IP` header instead of `X-Forwarded-For`. Only where every request reaches the API through Cloudflare. |

**Limits on sign-in and sign-up.** Password sign-in and sign-up are limited per caller address: 20 attempts a minute, and per day 10 new accounts and 100 sign-in attempts. Sign-in is also limited to 10 attempts per email address every 15 minutes. With Turnstile set up, a request with no Turnstile token and no browser headers (the phone app, or a script) is allowed only 3 new accounts and 20 sign-in attempts per address per day. The counts are kept in the API's memory, so a restart clears them.

**Caller addresses.** The limits and Turnstile depend on the API knowing each caller's address. In production it takes the last entry of `X-Forwarded-For`, which behind some proxies is the proxy's own address, shared by many callers. With `TRUST_CLOUDFLARE=on` the API uses `CF-Connecting-IP` whenever a request carries a valid one, and falls back to `X-Forwarded-For` when it does not. The header is not signed, so there is no key to set: it can be trusted only because Cloudflare overwrites whatever a caller sends. Where the API can be reached without passing through Cloudflare, a caller could write the header and pick its own address, so leave it off there. When a daily limit is reached the API logs the address it counted, which shows whether the addresses are real callers.

### 5. Email (Resend)

| Variable | Required in prod | Default | Description |
| --- | --- | --- | --- |
| `RESEND_API_KEY` | **Recommended / Required for email verification** | Console log in dev, off in prod | Resend API key for sending email verification links (required for password accounts to verify email and accept company invitations). |
| `EMAIL_FROM` | No | `Ducat <hello@ducat.tax>` | Sender address on a domain verified in Resend. |

### 6. File storage (Cloudflare R2)

All four values (`R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, and either `R2_ACCOUNT_ID` or `R2_ENDPOINT`) must be set in production for receipt, invoice, logo, and avatar uploads to work.

| Variable | Required in prod | Alias(es) | Description |
| --- | --- | --- | --- |
| `R2_ACCESS_KEY_ID` | **Yes** (for uploads) | — | Cloudflare R2 API token Access Key ID (Object Read & Write). |
| `R2_SECRET_ACCESS_KEY` | **Yes** (for uploads) | `R2_SECRET_KEY` | Cloudflare R2 API token Secret Access Key. |
| `R2_BUCKET` | **Yes** (for uploads) | `R2_BUCKET_NAME` | Name of the private R2 bucket. |
| `R2_ACCOUNT_ID` | **Yes** (unless `R2_ENDPOINT` is set) | `CLOUDFLARE_ACCOUNT_ID` | Cloudflare Account ID. |
| `R2_ENDPOINT` | Alternative to `R2_ACCOUNT_ID` | `R2_S3_ENDPOINT` | Full S3-compatible endpoint URL (`https://<account-id>.r2.cloudflarestorage.com`). |

### 7. Billing & plans (Stripe)

| Variable | Required in prod | Default | Description |
| --- | --- | --- | --- |
| `STRIPE_BILLING_SECRET_KEY` | No | — | Secret key for **Ducat's own** Stripe account (subscriptions for Pro / Verified). Once set, plan limits are enforced. |
| `STRIPE_BILLING_WEBHOOK_SECRET` | **Yes** if billing key is set | — | Signing secret for `<PUBLIC_API_URL>/webhooks/billing` (generated by `pnpm stripe:setup`). |

### 8. Background jobs & cron (Inngest)

| Variable | Required in prod | Default | Description |
| --- | --- | --- | --- |
| `INNGEST_EVENT_KEY` | Recommended | — | Inngest Production event key for durable bank syncs, retries, website research, and 15-minute cron schedules. Without Inngest, jobs run inline in the API process. |
| `INNGEST_SIGNING_KEY` | Recommended | — | Inngest Production signing key to verify requests to `<PUBLIC_API_URL>/api/inngest`. |
| `INNGEST_DEV` | **Never in prod** | — | Local dev only (`1` or dev server URL). Server refuses to start if set with `NODE_ENV=production`. |

### 9. Messaging channels (iMessage & Telegram)

| Variable | Required in prod | Default | Description |
| --- | --- | --- | --- |
| `SPECTRUM_PROJECT_ID` | No | — | Photon Stable (Spectrum) project ID for iMessage. **Use a separate project per environment.** |
| `SPECTRUM_PROJECT_SECRET` | No | — | Photon Stable (Spectrum) project secret. |
| `SPECTRUM_LINE_NUMBER` | No | — | Dedicated phone number shown in Settings (Photon Business plan only). |
| `FFMPEG_PATH` | No | `ffmpeg` on `PATH` | Path to `ffmpeg` binary for converting iPhone CAF voice notes and HEIC photos (preinstalled in [Dockerfile](Dockerfile)). |
| `TELEGRAM_BOT_TOKEN` | No | — | Bot token from `@BotFather` for the Telegram agent. **Use a separate bot per environment.** |
| `TELEGRAM_BOT_USERNAME` | No | Fetched from Telegram | Fallback bot username (without `@`) if Telegram cannot be reached at boot. |

### 10. Financial feeds, crypto wallets & QuickBooks

| Variable | Required in prod | Default | Description |
| --- | --- | --- | --- |
| `PLAID_CLIENT_ID` | No | — | Plaid client ID for connecting thousands of banks and cards. |
| `PLAID_SECRET` | No | — | Plaid secret for the chosen environment. |
| `PLAID_ENV` | No | `sandbox` | Set to `production` when using Plaid production credentials. |
| `AWAKEN_CLIENT_ID` | No | — | Awaken embedded API partner client ID for crypto wallets (requires Full API access). |
| `AWAKEN_SECRET_KEY` | No | — | Awaken embedded API partner secret key. |
| `AWAKEN_API_URL` | No | `https://api.awaken.tax` | Override Awaken API base URL (e.g. staging/local). |
| `QUICKBOOKS_CLIENT_ID` | No | — | Intuit QuickBooks Online OAuth client ID (for QBO historical imports). |
| `QUICKBOOKS_CLIENT_SECRET` | No | — | Intuit QuickBooks Online OAuth client secret. |
| `QUICKBOOKS_ENV` | No | `sandbox` | Set to `production` when using Intuit production credentials. |
| `STRIPE_WEBHOOK_SECRET` | No | — | Signing secret(s) (comma-separated) for customer bank-feed webhooks at `<PUBLIC_API_URL>/webhooks/stripe`. Distinct from `STRIPE_BILLING_WEBHOOK_SECRET`. |
| `MERCURY_WEBHOOK_SECRET` | No | — | Signing secret(s) (comma-separated) for instant sync webhooks at `<PUBLIC_API_URL>/webhooks/mercury`. |

### 11. Internal team notifications (Slack)

| Variable | Required in prod | Default | Description |
| --- | --- | --- | --- |
| `SLACK_BOT_TOKEN` | No | — | Slack bot token (`xoxb-...`) with `chat:write` scope, invited to the target channels. |
| `SLACK_MIGRATIONS_CHANNEL` | No | `logs-migrations` | Channel name or ID notified when a customer requests a done-for-you QuickBooks migration. |
| `SLACK_USERS_CHANNEL` | No | `logs-users` | Channel name or ID notified on every new user signup. |

### 12. Mobile app (Expo build-time)

| Variable | Required | Default | Description |
| --- | --- | --- | --- |
| `EXPO_PUBLIC_API_URL` | For prod builds | `http://localhost:4000` | Public HTTPS API URL baked into the iOS/Android app bundle. |
| `EXPO_PUBLIC_WEB_URL` | For prod builds | `http://localhost:5173` | Public HTTPS web URL used by mobile browser handoff flows (passkeys, security keys). |

---

## Third-party services & API keys

### Operator-managed services (you obtain API keys)

These are the third-party platforms Ducat integrates with at the server level. Only **PostgreSQL** is strictly required to boot; enable the rest based on the features you want live.

| Service | Purpose | Required? | Env vars | Where to get credentials / callbacks |
| --- | --- | --- | --- | --- |
| **PostgreSQL** (e.g. [PlanetScale Postgres](https://planetscale.com), RDS, Neon, or bundled Docker Postgres) | Primary double-entry ledger database (triggers & constraints) | **Required** | `DATABASE_URL`, `MIGRATIONS_DATABASE_URL` | Use PgBouncer port `6432` for `DATABASE_URL` and direct port `5432` for `MIGRATIONS_DATABASE_URL`. |
| **OpenRouter** ([openrouter.ai](https://openrouter.ai/settings/keys)) | AI categorization, Ask Ducat chat, file auto-parsing, scheduled cron prompts, messaging agents, voice transcription | Recommended | `OPENROUTER_API_KEY`, `FLORIN_MODEL` | Create an API key at `openrouter.ai/settings/keys`. |
| **Cloudflare R2** ([dash.cloudflare.com](https://dash.cloudflare.com)) | Encrypted storage for receipts, invoices, vendor logos, profile pictures | Required for uploads | `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY`, `R2_BUCKET`, `R2_ACCOUNT_ID` | Create a private R2 bucket and an API token with **Object Read & Write** scoped to that bucket. |
| **Resend** ([resend.com](https://resend.com)) | Email verification links for password accounts and company invitations | Required for email auth | `RESEND_API_KEY`, `EMAIL_FROM` | Verify your sending domain in Resend and create a sending API key. |
| **AWS KMS** ([aws.amazon.com/kms](https://aws.amazon.com/kms/)) | Envelope encryption key wrapping without static master keys on the server | Optional (recommended) | `AWS_REGION`, `AWS_ROLE_ARN`, `KMS_FILES_KEY_ID`, `KMS_SECRETS_KEY_ID`, `AWS_WEB_IDENTITY_TOKEN_FILE` | Create `alias/ducat-files` and `alias/ducat-secrets` symmetric keys and an OIDC IAM role. See [docs/kms.md](docs/kms.md). |
| **Inngest** ([app.inngest.com](https://app.inngest.com)) | Durable background jobs, retries, bank syncs, 15-minute cron schedule dispatch | Recommended | `INNGEST_EVENT_KEY`, `INNGEST_SIGNING_KEY` | Copy keys from Settings → Keys, then sync app at `<PUBLIC_API_URL>/api/inngest`. |
| **Stripe (Billing)** ([dashboard.stripe.com](https://dashboard.stripe.com)) | Pro ($50/mo) and Verified ($250/mo) customer subscriptions | Optional | `STRIPE_BILLING_SECRET_KEY`, `STRIPE_BILLING_WEBHOOK_SECRET` | Set `STRIPE_BILLING_SECRET_KEY` and run `pnpm stripe:setup` to create products, portal, and webhook at `<PUBLIC_API_URL>/webhooks/billing`. |
| **Plaid** ([dashboard.plaid.com](https://dashboard.plaid.com)) | Bank and credit card feeds for thousands of financial institutions | Optional | `PLAID_CLIENT_ID`, `PLAID_SECRET`, `PLAID_ENV` | Request Production access in Plaid Dashboard; webhooks auto-register to `<PUBLIC_API_URL>/webhooks/plaid`. |
| **Awaken** ([awaken.tax/embedded](https://awaken.tax/embedded)) | Crypto wallet history, USD valuation, cost basis, and holdings across 10 chains (ETH, Base, Arbitrum, Polygon, BNB, Optimism, Hyperliquid, Avalanche, Tempo, Solana) | Optional | `AWAKEN_CLIENT_ID`, `AWAKEN_SECRET_KEY` | Obtain partner credentials from Awaken with **Full API access** enabled. |
| **Intuit QuickBooks Online** ([developer.intuit.com](https://developer.intuit.com)) | OAuth import of historical QuickBooks Online books | Optional | `QUICKBOOKS_CLIENT_ID`, `QUICKBOOKS_CLIENT_SECRET`, `QUICKBOOKS_ENV` | Create an Intuit app and register redirect URI `<PUBLIC_WEB_URL>/api/quickbooks/callback`. |
| **Exa** ([exa.ai](https://exa.ai)) | Web search to identify unknown merchants and fetch vendor websites/logos | Optional | `EXA_API_KEY` | Create an API key in the Exa dashboard. |
| **Google Cloud** ([console.cloud.google.com](https://console.cloud.google.com)) | Sign in with Google (web & mobile) | Optional | `GOOGLE_CLIENT_ID`, `GOOGLE_CLIENT_SECRET` | Create an OAuth 2.0 Web Application client with redirect URIs `<PUBLIC_WEB_URL>/api/auth/google/callback` and `<PUBLIC_API_URL>/api/auth/google/callback`. |
| **Apple Developer** ([developer.apple.com](https://developer.apple.com)) | Sign in with Apple (web & mobile) | Optional | `APPLE_CLIENT_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID`, `APPLE_PRIVATE_KEY` | Create a Services ID + Sign in with Apple `.p8` key with HTTPS return URLs `<PUBLIC_WEB_URL>/api/auth/apple/callback` and `<PUBLIC_API_URL>/api/auth/apple/callback`. |
| **Cloudflare Turnstile** ([dash.cloudflare.com](https://dash.cloudflare.com)) | Bot protection on web password sign-in & sign-up | Recommended | `TURNSTILE_SITE_KEY`, `TURNSTILE_SECRET_KEY` | Create a Turnstile widget and add your `PUBLIC_WEB_URL` hostname. |
| **Photon Stable (Spectrum)** ([app.photon.codes](https://app.photon.codes)) | iMessage AI agent, receipt photo matching, voice notes, and alerts | Optional | `SPECTRUM_PROJECT_ID`, `SPECTRUM_PROJECT_SECRET`, `SPECTRUM_LINE_NUMBER` | Create one Photon project per environment (no webhook needed; server holds a persistent connection). |
| **Telegram** (`@BotFather`) | Telegram AI agent and scheduled prompt delivery | Optional | `TELEGRAM_BOT_TOKEN`, `TELEGRAM_BOT_USERNAME` | Message `@BotFather` (`/newbot`); use one bot per environment (uses long-polling, no webhook needed). |
| **Slack** ([api.slack.com/apps](https://api.slack.com/apps)) | Internal notifications for new user signups and QuickBooks migration requests | Optional | `SLACK_BOT_TOKEN`, `SLACK_MIGRATIONS_CHANNEL`, `SLACK_USERS_CHANNEL` | Create a Slack app with `chat:write` bot scope and invite the bot to your log channels. |
| **Stripe / Mercury Webhooks** | Instant bank/processor sync triggers (otherwise polled every 6 hours) | Optional | `STRIPE_WEBHOOK_SECRET`, `MERCURY_WEBHOOK_SECRET` | Register `<PUBLIC_API_URL>/webhooks/stripe` and `<PUBLIC_API_URL>/webhooks/mercury`. |

### Customer-provided (per-company) integrations — no operator key needed

Customers connect these directly in **Settings → Connections** or **Settings → AI** using their own credentials (encrypted at rest via `FLORIN_SECRET_KEY` / AWS KMS):

- **Banks & cards:** Mercury, Meow, Slash, Rho, Brex, Ramp, Stripe Treasury
- **Payment processors & commerce:** Stripe, Shopify, Whop, Coinbase Business
- **Bring-your-own AI key (BYOK):** OpenRouter, Anthropic, OpenAI (including OpenAI audio transcription for voice notes)
- **File imports:** CSV, XLSX, PDF, and OFX uploads work without any third-party banking credentials

---

## Post-deploy checklist

1. **Verify `/health`:** Confirm `GET https://<your-domain>/health` returns `{"ok":true}`.
2. **Sync Inngest (if enabled):** In the Inngest dashboard, sync `<PUBLIC_API_URL>/api/inngest`.
3. **Initialize Stripe billing (if enabled):** Run `pnpm stripe:setup` once against your live Stripe key and save the printed `STRIPE_BILLING_WEBHOOK_SECRET`.
4. **Promote a staff/superuser account (optional):**
   ```bash
   docker compose -f compose.prod.yaml exec app pnpm superuser <email>
   # or locally/on Render shell: pnpm superuser <email>
   ```
5. **Confirm Passkey domain:** Double-check `PUBLIC_WEB_URL` / `PASSKEY_RP_ID` before users register passkeys or security keys, since WebAuthn credentials are permanently bound to that domain.
6. **Backups & key safety:** Enable automated backups on Postgres and back up `FLORIN_SECRET_KEY` (or keep a long deletion window on AWS KMS keys). Losing the encryption key makes stored credentials and R2 files unrecoverable.
