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

export const env = {
  root,
  port,
  production: process.env.NODE_ENV === 'production',
  databaseUrl: process.env.DATABASE_URL || undefined,
  /** Where the embedded development database lives when DATABASE_URL is unset. */
  dataDir: process.env.FLORIN_DATA_DIR ?? join(root, '.data', 'pglite'),
  apiUrl: (process.env.PUBLIC_API_URL ?? `http://localhost:${port}`).replace(/\/$/, ''),
  webUrl: (process.env.PUBLIC_WEB_URL ?? 'http://localhost:5173').replace(/\/$/, ''),
  anthropicApiKey: process.env.ANTHROPIC_API_KEY || undefined,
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
  photon: {
    apiKey: process.env.PHOTON_API_KEY || undefined,
    projectId: process.env.PHOTON_PROJECT_ID || undefined,
    webhookSecret: process.env.PHOTON_WEBHOOK_SECRET || undefined,
    agentId: process.env.PHOTON_AGENT_ID || undefined,
    lineNumber: process.env.PHOTON_LINE_NUMBER || undefined,
  },
};

export type Env = typeof env;
