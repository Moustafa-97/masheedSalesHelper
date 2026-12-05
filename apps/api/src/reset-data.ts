/**
 * Wipes the trial data so the app starts clean. Runs against DATABASE_URL in .env (and the R2
 * bucket if R2_* are set, otherwise the local uploads folder).
 *
 * Deleted: clients (and their portal accounts), projects, guarantees, orders, deliveries, invoices,
 * payments, quotations, lost deals, market prices, competitors, uploaded files and balance
 * confirmations, alert/email/sign-in logs.
 * Kept: admin and sales users (passwords, 2FA, trusted devices), the product catalog (brands,
 * products, sizes, zone prices) and the alert/email settings.
 *
 *   npm run reset-data            (asks you to type DELETE)
 *
 * Make a backup first (Neon: Branches → Create branch). This cannot be undone.
 */
import 'dotenv/config';
import { ConfigService } from '@nestjs/config';
import { createInterface } from 'node:readline/promises';
import { DataSource } from 'typeorm';
import { databaseOptions, migrationUrl } from './database/options.js';
import { fileStorageProvider } from './orders/r2-storage.js';
import type { FileStorage } from './orders/file-storage.js';

/** Everything that is trial data, except `clients` (deleted separately: users point at it). */
const WIPE = [
  'alert_marks',
  'balance_confirmations',
  'client_guarantees',
  'client_projects',
  'competitors',
  'credit_alert_levels',
  'deliveries',
  'delivery_lines',
  'email_log',
  'files',
  'login_challenges',
  'login_events',
  'login_throttle',
  'lost_deal_lines',
  'lost_deals',
  'market_prices',
  'order_documents',
  'order_events',
  'order_lines',
  'orders',
  'payments',
  'portal_invites',
  'portal_views',
  'quotation_events',
  'quotation_lines',
  'quotations',
  'sales_invoices',
];

const config = new ConfigService(process.env);
const url = migrationUrl();
const host = (() => {
  try {
    const u = new URL(url ?? '');
    return `${u.hostname}/${u.pathname.slice(1)}`;
  } catch {
    return '(unknown)';
  }
})();

const ds = new DataSource(databaseOptions(url));
await ds.initialize();
const count = async (sql: string) => Number((await ds.query(sql))[0].n);

const summary = {
  clients: await count(`SELECT count(*) n FROM clients`),
  orders: await count(`SELECT count(*) n FROM orders`),
  quotations: await count(`SELECT count(*) n FROM quotations`),
  payments: await count(`SELECT count(*) n FROM payments`),
  files: await count(`SELECT count(*) n FROM files`),
  'client portal accounts': await count(
    `SELECT count(*) n FROM users WHERE role = 'CLIENT'`,
  ),
};
const kept = {
  users: await count(`SELECT count(*) n FROM users WHERE role <> 'CLIENT'`),
  products: await count(`SELECT count(*) n FROM products`),
  sizes: await count(`SELECT count(*) n FROM product_variants`),
};

console.log(`\nDatabase: ${host}`);
console.log(
  `Files:    ${config.get('R2_BUCKET') ? `R2 bucket "${config.get('R2_BUCKET')}"` : 'local uploads folder'}\n`,
);
console.log('Will DELETE:');
for (const [k, v] of Object.entries(summary))
  console.log(`  ${k.padEnd(24)} ${v}`);
console.log(
  '  …plus deliveries, invoices, guarantees, market prices, lost deals, competitors and logs',
);
console.log('\nWill KEEP:');
for (const [k, v] of Object.entries(kept))
  console.log(`  ${k.padEnd(24)} ${v}`);
console.log('  …plus alert & email settings\n');

const rl = createInterface({ input: process.stdin, output: process.stdout });
const answer = await rl.question(
  'This cannot be undone. Type DELETE to continue: ',
);
rl.close();
if (answer.trim() !== 'DELETE') {
  console.log('Cancelled, nothing changed.');
  await ds.destroy();
  process.exit(0);
}

const keys: string[] = (await ds.query(`SELECT "storageKey" FROM files`)).map(
  (r: { storageKey: string }) => r.storageKey,
);

await ds.transaction(async (m) => {
  await m.query(`DELETE FROM users WHERE role = 'CLIENT'`);
  await m.query(`TRUNCATE ${WIPE.map((t) => `"${t}"`).join(', ')}`);
  await m.query(`DELETE FROM clients`);
});
console.log('✓ Database cleaned');
await ds.destroy();

// Files last: if anything above failed, the database still points at them.
const storage = fileStorageProvider.useFactory(config) as FileStorage;
let removed = 0;
const failed: string[] = [];
for (const key of keys) {
  try {
    await storage.remove(key);
    removed++;
  } catch {
    failed.push(key);
  }
}
console.log(
  `✓ Files removed: ${removed}${failed.length ? `, failed: ${failed.length} (delete them from the bucket by hand)` : ''}`,
);
console.log('\nDone. Sign in again and start fresh.');
