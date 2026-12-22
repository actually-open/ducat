# Ducat

An accounting product with a real double-entry ledger at the centre, built so that people and AI agents can both work the books: a web app, a phone app, an MCP server for Claude, and an iMessage agent that texts you when money moves.

The product spec is the PRD: https://claude.ai/artifact/DWF6jK38LGJqsFaMXnjVqy

For production deployment (Docker, Render, full environment variable reference, and third-party API keys), see **[DEPLOYMENT.md](DEPLOYMENT.md)**.

## Run the whole thing

Needs **Node 22+** and **pnpm**. With no `DATABASE_URL`, the API runs on an embedded Postgres (PGlite) stored in `./.data` and automatically runs migrations and seeds a demo company on first start.

### 1. Install and configure

```bash
pnpm install
cp .env.example .env
```

All services work locally with an empty `.env`, and turn on extra features as you add keys:

| Variable | What it turns on |
| --- | --- |
| `OPENROUTER_API_KEY` | AI categorization, Ask Ducat, messaging agent, and scheduled cron prompts (`FLORIN_MODEL` overrides the default model). |
| `FLORIN_SECRET_KEY` | Required before connecting a real bank/provider (encrypts credentials at rest). |
| `INNGEST_DEV=1` | Durable background jobs & cron dispatch via the local Inngest dev server (without it, syncs and cron schedules run inline inside the API process). |
| `SPECTRUM_PROJECT_ID` + `SPECTRUM_PROJECT_SECRET` | iMessage agent via Photon (works on `localhost`, no webhook needed). |
| `TELEGRAM_BOT_TOKEN` | Telegram bot agent (long-polling, works on `localhost`, no webhook needed). |
| `DATABASE_URL` | External Postgres instead of embedded PGlite in `./.data`. |

### 2. Start every piece

Open a terminal for each service you want running:

1. **API server** (`http://localhost:4000`, includes REST API, MCP at `/mcp`, OAuth, messaging, and inline cron/sync runner):
   ```bash
   pnpm dev
   ```
2. **Web app** (`http://localhost:5173`, proxies `/api` to `http://localhost:4000`):
   ```bash
   pnpm dev:web
   ```
3. **Mobile app** (Expo):
   ```bash
   pnpm dev:mobile
   ```
   Press `i` for the iOS simulator (Expo Go) or `a` for Android. To build and install as a standalone dev app instead of Expo Go, run `npx expo run:ios` inside `mobile/`. The app talks to `http://localhost:4000` by default; on a physical phone, set your machine's LAN IP:
   ```bash
   EXPO_PUBLIC_API_URL=http://192.168.1.20:4000 pnpm dev:mobile
   ```
4. **Inngest dev server** (optional — gives you a job & cron dashboard at `http://localhost:8288` with retries and step logs; requires `INNGEST_DEV=1` in `.env`):
   ```bash
   npx inngest-cli@latest dev -u http://localhost:4000/api/inngest
   ```

### 3. Sign in

Open **http://localhost:5173** (or the mobile app). A fresh database is seeded with a demo company (three months of bank and card activity):

- **Email:** `demo@florin.test`
- **Password:** see [server/src/demo.ts](server/src/demo.ts)

### Or run API + Web + Postgres with Docker

To start Postgres, the API, and the web app together without installing Node or pnpm:

```bash
pnpm dev:docker
# or: docker compose up --build
```

Open http://localhost:5173 with the same demo sign-in. The API is on http://localhost:4000 (the mobile app and local Inngest dev server can point there too). Postgres is private to the API's database network; run `docker compose exec db psql -U ducat` for a local SQL shell. Source edits reload inside the containers, and the API reads keys from `.env`. Data lives in a Docker volume — run `docker compose down -v` to wipe it and re-seed on next start. Stop `pnpm dev` and `pnpm dev:web` first since both use ports 4000 and 5173. See [compose.yaml](compose.yaml).

### Quick reference: common commands

| Command | What it does |
| --- | --- |
| `pnpm dev` | Run the API server (`:4000`). |
| `pnpm dev:web` | Run the web app (`:5173`). |
| `pnpm dev:mobile` | Run the Expo mobile app. |
| `pnpm dev:docker` | Run Postgres + API + web in Docker. |
| `pnpm migrate` | Apply pending database migrations. |
| `pnpm sync-types` | Regenerate `packages/shared/src/types.ts` from `packages/core`. |
| `pnpm typecheck` | Typecheck every package (`core`, `shared`, `server`, `web`, `mobile`). |
| `pnpm test` | Run the test suite. |

