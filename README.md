<p align="center">
  <a href="https://ducat.tax">
    <img src="./brand/ducat-icon.svg" width="80" height="80" alt="Ducat logo" />
  </a>
</p>

<h1 align="center">Ducat</h1>

<p align="center">Double-entry accounting built for people and AI agents.</p>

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

Ducat is a double-entry accounting system built for people and AI agents to work the books together. At its center is a strict general ledger in Postgres, surfaced through a web application, an Expo mobile app, a Model Context Protocol (MCP) server, and a conversational accountant on iMessage and Telegram.

The system rests on a straightforward division of labor: software and agents handle ingestion, categorization, merchant research, and drafting, while people keep final authority over what reaches the books. Ducat works with Claude, Codex, Muse, Grok Bot, Gemini, and any [MCP](#connect-an-agent-mcp) client, bringing banks, cards, payment processors, crypto wallets, QuickBooks history, and uploaded statements into one auditable ledger.

## How Ducat works

Most of Ducat's accounting guarantees live in Postgres rather than relying on application code alone. Every monetary amount is stored in integer minor units, and every journal entry must balance across at least two lines, verified first in the service layer and again at commit by a deferred constraint trigger. Posted entries, entry lines, and audit records are strictly append-only, enforced by database triggers that reject updates and deletes; corrections happen through reversing entries and new postings. Closing a month locks that period inside Postgres so no entry dated within it can slip through from any surface. Around that core sit bank statement reconciliations with drift detection, prepaid expense amortization schedules, classes and departments, month-end close workflows, and live financial reports summed directly from posted entry lines.

Agents propose and people approve. API and OAuth tokens are bound to a single company and explicit scopes (`ledger:read`, `ledger:propose`, `ledger:post`). Most agents run with read and propose access, drafting categorizations, rules, journal entries, reversals, or amortization schedules grouped into reviewable change sets with plain-English reasoning. Nothing reaches the ledger until a person approves it in the app or from chat. Every write appends an immutable audit record capturing who acted and through which channel (`web`, `mobile`, `mcp`, `imessage`, `telegram`, `api`, or `system`). Companies can connect their own AI subscription over MCP, supply their own OpenRouter, Anthropic, or OpenAI key under **Settings → AI Integrations**, or run through a server-wide OpenRouter key.

One backend brings every financial source together. Direct API adapters connect **Mercury**, **Meow**, **Slash**, **Rho**, **Brex**, **Ramp**, **Stripe**, **Stripe Treasury**, **Shopify**, **Whop**, and **Coinbase Business** with per-company credentials encrypted at rest; **Plaid** covers thousands of additional banks and cards. Crypto wallets sync read-only across ten chains through **Awaken** with full cost basis and ledger mapping, historical books can be imported from **QuickBooks**, and **CSV**, **XLSX**, **PDF**, or **OFX** statements upload directly. Over **iMessage** (Photon) and **Telegram**, you can ask questions about your books, send receipt photos or voice notes, receive scheduled prompts on a recurring cron cadence (such as weekly cash recaps or month-end reminders), and approve proposals up to your company's text-approval dollar limit, which is enforced in code rather than left to the language model.

## Quick start

### Docker

To run Postgres 17, the API, and the web app together without installing Node or pnpm locally:

```bash
docker compose up --build
```

Open [http://localhost:5173](http://localhost:5173) and sign in with the seeded demo company (`demo@florin.test`; password in [`server/src/demo.ts`](./server/src/demo.ts)). Postgres listens on port `5433`, source edits hot-reload inside the containers, and any variables in `.env` are forwarded to the API. Run `docker compose down -v` to discard the volume and reseed fresh demo data.

### Local (Node 22+ and pnpm)

Install dependencies and copy the example environment file:

```bash
pnpm install
cp .env.example .env
```

Start the services you need in separate terminals:

| Service | Command | Address |
| --- | --- | --- |
| API & MCP server | `pnpm dev` | `http://localhost:4000` |
| Web app | `pnpm dev:web` | `http://localhost:5173` |
| Mobile app (Expo) | `pnpm dev:mobile` | iOS Simulator (`i`) / Android (`a`) |
| Inngest dev server (optional) | `npx inngest-cli@latest dev -u http://localhost:4000/api/inngest` | `http://localhost:8288` |

When `DATABASE_URL` is unset, the API boots an embedded Postgres instance (PGlite) in `./.data`, applies pending migrations, and seeds the demo company automatically (set `FLORIN_SEED_DEMO=off` to start empty). When running the mobile app on a physical phone, set `EXPO_PUBLIC_API_URL` to your computer's LAN address before starting Expo (for example, `EXPO_PUBLIC_API_URL=http://192.168.1.20:4000 pnpm dev:mobile`).

### Environment variables

Ducat starts locally with an empty `.env`. Add keys as you turn on features:

| Variable | What it enables |
| --- | --- |
| `OPENROUTER_API_KEY` | AI categorization, Ask Ducat, messaging agents, and scheduled prompts. |
| `FLORIN_SECRET_KEY` | Encrypts stored bank and provider credentials at rest (required for live connections when KMS is not configured). |
| `DATABASE_URL` | External Postgres instead of embedded PGlite. |
| `SPECTRUM_PROJECT_ID` + `SPECTRUM_PROJECT_SECRET` | iMessage agent via Photon (outbound connection; works on `localhost` with no webhook). |
| `TELEGRAM_BOT_TOKEN` | Telegram bot agent (long-polling; works on `localhost` with no webhook). |
| `INNGEST_DEV=1` | Durable background jobs and scheduled prompt dispatch through the local Inngest dev server. |
| `TURNSTILE_SITE_KEY` + `TURNSTILE_SECRET_KEY` | Cloudflare Turnstile on web password sign-in and sign-up. |
| `TRUST_CLOUDFLARE=on` | Reads caller IP addresses from Cloudflare's `CF-Connecting-IP` header for sign-in rate limits. Enable only behind Cloudflare; see [limits and caller addresses](./DEPLOYMENT.md#4-authentication-passkeys--bot-protection). |

See [`.env.example`](./.env.example) and [`DEPLOYMENT.md`](./DEPLOYMENT.md) for the full configuration reference, including Google and Apple OAuth, passkeys, Plaid, Stripe, Awaken, QuickBooks, Exa, Cloudflare R2, Resend, AWS KMS, and Slack.

## Connect an agent (MCP)

Ducat exposes a stateless, streamable HTTP MCP server at `/mcp` (`http://localhost:4000/mcp` locally, or `PUBLIC_MCP_URL` in production).

To connect with an API token, open **API keys** in the web app, create a token with the scopes you want, and register the server with your client:

```bash
claude mcp add --transport http ducat http://localhost:4000/mcp \
  --header "Authorization: Bearer YOUR_TOKEN"
```

Ducat also implements OAuth 2.1 with dynamic client registration and PKCE. Remote clients such as `claude.ai` can connect directly over HTTPS and choose the company and scopes on Ducat's consent screen.

## Development

Internal packages and several environment variables use the `@florin/*` and `FLORIN_*` prefix, Ducat's working name during early development.

### Workspace

| Path | Description |
| --- | --- |
| [`packages/core`](./packages/core) | Double-entry ledger, TypeORM migrations, Postgres triggers, categorization, reconciliations, amortization, reports, auth, encryption, and the agent tool registry. |
| [`packages/shared`](./packages/shared) | Typed API client and generated types shared by the web and mobile apps. |
| [`server`](./server) | Express REST API, MCP server, OAuth 2.1 provider, iMessage and Telegram agents, bank and crypto adapters, webhooks, Inngest jobs, and AI model layer. |
| [`web`](./web) | React and Vite web application. |
| [`mobile`](./mobile) | React Native (Expo) mobile application. |
| [`brand`](./brand) | SVG icons, wordmarks, and asset scripts. |
| [`docs`](./docs) | Architecture and operations guides. |

### Commands

| Command | What it does |
| --- | --- |
| `pnpm dev` / `pnpm dev:web` / `pnpm dev:mobile` | Start the API, web, or mobile dev servers. |
| `pnpm dev:docker` | Start Postgres, the API, and the web app via Docker Compose. |
| `pnpm migrate` / `pnpm migrate:status` / `pnpm migrate:revert` | Apply, inspect, or revert Postgres schema migrations. |
| `pnpm migrate:create <Name>` | Scaffold a new migration and register it in `packages/core/src/migrations/index.ts`. |
| `pnpm sync-types` | Regenerate `packages/shared/src/types.ts` from `packages/core`. |
| `pnpm typecheck` | Typecheck every workspace package. |
| `pnpm test` | Run the test suite (against PGlite by default). |

To run the ledger and API test suites against a real Postgres instance, set `TEST_DATABASE_URL` to an empty database. Migration tests revert the schema completely and expect their own empty database in `TEST_MIGRATIONS_DATABASE_URL`.

## Documentation

- [Deployment guide](./DEPLOYMENT.md): Production Docker, Render, environment variables, and third-party API keys.
- [Crypto ledger](./docs/crypto-ledger.md): Multi-chain wallet sync, cost basis, and ledger mapping via Awaken.
- [QuickBooks import](./docs/quickbooks-import.md): Migrating historical books from QuickBooks Online or file exports.
- [KMS and encryption](./docs/kms.md): Envelope encryption and credential wrapping with AWS KMS.
- [Environment reference](./.env.example): Complete list of supported configuration flags.
