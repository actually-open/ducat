import { connect, migrate, setSuperuser } from '@florin/core';
import { env } from './env';

/**
 * Make an account a super user (customer service), or take that away:
 *
 *   pnpm superuser ada@example.com
 *   pnpm superuser ada@example.com --revoke
 *
 * A super user can read the books of companies whose owners allow customer service to, and nothing else.
 * There is no way to do this through the API: it takes someone with the database.
 */
const args = process.argv.slice(2);
const email = args.find((a) => !a.startsWith('--'));
const revoke = args.includes('--revoke');
if (!email) {
  console.error('Usage: pnpm superuser <email> [--revoke]');
  process.exit(1);
}
const db = await connect({ databaseUrl: env.databaseUrl, dataDir: env.dataDir });
await migrate(db);
const found = await setSuperuser(db, email, !revoke);
console.log(found ? `${email} is ${revoke ? 'no longer' : 'now'} a super user.` : `No account has the address ${email}.`);
await db.close();
process.exit(found ? 0 : 1);