## Team time zone and exact transaction times

Set your team's IANA time zone under **Settings → Company → Time zone** (for example `America/Los_Angeles` or `America/New_York`). Once set:

- All timestamps across the web app, mobile app, scheduled jobs, and agent/messaging replies render in that time zone.
- Opening any transaction in the web drawer or mobile transaction screen displays its exact transaction timestamp (`occurred_at`) in the team's time zone when the bank/card/wallet provides one.

## Scheduled jobs (Cron)

Ducat can create and run recurring cron schedules against your books (for example weekly cash & runway summaries, daily unreviewed transaction checks, or monthly close reminders).

- **Create via agent:** Ask Ducat in web chat, mobile chat, MCP, iMessage, or Telegram (e.g. *"Every Monday at 9am check unreviewed transactions and text me a summary"*). The agent uses `create_schedule`, `list_schedules`, `update_schedule`, `delete_schedule`, and `list_schedule_runs`.
- **Manage in UI / API:** View, create, pause/resume, or delete schedules in **Settings → Schedules**, or via `/api/companies/:companyId/schedules`.
- **Cron syntax:** Standard 5-field cron (`minute hour day-of-month month day-of-week`) plus `@hourly`, `@daily`, `@weekly`, and `@monthly`, evaluated in the schedule's time zone (defaults to the company's time zone, or `UTC`).
- **Execution & delivery:** With Inngest configured (`INNGEST_EVENT_KEY` + `INNGEST_SIGNING_KEY`, or `INNGEST_DEV=1` locally), `scheduled-prompts` ticks every 15 minutes, on the quarter hour, and dispatches due runs to `run-schedule`. Without Inngest, the server's inline runner looks for due schedules on the same quarter hours. A schedule's minute field must therefore be 0, 15, 30 or 45. Each run is claimed atomically so it executes at most once per scheduled tick, runs the prompt with the company's configured AI model, saves the result in `schedule_runs`, and delivers the reply to the chosen channel (`auto`, `imessage`, `telegram`, or `none`).

## Signing in

The sign-in and sign-up pages offer "Continue with Google", "Continue with Apple", or an email and password. Email works with no setup. Each provider starts working once its values are in `.env` (see [.env.example](.env.example)); until then its button is shown only while developing, and says what is missing.

- **Google:** in Google Cloud, create an OAuth client of type "Web application" and set `GOOGLE_CLIENT_ID` and `GOOGLE_CLIENT_SECRET`. Add two redirect URIs: `PUBLIC_WEB_URL/api/auth/google/callback` for the web app and `PUBLIC_API_URL/api/auth/google/callback` for the phone app. Locally those are `http://localhost:5173/...` and `http://localhost:4000/...`.
- **Apple:** create a Services ID with Sign in with Apple, add the same two return URLs ending `/api/auth/apple/callback`, create a key for it, and set `APPLE_CLIENT_ID`, `APPLE_TEAM_ID`, `APPLE_KEY_ID` and `APPLE_PRIVATE_KEY`. Apple only returns to HTTPS addresses, so this cannot be tried on localhost.

Accepting a company invitation requires a verified email address that matches the invitation. Set `RESEND_API_KEY` and `EMAIL_FROM` in production to deliver confirmation links. Without a key, development prints the link in the API log. Accounts with an already verified address can join even if email delivery is unavailable.

The first sign-in with a provider creates the account. Linking to an existing account requires the provider to vouch for the email address. If the account had never verified that address, Ducat retires its old password and sessions. An account protected by a security key still requires the key. The phone app signs in through a browser sheet and receives a one-time code bound to a secret the app made before opening the sheet.

### Passkeys and security keys

Under **Settings · Sign-in** a person can add either kind of key to their own account. Both are WebAuthn: the device or hardware key holds the private half, and Ducat stores only the public key.

- **A passkey** signs in by itself, from "Sign in with a passkey" on the sign-in page, with no email or password. The device checks a fingerprint, face or PIN each time, so nothing else is asked.
- **A security key** (a YubiKey or any FIDO key) is a second step. While an account has one, signing in with a password, Google or Apple also asks for a key. A passkey answers that step too. Ten single-use recovery codes are handed over with the first key, for the day the key is not at hand; only their hashes are stored. Removing the last security key turns the second step off.

