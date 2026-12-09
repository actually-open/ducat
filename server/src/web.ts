import { existsSync } from 'node:fs';
import { join } from 'node:path';
import { env } from './env';
import { apiTarget, createWebHost } from './webhost';

/**
 * The web app as its own service (`pnpm --filter @florin/server web`), for a
 * deploy where the API runs separately. It serves the built app and forwards
 * /api to FLORIN_API_URL. It holds no data and no secrets.
 */

if (!existsSync(join(env.webDir, 'index.html'))) {
  console.error(`The web app is not built (${env.webDir}). Run: pnpm --filter @florin/web build`);
  process.exit(1);
}

const api = apiTarget(process.env.FLORIN_API_URL || 'http://localhost:4000');
// PORT is the API's port on a developer's machine, so it is only used where a host sets it for this service
const port = Number(process.env.FLORIN_WEB_PORT ?? (env.production ? process.env.PORT : undefined) ?? 4173);

const server = createWebHost({ webDir: env.webDir, api }).listen(port, () => {
  console.log(`Ducat web on port ${port}`);
  console.log(`  app:  ${env.webDir}`);
  console.log(`  /api: forwarded to ${api.origin}`);
});

const shutdown = (): void => {
  server.close();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
