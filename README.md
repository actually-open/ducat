<p align="center">
  <a href="https://ducat.tax">
    <img src="./brand/ducat-icon.svg" width="80" height="80" alt="Ducat logo" />
  </a>
</p>

<h1 align="center">Ducat</h1>

<p align="center">Accounting with a real double-entry ledger, built for people and AI agents.</p>

<p align="center">
  <a href="https://ducat.tax"><strong>Website</strong></a> ·
  <a href="#quick-start">Quick Start</a> ·
  <a href="#connect-an-agent-mcp">MCP</a> ·
  <a href="./DEPLOYMENT.md">Deploy</a> ·
  <a href="#documentation">Docs</a>
</p>

<p align="center">
  <a href="https://ducat.tax">
    <img src="./web/src/assets/landing/portal-home.webp" width="100%" alt="Ducat web dashboard showing cash balance, accounts, and transactions in review" />
  </a>
</p>

Ducat is a double-entry accounting platform with a web app, a mobile app, an MCP server, and iMessage and Telegram agents. Connect your accounts, let your agent categorize and draft entries, and approve changes from your desk or your phone.

It works with Claude, Codex, Muse, Grok Bot, Gemini, and any [MCP](#connect-an-agent-mcp) client — and syncs with Mercury, Brex, Slash, Rho, Stripe, Coinbase Business, Plaid, crypto wallets, QuickBooks, and CSV, XLSX, PDF, or OFX statements.

## What you get

- **Your own AI, or ours.** Bring your own Claude or Codex subscription over MCP, or plug in an OpenRouter API key. No token markup on the free plan.
- **A real double-entry ledger.** Money is integer minor units everywhere. Balanced entries, immutability, and period locks are enforced by Postgres triggers — not just application code.
- **Agents propose, people approve.** Agents get scoped access to read your books and draft proposals. Nothing reaches the ledger until a person approves it in the app or by text.
- **Web, phone, and messaging.** One backend powers the web app, Expo mobile app, iMessage, and Telegram. Ask about spend, text a receipt photo, or approve a batch right from chat.
- **Every account in one place.** Sync banks, cards, payment processors, and crypto wallets automatically, import history from QuickBooks, or upload any statement file.
- **Scheduled prompts.** Set up recurring cron checks for weekly cash recaps, unreviewed transactions, or monthly close reminders — delivered straight to chat.
- **Zero-config local run.** Starts on embedded Postgres (PGlite) with a seeded demo company out of the box. No external database required to try it.

## Quick start

### Docker

Run Postgres, the API, and the web app together without installing Node or pnpm:

```bash
docker compose up --build
```

Open [http://localhost:5173](http://localhost:5173) and sign in with the seeded demo company (`demo@florin.test`; password in [`server/src/demo.ts`](./server/src/demo.ts)).

### Local (Node 22+ and pnpm)

```bash
pnpm install
cp .env.example .env
```

Start the services you want in separate terminals:

| Service | Command | Address |
| --- | --- | --- |
| API & MCP server | `pnpm dev` | `http://localhost:4000` |
| Web app | `pnpm dev:web` | `http://localhost:5173` |
| Mobile app (Expo) | `pnpm dev:mobile` | iOS simulator (`i`) / Android (`a`) |
| Inngest dev server (optional) | `npx inngest-cli@latest dev -u http://localhost:4000/api/inngest` | `http://localhost:8288` |

With no `DATABASE_URL` set, the API runs on embedded Postgres (PGlite) in `./.data`, applies migrations, and seeds a demo company automatically.

### Environment variables

Everything runs locally with an empty `.env`. Add keys as you enable features:

| Variable | What it enables |
| --- | --- |
| `OPENROUTER_API_KEY` | AI categorization, Ask Ducat, messaging agents, and scheduled prompts. |
| `FLORIN_SECRET_KEY` | Encrypts bank and provider credentials at rest (required for live connections). |
| `DATABASE_URL` | External Postgres instead of embedded PGlite. |
| `SPECTRUM_PROJECT_ID` + `SPECTRUM_PROJECT_SECRET` | iMessage agent via Photon (works on `localhost`, no webhook needed). |
| `TELEGRAM_BOT_TOKEN` | Telegram bot agent (long-polling, works on `localhost`). |
| `INNGEST_DEV=1` | Durable background jobs and cron dispatch via the local Inngest dev server. |
| `TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile on web password sign-in and sign-up. |
| `TRUST_CLOUDFLARE=on` | Reads caller addresses from Cloudflare's `CF-Connecting-IP` header for the sign-in limits. Only behind Cloudflare; see [limits and caller addresses](./DEPLOYMENT.md#4-authentication-passkeys--bot-protection). |

See [`.env.example`](./.env.example) and [`DEPLOYMENT.md`](./DEPLOYMENT.md) for the full list (OAuth, passkeys, Plaid, Stripe, Awaken, R2, Resend, KMS).

## Connect an agent (MCP)

The streamable HTTP MCP server runs at `/mcp` (`http://localhost:4000/mcp` locally).

Create a scoped API token under **Settings → Claude & agents**, then connect:

```bash
claude mcp add --transport http ducat http://localhost:4000/mcp \
  --header "Authorization: Bearer YOUR_TOKEN"
```

Ducat also implements OAuth 2.1 with dynamic client registration and PKCE, so remote clients like `claude.ai` can connect directly over HTTPS and pick company and scopes on the consent screen.

## Development

### Workspace

| Path | Description |
| --- | --- |
| [`server`](./server) | Express REST API, MCP server, OAuth 2.1, messaging agents, bank/crypto adapters, AI assistant. |
| [`web`](./web) | React + Vite web application. |
| [`mobile`](./mobile) | React Native (Expo) mobile application. |
| [`packages/core`](./packages/core) | Double-entry ledger, TypeORM migrations, Postgres triggers, categorization, reports, and agent tools. |
| [`packages/shared`](./packages/shared) | Typed API client and generated types shared across web and mobile. |

### Commands

| Command | What it does |
| --- | --- |
| `pnpm dev` / `pnpm dev:web` / `pnpm dev:mobile` | Start API, web, or mobile dev servers. |
| `pnpm dev:docker` | Start Postgres, API, and web via Docker Compose. |
| `pnpm migrate` / `pnpm migrate:status` / `pnpm migrate:revert` | Manage Postgres schema migrations. |
| `pnpm sync-types` | Regenerate `packages/shared/src/types.ts` from `packages/core`. |
| `pnpm typecheck` | Typecheck all packages. |
| `pnpm test` | Run the test suite. |

## Documentation

- [Deployment guide](./DEPLOYMENT.md) — Production Docker, Render, environment variables, and third-party API keys
- [Crypto ledger](./docs/crypto-ledger.md) — Multi-chain wallet sync and valuation via Awaken
- [QuickBooks import](./docs/quickbooks-import.md) — Migrating historical books from QuickBooks
- [KMS & encryption](./docs/kms.md) — Credential encryption with AWS KMS
- [Environment reference](./.env.example) — All supported configuration flags