Keys are bound to one domain: the host of `PUBLIC_WEB_URL`, or `PASSKEY_RP_ID` when that is set. **A key made for one domain does not work on another**, so settle the app's address before people add keys. To keep keys working across a later move to a subdomain, set `PASSKEY_RP_ID` to the registrable domain first (`ducat.example` for an app at `app.ducat.example`). They need HTTPS, or `localhost` while developing.

The phone app cannot talk to a key itself. It opens the web app's page for the step in the system browser and gets its session back as the same single-use code that sign-in with Google or Apple uses. Keys are added and removed on the web.

There is no account recovery by email. Someone who loses every key and every recovery code is locked out until the `webauthn_credentials` rows for their account are removed by hand.

## What is where

| Path | What it is |
| --- | --- |
| [server](server) | Node + Express: REST API, MCP server, OAuth, Photon webhook and alert dispatcher, bank adapters, Claude categorizer and assistant. |
| [web](web) | React + Vite web app. |
| [mobile](mobile) | React Native (Expo) app. |
| [packages/core](packages/core) | The ledger: schema, posting, reversals, period locks, categorization, proposals, reports, auth, and the tool registry agents use. No HTTP. |
| [packages/core/src/migrations](packages/core/src/migrations) | The Postgres schema, as TypeORM migrations. Balanced entries, immutability and period locks are enforced here by triggers, not only in code. |
| [packages/shared](packages/shared) | Typed API client used by both apps. `types.ts` is generated from core by `pnpm sync-types`. |

## Brand

Colours, type and tone follow the brand guidelines in Figma: a beige ground, off-white surfaces, near-black text and buttons, and gold as the only highlight; a serif set in capitals for the headline on the screens before sign-in, and Inter for everything inside the product. The web tokens are at the top of [web/src/styles/base.css](web/src/styles/base.css) with the typesetting in [web/src/styles/brand.css](web/src/styles/brand.css); the phone app's are in [mobile/src/lib/theme.ts](mobile/src/lib/theme.ts). The headline face in the guidelines is Ashcroft, which is licensed and not in this repo, so both apps fall back to Libre Baskerville as the guidelines allow; adding Ashcroft's files and an `@font-face` named `Ashcroft` switches the web app over. Logo files are in [brand](brand).

## How the ledger behaves

- Money is integer minor units everywhere. Every entry balances, checked in the service layer and again by a deferred constraint trigger in the database.
- Posted entries and their lines cannot be updated or deleted (a trigger refuses). A correction is a reversal plus a new entry.
- A locked period refuses new entries, in the database.
- Bank transactions arrive from connections, are categorized by rules, then history, then Claude, and either post or wait in the review inbox depending on the company's posting policy.
- Agents propose, people approve. A token created for Claude gets read and propose scopes; its proposals show what they would post and why, and nothing reaches the ledger until a person approves in the app or by text.
- Every change records who did it and through which channel (web, mobile, mcp, imessage, api, system).

## Connect Claude (MCP)

The MCP server is at `http://localhost:4000/mcp` (streamable HTTP).

With an API token: in the web app go to Settings, then Claude and agents, create a token, then:

```bash
claude mcp add --transport http ducat http://localhost:4000/mcp --header "Authorization: Bearer YOUR_TOKEN"
```

With OAuth: the server implements OAuth 2.1 with dynamic client registration and PKCE, so in Claude you add a custom connector with the MCP URL and approve it on Ducat's consent screen, where you pick the company and the scopes. claude.ai reaches connectors from Anthropic's servers, so this needs Ducat deployed at a public HTTPS URL (set `PUBLIC_API_URL` and `PUBLIC_WEB_URL`); localhost only works with clients on your own machine.

## iMessage (Photon)

