/**
 * Emergency account access from the machine running the API (needs the database URL in .env):
 *   npm run security -- disable-2fa you@masheed.com   -> turns off two-step sign-in (email not arriving)
 *   npm run security -- sign-out you@masheed.com      -> ends every session and forgets trusted browsers
 *   npm run security -- unlock you@masheed.com        -> clears a sign-in lock after wrong passwords
 */
import 'dotenv/config';
import { DataSource } from 'typeorm';
import { normalizePhone } from './auth/password.js';
import { databaseOptions, migrationUrl } from './database/options.js';
import { LoginThrottle, TrustedDevice } from './security/security.entities.js';
import { User } from './users/user.entity.js';

const [command, login] = process.argv.slice(2);
if (!['disable-2fa', 'sign-out', 'unlock'].includes(command ?? '') || !login) {
  console.error('Usage: npm run security -- <disable-2fa|sign-out|unlock> <email or phone>');
  process.exit(1);
}
const key = login.includes('@') ? login.trim().toLowerCase() : normalizePhone(login);
const ds = new DataSource(databaseOptions(migrationUrl()));
await ds.initialize();
const users = ds.getRepository(User);
const user = await users.findOneBy(login.includes('@') ? { email: key } : { phone: key });
if (!user) {
  console.error(`No user with ${login}`);
  process.exit(1);
}
if (command === 'disable-2fa') await users.update({ id: user.id }, { twoFactor: false });
if (command === 'sign-out') {
  await users.increment({ id: user.id }, 'tokenVersion', 1);
  await ds.getRepository(TrustedDevice).delete({ userId: user.id });
}
if (command === 'unlock') await ds.getRepository(LoginThrottle).delete({ key: `id:${key}` });
console.log(`Done: ${command} for ${user.name}`);
await ds.destroy();
