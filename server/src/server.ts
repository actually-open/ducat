import { existsSync } from 'node:fs';
import { slackBot } from './slack';
import { dirname, join } from 'node:path';
import { connect, demoProvider, initEncryption, keyWrapper, masterKeys, migrate, registerProvider, rewrapFileKeys, startEnforcingPlans } from '@florin/core';
import { createApp } from './app';
import { DEMO_USER, seedDemo } from './demo';
import { env } from './env';
import type { Deps } from './http';
import { TURNSTILE_TEST, turnstile } from './turnstile';
import { mcpRouter } from './mcp';
import { createIconFetcher, createPageFetcher } from './favicon';
import { checkModelKey, createModels, DEFAULT_MODEL, DEFAULT_MODELS } from './model';
import { createResearcher } from './research';
import { oauthConsentRouter, oauthRouter } from './oauth';
import { createPhoton, DRAIN_MS } from './photon';
import { mediaReader } from './text-media';
import { telegramLine } from './telegram';
import { diskStore, r2Missing as storageMissing, r2Store } from './storage';
import { registerProviders, providerWebhooks } from './providers';
import { socialRouter } from './social';
import { createJobs, SYNC_EVERY_MS } from './jobs';
import { createExaLookup, createExaSiteFinder } from './exa';
import { consoleMailer, resendMailer } from './email';
import { createBilling } from './billing';
import { stripeApi } from './stripe-api';

// What only a developer's machine may do (unsigned Inngest calls, the demo bank, a fixed key for credentials)
// is keyed off NODE_ENV. A host that forgot to set it would quietly do all of it, so refuse to start instead.
if (process.env.RENDER && !env.production) {
  throw new Error('NODE_ENV must be production on Render.');
}
if (env.production && env.inngest.dev) {
  throw new Error('INNGEST_DEV turns off the signature check on /api/inngest. Unset it in production.');
}

if (env.production && env.billing.secretKey && !env.billing.webhookSecret) {
  throw new Error('STRIPE_BILLING_WEBHOOK_SECRET must be set with STRIPE_BILLING_SECRET_KEY: without it a cancelled plan would never end.');
}

const db = await connect({ databaseUrl: env.databaseUrl, dataDir: env.dataDir });
const applied = await migrate(db);
// the secrets key comes from KMS before anything can seal or open a credential; failing here stops the deploy
const encryption = await initEncryption(db);
if (applied.length) console.log(`Applied migrations: ${applied.join(', ')}`);

// companies are held to their plan only where there is a way to pay for a bigger one
if (env.billing.secretKey) await startEnforcingPlans(db);
if (!env.production) registerProvider(demoProvider);
registerProviders();

const serverKey = process.env.OPENROUTER_API_KEY || null;
const config = { model: process.env.FLORIN_MODEL || DEFAULT_MODEL, webUrl: env.webUrl };
const merchantLookup = process.env.EXA_API_KEY ? createExaLookup(process.env.EXA_API_KEY, (m) => console.warn(m)) : null;
// each company runs on its own OpenRouter key when it brought one, otherwise on the server's
const models = createModels(db, { key: serverKey, model: config.model, webUrl: env.webUrl, lookup: merchantLookup });
const model = models.suggester;
const ask = models.ask;
const telegram = env.telegram.botToken ? telegramLine({ token: env.telegram.botToken, username: env.telegram.username }, (m) => console.log(`[telegram] ${m}`)) : undefined;

// files go to R2; a laptop without it keeps them on its own disk, and a production server without it takes none
const r2Missing = storageMissing(env.r2);
const files = r2Missing.length === 0 ? r2Store(env.r2) : env.production ? undefined : diskStore(join(dirname(env.dataDir), 'files'));

const photon = createPhoton({
  db,
  config: env.photon,
  webUrl: env.webUrl,
  shortUrl: env.shortUrl,
  ask,
  telegram,
  files,
  media: mediaReader(models, serverKey),
});