Create a project on [Photon Stable](https://app.photon.codes), turn on iMessage, and copy `SPECTRUM_PROJECT_ID` and `SPECTRUM_PROJECT_SECRET` from its Settings page. Open **Settings → Channels → iMessage** in Ducat, enter your number and text the code to the number shown.

- Ask “What did we spend last month?” and follow up with “Without payroll?” or “Same for October?” Ducat groups rapid texts and uses the iMessage Reply target to pick up an older topic. Text “keep it short” or “give me detailed replies” to change the length on this phone.
- Ask what’s waiting for review, then narrow a batch with “except the two on Friday.” Check the preview and type “approve those 10” or “cancel.” A preview expires after a day or a new instruction. A typed approval is subject to existing company permissions and proposal limits. Text “wait” to stop further work. “Undo” reopens the latest unchanged categorization or batch from this thread and leaves attached receipts in place.
- Send a receipt photo with an optional memo. Select the matching charge if prompted, then reply “yes”, “attach only” or “cancel.” A pending photo is encrypted and expires after 24 hours. A new match replaces it. Receipt matching needs a vision-capable model and file storage (R2 in production).
- Send a voice note to ask a question. Ducat sends the audio to the configured OpenAI or OpenRouter transcription service and keeps the transcript in the conversation. With an Anthropic-only connection, type the question. Voice notes and grouped texts cannot authorize changes. For iPhone CAF and HEIC conversion, install a compatible FFmpeg build on the API server’s `PATH` or set `FFMPEG_PATH`.
- Recaps, spending insights and merchant alerts are off by default. Try “send me a weekly recap”, “turn on insights” or “ping me if AWS hits $5k this month”. Reply to the alert with “make it $7k from now on” to change it. Text “my alerts”, “remove AWS alert” or “stop recaps” to manage subscriptions.
- Daily and Friday recaps cover the previous full day or seven days of settled activity in the company currency. They run after 9 am in the phone’s saved time zone (UTC if unset). Insights flag possible duplicate charges, repeated invoice references and large merchant spending increases. Manage reply length, recaps, insights and pausing in the linked phone’s **Settings** screen or in **Settings → Channels** on the web. All alerts respect quiet hours. `STOP` pauses alerts, `START` resumes them and `UNLINK` disconnects the phone.

Ducat only answers into a conversation the person started, which is why linking begins with you texting the code. On a shared line (Photon's Free and Pro plans) each phone is given its own number to text, and the plan limits how many people can link; on a dedicated line everyone texts the same number, which you can show in Settings with `SPECTRUM_LINE_NUMBER`.

The server holds one connection to Photon for texts in both directions (Photon has no HTTP call for sending), so there is no webhook to register and it works the same on `localhost`. To try it locally, put a project's two values in `.env`, restart the server, and text the number Settings shows. **Give each environment its own Photon project**: two servers on one project would each answer every text. The code is in `server/src/spectrum.ts` (the connection) and `server/src/photon.ts` (what Ducat does with a text).

## Bank and payment feeds

Mercury, Brex, Slash, Rho, Stripe and Coinbase Business connect with an API token or key entered in Settings, Connections. Other banks go through Plaid (`PLAID_CLIENT_ID`, `PLAID_SECRET`). CSV import works for anything else. Connections are read every six hours, when a provider webhook arrives, or when someone presses Sync. A new connection carries on every few minutes until its older history is in. Crypto wallets are read through Awaken's embedded API (`AWAKEN_CLIENT_ID`, `AWAKEN_SECRET_KEY`), on Ethereum, Base, Arbitrum, Polygon, BNB Chain, Optimism, Hyperliquid, Avalanche, Tempo and Solana: Awaken imports each wallet, values every transfer and keeps what it holds. Each company is one Awaken user. A wallet's history is read once a day, in the daily pass, or when someone presses Sync; after a failure it waits six hours. What it holds is read again every hour, one call a company. Each line is keyed by its chain and hash (or Awaken's own key), so nothing comes in twice.

## Plans and payments

Free is the books with a company's own agent or AI key, and up to 3 live connections (banks, cards, processors, wallets). Pro ($50 a month) adds Ducat's AI, unlimited connections and customer support; a company that leaves it keeps its first 3 syncing and the rest are paused. Verified ($250) adds a person's review of the books and our sign-off every month. Free has no support. Stripe holds the subscriptions; [server/src/billing.ts](server/src/billing.ts) copies what each one pays for onto the company, and [packages/core/src/plans.ts](packages/core/src/plans.ts) is where the limits are.

1. Put a Stripe secret key in `STRIPE_BILLING_SECRET_KEY`.
2. Run `pnpm stripe:setup`. It creates the two plans, the customer portal and the webhook in that Stripe account, and prints the webhook's secret for `STRIPE_BILLING_WEBHOOK_SECRET` and a 100% off code for a test account. Running it again changes nothing; `--new-code` replaces the code.

**Companies are held to their plan as soon as the server has the key**, and a new company is on Free until it pays. Companies that were there before have what Pro has for 30 days, counted from the first start with a key (a test key counts too); the app shows owners the date. Without a key nothing is held back. On localhost there is no webhook: Ducat asks Stripe when someone comes back from checkout.

The review on the Verified plan is done by hand. Staff see which companies are on it in the customer service list, for companies that let customer service see their books.

## Migrations

The schema is changed only by TypeORM migrations: classes in [packages/core/src/migrations](packages/core/src/migrations), recorded in the `migrations` table. TypeORM is used for migrations only; the application runs plain SQL. The server applies anything pending when it starts, and the same thing is available from the command line:

| Command | What it does |
| --- | --- |
| `pnpm migrate` | Apply pending migrations (`typeorm migration:run`). |
| `pnpm migrate:status` | List migrations and whether each has run. |
| `pnpm migrate:revert` | Undo the most recent one. Reverting the first migration drops every table. |
| `pnpm migrate:create AddInvoices` | Scaffold a new migration and register it in `index.ts`. |

These use `MIGRATIONS_DATABASE_URL` if set, then `DATABASE_URL`, otherwise the embedded database in `./.data`. The embedded database takes one process at a time, so stop the server before running them against it. Each migration runs in its own transaction and a failed one leaves nothing behind.

## PlanetScale

Ducat uses PlanetScale Postgres (not Vitess), because the ledger's guarantees are Postgres constraints and triggers.

1. Create a Postgres database and a role in PlanetScale.
2. Run the migrations over the direct port: `MIGRATIONS_DATABASE_URL=postgres://USER:PASSWORD@HOST:5432/DB?sslmode=verify-full pnpm migrate` (on Render this happens before every deploy)
3. Run the API with the PgBouncer port: `DATABASE_URL=postgres://USER:PASSWORD@HOST:6432/DB?sslmode=verify-full`

No statement in the codebase runs an `UPDATE` or `DELETE` without a `WHERE`, so PlanetScale's strict mode can stay on.

## Deploy

See **[DEPLOYMENT.md](DEPLOYMENT.md)** for full production deployment instructions — including Docker ([Dockerfile](Dockerfile) and [compose.prod.yaml](compose.prod.yaml)), Render, the complete environment variable reference, and every third-party service that requires API keys.

### Deploy on Render

[render.yaml](render.yaml) describes two services that are linked to each other:

| Service | What it runs | Who uses its address |
| --- | --- | --- |
| `ducat-api` | The API, the MCP endpoint, OAuth, the webhooks and the sync loop. | Claude, Photon, the banks and the phone app. |
| `ducat-web` | The built web app. It forwards `/api` to `ducat-api` over Render's private network. | People, in a browser. |

The web app reaches the API through its own address because its sign-in cookie and live updates need the app and `/api` on one origin. Nothing needs Redis: live updates and the sync loop both read from Postgres.

1. Push this repository to GitHub.
2. In Render, choose New > Blueprint and pick the repository.
3. Render asks for three values and makes `FLORIN_SECRET_KEY` itself:
   - `DATABASE_URL`: PlanetScale, the PgBouncer port (6432).
   - `MIGRATIONS_DATABASE_URL`: the same database on its direct port (5432).
   - `OPENROUTER_API_KEY`: your OpenRouter key.

Before each deploy of `ducat-api`, Render runs `pnpm migrate` as a pre-deploy step. If a migration fails the deploy stops and the version that was running stays up. Keep both services in the same region and off the free plan: a free instance sleeps, cannot be reached over the private network, and skips the pre-deploy step.

Without `DATABASE_URL` the API falls back to the embedded database on its own disk, which Render wipes on every deploy, so set it before putting real books in.

To try the same split on your own machine: `pnpm --filter @florin/web build`, then `pnpm --filter @florin/server web` beside a running API. It serves the app on port 4173 and forwards `/api` to `FLORIN_API_URL` (default `http://localhost:4000`).

The API can also serve the web app itself, as one service: build the web app before starting it with `NODE_ENV=production` and it serves `web/dist` from its own address.

## Public pages and SEO

The public site is one page: [LandingPage.tsx](web/src/screens/LandingPage.tsx), with pricing and common questions on it. Its header and footer are in [SiteFrame.tsx](web/src/site/SiteFrame.tsx), shared with the privacy and terms pages.

`pnpm --filter @florin/web build` also writes the front page, sign-up, sign-in and the legal pages into `web/dist/pages`, each with its own title, description and canonical address, and makes `sitemap.xml`, `robots.txt` and `llms.txt` ([prerender.tsx](web/src/site/prerender.tsx)). The web host serves those files, so search engines and AI assistants can read them without running the app.

## Tests

```bash
pnpm test
```

```bash
pnpm typecheck
```

To run the ledger and API suites against a real Postgres instead of the embedded one, set `TEST_DATABASE_URL` to an empty database. The migration tests revert the schema, so they take their own empty database in `TEST_MIGRATIONS_DATABASE_URL`.
