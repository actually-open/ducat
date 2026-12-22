import { existsSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = join(dirname(fileURLToPath(import.meta.url)), '..', '..');

/** Load KEY=value pairs from the repo's .env without overriding the real environment. */
function loadDotEnv(): void {
  const file = join(root, '.env');
  if (!existsSync(file)) return;
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
    if (!m || line.trim().startsWith('#')) continue;
    const value = m[2]!.replace(/^(['"])(.*)\1$/, '$2');
    if (process.env[m[1]!] === undefined && value !== '') process.env[m[1]!] = value;
  }
}

loadDotEnv();

const port = Number(process.env.PORT ?? 4000);
/** On Render, the service's own public address. It stands in for both URLs until a custom domain is set. */
const hosted = process.env.RENDER_EXTERNAL_URL || undefined;

export const env = {
  root,
  port,
  production: process.env.NODE_ENV === 'production',
  databaseUrl: process.env.DATABASE_URL || undefined,
  /** Where the embedded development database lives when DATABASE_URL is unset. */
  dataDir: process.env.FLORIN_DATA_DIR ?? join(root, '.data', 'pglite'),
  apiUrl: (process.env.PUBLIC_API_URL ?? hosted ?? `http://localhost:${port}`).replace(/\/$/, ''),
  webUrl: (process.env.PUBLIC_WEB_URL ?? hosted ?? 'http://localhost:5173').replace(/\/$/, ''),
  /** Where short links live (https://ducat.tax, so texts say ducat.tax/go/<slug>); by default the web app's own address. */
  shortUrl: (process.env.PUBLIC_SHORT_URL || process.env.PUBLIC_WEB_URL || hosted || 'http://localhost:5173').replace(/\/$/, ''),
  /**
   * The address MCP clients are given, on a host of its own in production (https://mcp.books.ducat.tax/mcp).
   * That host must point at this same service; by default it is the API's own address plus /mcp.
   */
  mcpUrl: (process.env.PUBLIC_MCP_URL || `${(process.env.PUBLIC_API_URL ?? hosted ?? `http://localhost:${port}`).replace(/\/$/, '')}/mcp`).replace(/\/$/, ''),
  /** The domain passkeys and security keys are bound to, when it is not the web app's own host. */
  passkeyRpId: process.env.PASSKEY_RP_ID || undefined,
  /** The built web app. In production the API serves it, so the app and its API share one origin. */
  webDir: join(root, 'web', 'dist'),
  /** Team logs in Slack. SLACK_MIGRATIONS_CHANNEL is a channel name or ID the bot has been added to. */
  slack: process.env.SLACK_BOT_TOKEN ? { token: process.env.SLACK_BOT_TOKEN, migrations: process.env.SLACK_MIGRATIONS_CHANNEL || 'logs-migrations', users: process.env.SLACK_USERS_CHANNEL || 'logs-users' } : undefined,
  quickBooks: process.env.QUICKBOOKS_CLIENT_ID && process.env.QUICKBOOKS_CLIENT_SECRET ? {
    clientId: process.env.QUICKBOOKS_CLIENT_ID,
    secret: process.env.QUICKBOOKS_CLIENT_SECRET,
    environment: process.env.QUICKBOOKS_ENV === 'production' ? 'production' as const : 'sandbox' as const,
  } : undefined,
  /** Sign-in with Google or Apple. A provider is offered only when all of its values are set. */
  social: {
    google:
      process.env.GOOGLE_CLIENT_ID && process.env.GOOGLE_CLIENT_SECRET
        ? { clientId: process.env.GOOGLE_CLIENT_ID, clientSecret: process.env.GOOGLE_CLIENT_SECRET }
        : undefined,
    apple:
      process.env.APPLE_CLIENT_ID && process.env.APPLE_TEAM_ID && process.env.APPLE_KEY_ID && process.env.APPLE_PRIVATE_KEY
        ? {
            clientId: process.env.APPLE_CLIENT_ID,
            teamId: process.env.APPLE_TEAM_ID,
            keyId: process.env.APPLE_KEY_ID,
            privateKey: process.env.APPLE_PRIVATE_KEY,
          }
        : undefined,
  },
  /**
   * Email through Resend, for confirming addresses. Without a key a development server prints each email
   * instead. Production needs a key to verify email for password accounts.
   */
  email: {
    resendApiKey: process.env.RESEND_API_KEY || undefined,
    from: process.env.EMAIL_FROM || 'Ducat <hello@ducat.tax>',
  },
  /**
   * Cloudflare Turnstile on the sign-in and sign-up pages. Both keys or neither: without them a development
   * server uses Cloudflare's always-passing test keys and a production server asks nothing. TURNSTILE=off
   * turns it off while developing.
   */
  turnstile: {
    siteKey: process.env.TURNSTILE_SITE_KEY || undefined,
    secretKey: process.env.TURNSTILE_SECRET_KEY || undefined,
    off: process.env.TURNSTILE === 'off',
  },
  /**
   * TRUST_CLOUDFLARE=on: take each caller's address from Cloudflare's CF-Connecting-IP header instead of
   * X-Forwarded-For. For a server that is only reachable through Cloudflare (Render's own proxy is), where
   * the last X-Forwarded-For entry may be a proxy's address shared by many callers. Anywhere else a caller
   * could write the header itself, so leave it unset.
   */
  trustCloudflare: ['on', 'true', '1'].includes((process.env.TRUST_CLOUDFLARE ?? '').toLowerCase()),
  /**
   * What customers pay for Ducat, through Ducat's own Stripe account. With a key, companies are held to their
   * plan; without one nobody can pay, so nothing is held back. Not the STRIPE_* values bank feeds use.
   */
  billing: {
    secretKey: process.env.STRIPE_BILLING_SECRET_KEY || undefined,
    webhookSecret: process.env.STRIPE_BILLING_WEBHOOK_SECRET || undefined,
  },
  /** iMessage through Photon Stable (Spectrum). The names are the ones Photon's SDK and dashboard use. */
  photon: {
    projectId: process.env.SPECTRUM_PROJECT_ID || undefined,
    projectSecret: process.env.SPECTRUM_PROJECT_SECRET || undefined,
    /** A dedicated line's number, shown in Settings. A shared line gives each phone its own. */
    lineNumber: process.env.SPECTRUM_LINE_NUMBER || undefined,
  },
  /** Cloudflare R2, a private bucket for attachments, vendor logos and profile pictures. */
  r2: {
    accessKeyId: process.env.R2_ACCESS_KEY_ID || undefined,
    secretAccessKey: process.env.R2_SECRET_ACCESS_KEY || process.env.R2_SECRET_KEY || undefined,
    bucket: process.env.R2_BUCKET || process.env.R2_BUCKET_NAME || undefined,
    accountId: process.env.R2_ACCOUNT_ID || process.env.CLOUDFLARE_ACCOUNT_ID || undefined,
    endpoint: process.env.R2_ENDPOINT || process.env.R2_S3_ENDPOINT || undefined,
  },
  /** A Telegram bot, from @BotFather. Its username is asked of Telegram; this one is used when Telegram cannot say. */
  telegram: {
    botToken: process.env.TELEGRAM_BOT_TOKEN || undefined,
    username: process.env.TELEGRAM_BOT_USERNAME?.replace(/^@/, '') || undefined,
  },
  /**
   * Background jobs through Inngest: syncs and website reading survive a deploy, retry on their own and run one at
   * a time per bank connection. With neither keys nor INNGEST_DEV they run inside this process instead.
   */
  inngest: {
    eventKey: process.env.INNGEST_EVENT_KEY || undefined,
    signingKey: process.env.INNGEST_SIGNING_KEY || undefined,
    /** 1 for the local dev server (npx inngest-cli dev), or its URL. */
    dev: process.env.INNGEST_DEV || undefined,
  },
};

export type Env = typeof env;