// Turnstile on sign-in and sign-up: the real keys when both are set, Cloudflare's test keys on a laptop
const humanChecks =
  env.turnstile.siteKey && env.turnstile.secretKey
    ? turnstile(env.turnstile.siteKey, env.turnstile.secretKey, { lenientWhenUnreachable: !env.production })
    : env.production || env.turnstile.off
      ? undefined
      : turnstile(TURNSTILE_TEST.siteKey, TURNSTILE_TEST.secretKey, { lenientWhenUnreachable: true });
if (env.production && !humanChecks && (env.turnstile.siteKey || env.turnstile.secretKey)) {
  console.warn('Turnstile is off: TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY must both be set.');
}

const billing = env.billing.secretKey
  ? createBilling({ db, stripe: stripeApi(env.billing.secretKey), webhookSecret: env.billing.webhookSecret, webUrl: env.webUrl })
  : undefined;

const deps: Deps = {
  billing,
  db,
  files,
  webUrl: env.webUrl,
  apiUrl: env.apiUrl,
  quickBooks: env.quickBooks,
  slack: env.slack ? { bot: slackBot(env.slack.token), migrations: env.slack.migrations, users: env.slack.users } : undefined,
  mcpUrl: env.mcpUrl,
  production: env.production,
  passkeyRpId: env.passkeyRpId,
  turnstile: humanChecks,
  trustCloudflare: env.trustCloudflare,
  fetchIcon: createIconFetcher(),
  research: createResearcher(createPageFetcher(), models.describe),
  model,
  placeAccount: models.place,
  matchCategories: models.matchCategories,
  parseTransactions: models.parseTransactions,
  ask,
  checkModelKey: (provider, key, model) => checkModelKey(provider, key, model),
  defaultModels: DEFAULT_MODELS,
  serverModelKey: !!serverKey,
  messaging: { configured: photon.configured, lineNumber: photon.lineNumber, assign: photon.assign, telegram: photon.telegram },
  sendMail: env.email.resendApiKey ? resendMailer(env.email.resendApiKey, env.email.from) : env.production ? undefined : consoleMailer(),
};
deps.jobs = createJobs(
  {
    db,
    model,
    research: deps.research,
    replier: photon.replier,
    ask,
    deliverSchedule: photon.deliverSchedule,
    syncEveryMs: Number(process.env.FLORIN_SYNC_INTERVAL_MS || SYNC_EVERY_MS),
    findVendorSite: process.env.EXA_API_KEY ? createExaSiteFinder(process.env.EXA_API_KEY) : undefined,
  },
  env.inngest,
);
// under Inngest an answer survives a deploy; inline, texts are answered as they arrive, as before
if (deps.jobs.kind === 'inngest') photon.useQueue(deps.jobs.reply);

// A fresh development database gets a demo company so there is something to look at.
if (!env.production && process.env.FLORIN_SEED_DEMO !== 'off') {
  if (await seedDemo(db, null)) {
    console.log(`Seeded a demo company. Sign in as ${DEMO_USER.email} (password in server/src/demo.ts).`);
  }
}

// In production one process serves the web app as well, when it has been built (`pnpm --filter @florin/web build`).
const webDir = env.production && existsSync(join(env.webDir, 'index.html')) ? env.webDir : undefined;

const app = createApp(deps, {
  root: [oauthRouter(deps), mcpRouter(deps), providerWebhooks(deps), ...(billing ? [billing.webhooks] : []), socialRouter(deps, env.social)],
  api: [oauthConsentRouter(deps)],
  webDir,
});

photon.start();
const stopJobs = deps.jobs.start();

