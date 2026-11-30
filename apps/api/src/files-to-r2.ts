/**
 * Copies every uploaded file from this computer (UPLOAD_DIR, default ./uploads) to the R2 bucket,
 * under the same keys, so the online app finds them. Safe to run again: files already in R2 are
 * skipped. Needs DATABASE_URL and the R2_* settings in .env.
 *   npm run files:to-r2
 */
import 'dotenv/config';
import { ConfigService } from '@nestjs/config';
import { readFile } from 'node:fs/promises';
import { DataSource } from 'typeorm';
import { databaseOptions, migrationUrl } from './database/options.js';
import { LocalFileStorage } from './orders/file-storage.js';
import { R2Storage } from './orders/r2-storage.js';

const config = new ConfigService(process.env);
if (!config.get('R2_BUCKET')) {
  console.error('Set R2_ACCOUNT_ID, R2_ACCESS_KEY_ID, R2_SECRET_ACCESS_KEY and R2_BUCKET in .env first');
  process.exit(1);
}
const local = new LocalFileStorage(config);
const r2 = new R2Storage(config);
const ds = new DataSource(databaseOptions(migrationUrl()));
await ds.initialize();
const files: { storageKey: string; originalName: string }[] = await ds.query(`SELECT "storageKey", "originalName" FROM files ORDER BY "createdAt"`);
let copied = 0;
let already = 0;
const missing: string[] = [];
for (const f of files) {
  if (await r2.exists(f.storageKey)) {
    already++;
    continue;
  }
  if (!(await local.exists(f.storageKey))) {
    missing.push(`${f.originalName} (${f.storageKey})`);
    continue;
  }
  const path = (local as unknown as { path(k: string): string }).path(f.storageKey);
  await r2.upload(f.storageKey, await readFile(path));
  copied++;
  console.log(`✓ ${f.originalName}`);
}
console.log(`\nCopied ${copied}, already in R2 ${already}, missing on this computer ${missing.length}`);
if (missing.length) console.log(missing.map((m) => `  - ${m}`).join('\n'));
await ds.destroy();
