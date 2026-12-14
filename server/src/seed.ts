import { connect, demoProvider, initEncryption, migrate, registerProvider } from '@florin/core';
import { DEMO_USER, seedDemo } from './demo';
import { env } from './env';

if (env.production) {
  console.error('Refusing to seed demo data in production.');
  process.exit(1);
}
const db = await connect({ databaseUrl: env.databaseUrl, dataDir: env.dataDir });
await migrate(db);
await initEncryption(db);
registerProvider(demoProvider);
const created = await seedDemo(db, null);
console.log(
  created
    ? `Demo company ready. Sign in as ${DEMO_USER.email} (password is in server/src/demo.ts).`
    : 'The database already has users; nothing was seeded.',
);
await db.close();