const server = app.listen(env.port, () => {
  console.log(`Ducat API on ${env.apiUrl}`);
  console.log(`  database: ${env.databaseUrl ? 'Postgres (DATABASE_URL)' : `embedded PGlite at ${env.dataDir}`}`);
  console.log(`  model:    ${serverKey ? config.model : 'no server key (only companies with their own AI integration)'}`);
  console.log(`  plans:    ${billing ? 'paid through Stripe, and enforced' : 'not enforced (no STRIPE_BILLING_SECRET_KEY)'}`);
  console.log(`  merchant lookup: ${merchantLookup ? 'Exa web search, and vendor logos' : 'off (no EXA_API_KEY)'}`);
  console.log(`  iMessage: ${photon.configured ? 'through Photon' : 'not configured (no SPECTRUM_PROJECT_ID and SPECTRUM_PROJECT_SECRET)'}`);
  console.log(`  files:    ${r2Missing.length === 0 ? 'Cloudflare R2' : files ? `this machine's disk (R2 needs ${r2Missing.join(', ')})` : `off (R2 needs ${r2Missing.join(', ')})`}`);
  if (files) {
    const kms = keyWrapper('files');
    const master = kms ? null : masterKeys();
    console.log(
      `            each file sealed with its own key, wrapped by ${kms ? kms.describe : `master key ${master!.current.id}${process.env.FILES_MASTER_KEY ? '' : ' (from FLORIN_SECRET_KEY)'}`}`,
    );
    // keys under an older master key, or not yet under KMS, are moved; the files themselves are not touched
    if (kms || master!.all.length > 1) {
      rewrapFileKeys(db)
        .then(({ rewrapped, unreadable }) => {
          if (rewrapped || unreadable) console.log(`Files: rewrapped ${rewrapped} keys under ${kms ? 'KMS' : 'the current master key'}${unreadable ? `, ${unreadable} under a master key not configured` : ''}`);
        })
        .catch((err) => console.error('Files: rewrapping keys failed', err));
    }
  }
  console.log(
    `  secrets:  ${
      encryption.secretsKey
        ? `sealed with secrets key ${encryption.secretsKey.id}${encryption.secretsKey.made ? ' (just made)' : ''}, wrapped by ${keyWrapper('secrets')!.describe}`
        : 'sealed with the key from FLORIN_SECRET_KEY (no KMS_SECRETS_KEY_ID)'
    }${encryption.resealed ? `; resealed ${encryption.resealed} under it` : ''}${encryption.unreadable ? `; ${encryption.unreadable} sealed under a key not set here` : ''}`,
  );
  console.log(`  Telegram: ${telegram ? 'through the Bot API' : 'not configured (no TELEGRAM_BOT_TOKEN)'}`);
  const social = [env.social.google && 'Google', env.social.apple && 'Apple'].filter(Boolean);
  console.log(`  sign-in:  email${social.length ? `, ${social.join(', ')}` : ' only (no GOOGLE_* or APPLE_* values set)'}`);
  console.log(`  passkeys: bound to ${env.passkeyRpId ?? new URL(env.webUrl).hostname}`);
  console.log(`  MCP:      ${env.mcpUrl}`);
  console.log(
    `  jobs:     ${
      deps.jobs!.kind === 'inngest'
        ? `Inngest${env.inngest.dev ? ' dev server' : ''}, served at ${env.apiUrl}/api/inngest`
        : 'in this process (no INNGEST_EVENT_KEY and INNGEST_SIGNING_KEY, or INNGEST_DEV)'
    }`,
  );
  if (env.production) console.log(`  web app:  ${webDir ? `served from ${webDir}` : 'not built, so not served here'}`);
});

let stopping = false;
const shutdown = async (): Promise<void> => {
  if (stopping) return;
  stopping = true;
  stopJobs();
  server.close();
  // a text being answered gets its answer before the process goes: exiting now would leave it unanswered
  await photon.drain(env.production ? DRAIN_MS : 5_000);
  // closing Photon's connection is a network call; do not let it hold up the exit
  await Promise.race([photon.stop().catch(() => {}), new Promise((r) => setTimeout(r, 3000).unref())]);
  await db.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
