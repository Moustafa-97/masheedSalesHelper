/**
 * Imports the 2026 sales workbook (clients, orders, payments, approved prices; no documents) into
 * the database in DATABASE_URL. Shows what it will do first, then asks you to type IMPORT.
 * Everything is written in one transaction: if anything fails, nothing is kept.
 *
 *   npm run import:2026 -- "C:\path\to\sales_system_full.xlsx"
 *
 * Refuses to run when one of the clients (same code or name) or order numbers already exists, so
 * it can't import the same sheet twice. Make a Neon backup branch first.
 */
import 'dotenv/config';
import { readFile } from 'node:fs/promises';
import { createInterface } from 'node:readline/promises';
import { DataSource, EntityManager } from 'typeorm';
import { databaseOptions, migrationUrl } from './database/options.js';
import {
  appOrderTotal,
  ItemRef,
  Plan,
  readSalesWorkbook,
} from './import/sales-workbook.js';

const file = process.argv[2];
if (!file) {
  console.error(
    'Usage: npm run import:2026 -- "path/to/sales_system_full.xlsx"',
  );
  process.exit(1);
}

const plan = await readSalesWorkbook(await readFile(file));
const money = (n: number) =>
  n.toLocaleString('en-US', {
    minimumFractionDigits: 2,
    maximumFractionDigits: 2,
  });

console.log(`\nFile: ${file}`);
if (plan.errors.length) {
  console.log('\nThe sheet has problems to fix first (nothing was imported):');
  for (const e of plan.errors) console.log(`  ✗ ${e}`);
  process.exit(1);
}

const ds = new DataSource(databaseOptions(migrationUrl()));
await ds.initialize();
try {
  await run(ds, plan);
} finally {
  await ds.destroy();
}

async function run(ds: DataSource, plan: Plan) {
  const host = (() => {
    try {
      return new URL(migrationUrl() ?? '').hostname;
    } catch {
      return '(unknown)';
    }
  })();

  /* Checks before anything is written */
  const [admin] = await ds.query(
    `SELECT id, name FROM users WHERE role = 'ADMIN' AND "isActive" ORDER BY ($1::text IS NOT NULL AND lower(email) = lower($1)) DESC, "createdAt" LIMIT 1`,
    [process.env.ADMIN_EMAIL ?? null],
  );
  if (!admin) throw new Error('No admin user in the database');
  const codes = plan.clients.map((c) => c.code).filter((c): c is string => !!c);
  const names = plan.clients.map((c) => c.name.toLowerCase());
  // A client with the same code or name that holds nothing yet (made by hand in the app) is replaced.
  const clash: {
    id: string;
    name: string;
    code: string | null;
    used: number;
  }[] = await ds.query(
    `SELECT c.id, c.name, c.code,
            (SELECT count(*) FROM orders WHERE "clientId" = c.id) + (SELECT count(*) FROM payments WHERE "clientId" = c.id)
          + (SELECT count(*) FROM quotations WHERE "clientId" = c.id) + (SELECT count(*) FROM client_guarantees WHERE "clientId" = c.id)
          + (SELECT count(*) FROM client_projects WHERE "clientId" = c.id) + (SELECT count(*) FROM users WHERE "clientId" = c.id)
          + (SELECT count(*) FROM balance_confirmations WHERE "clientId" = c.id) + (SELECT count(*) FROM lost_deals WHERE "clientId" = c.id) AS used
       FROM clients c WHERE c.code = ANY($1) OR lower(c.name) = ANY($2)`,
    [codes, names],
  );
  const inUse = clash.filter((c) => Number(c.used) > 0);
  const replace = clash.filter((c) => Number(c.used) === 0);
  const orderClash = await ds.query(
    `SELECT number FROM orders WHERE number = ANY($1)`,
    [plan.orders.map((o) => o.number)],
  );
  if (inUse.length || orderClash.length) {
    console.log(
      '\nAlready in the database with data (was this sheet imported before?), nothing was imported:',
    );
    for (const c of inUse)
      console.log(
        `  ✗ client ${c.name}${c.code ? ` (${c.code})` : ''}: has orders, payments, quotations or other records`,
      );
    for (const o of orderClash.slice(0, 10))
      console.log(`  ✗ order ${o.number}`);
    process.exit(1);
  }

  /* Summary */
  const items = new Map<string, ItemRef>();
  for (const o of plan.orders)
    for (const l of o.lines) items.set(l.item.key, l.item);
  for (const a of plan.priceApprovals)
    for (const l of a.lines) items.set(l.item.key, l.item);
  const erpNames = [...items.values()]
    .map((i) => i.erpName)
    .filter((n): n is string => !!n);
  const found = new Set<string>(
    (
      await ds.query(
        `SELECT "erpName" FROM product_variants WHERE "erpName" = ANY($1)`,
        [erpNames],
      )
    ).map((r: { erpName: string }) => r.erpName),
  );
  const toCreate = [...items.values()].filter(
    (i) => !i.erpName || !found.has(i.erpName),
  );
  const status = (s: string) =>
    plan.orders.filter((o) => o.status === s).length;

  console.log(`Database: ${host}`);
  console.log(`Owner of the clients: ${admin.name}\n`);
  console.log('Will import:');
  console.log(`  clients                 ${plan.clients.length}`);
  console.log(
    `  orders                  ${plan.orders.length} (${plan.orders.reduce((s, o) => s + o.lines.length, 0)} lines)`,
  );
  console.log(`    invoiced              ${status('INVOICED')}`);
  console.log(`    delivered             ${status('DELIVERED')}`);
  console.log(
    `    in transit            ${status('IN_TRANSIT')}  ← no delivery note or invoice yet`,
  );
  console.log(
    `  payments                ${plan.payments.length} (${money(plan.payments.reduce((s, p) => s + p.amount, 0))})`,
  );
  console.log(
    `  guarantees              ${plan.clients.filter((c) => c.guarantee).length} (no amount: complete them in the app)`,
  );
  console.log(
    `  approved prices         ${plan.priceApprovals.length} accepted quotation(s)`,
  );
  console.log(
    `  items found in catalogue ${items.size - toCreate.length}, new items to add ${toCreate.length}:`,
  );
  for (const i of toCreate) {
    console.log(
      `    + ${i.manual.brand} · ${i.manual.product}${i.manual.spec ? ` · ${i.manual.spec}` : ''} (${i.manual.unit})`,
    );
  }
  if (replace.length) {
    console.log(
      "\nEmpty clients already in the app with the same code or name, replaced by the sheet's:",
    );
    for (const c of replace)
      console.log(`  ↻ ${c.name}${c.code ? ` (${c.code})` : ''}`);
  }
  if (plan.skipped.length) {
    console.log('\nNot imported:');
    for (const s of plan.skipped) console.log(`  - ${s}`);
  }
  const inTransit = plan.orders.filter((o) => o.status === 'IN_TRANSIT');
  if (inTransit.length) {
    console.log(
      '\nOrders left "in transit" (update them in the app when delivered):',
    );
    for (const o of inTransit) console.log(`  - ${o.number} (${o.date})`);
  }

  const rl = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await rl.question(
    '\nType IMPORT to write all of this to the database: ',
  );
  rl.close();
  if (answer.trim() !== 'IMPORT') {
    console.log('Cancelled, nothing changed.');
    return;
  }

  const results = await ds.transaction(async (m) => {
    for (const c of replace) {
      for (const t of ['credit_alert_levels', 'portal_views'])
        await m.query(`DELETE FROM ${t} WHERE "clientId" = $1`, [c.id]);
      await m.query(`DELETE FROM clients WHERE id = $1`, [c.id]);
    }
    const variantOf = await resolveVariants(m, [...items.values()]);
    return write(m, plan, admin.id as string, variantOf);
  });

  console.log(
    '\n✓ Imported. Balance check (opening balance + orders − payments):',
  );
  console.log(
    `  ${'Client'.padEnd(26)}${'App'.padStart(16)}${'Sheet'.padStart(16)}`,
  );
  let off = 0;
  for (const r of results) {
    const diff = r.sheet === null ? 0 : Math.abs(r.app - r.sheet);
    if (diff >= 0.01) off++;
    console.log(
      `  ${r.name.padEnd(26)}${money(r.app).padStart(16)}${(r.sheet === null ? '—' : money(r.sheet)).padStart(16)}${diff >= 0.01 ? `  ← ${money(r.app - r.sheet!)}` : ''}`,
    );
  }
  console.log(
    off
      ? `\n${off} client(s) differ (halala rounding on VAT per order).`
      : '\nEvery balance matches the sheet.',
  );
}

/** Catalogue variant for each item: the ERP item if the catalogue has it, otherwise found or added by hand. */
async function resolveVariants(m: EntityManager, items: ItemRef[]) {
  const ids = new Map<string, string>();
  for (const item of items) {
    if (item.erpName) {
      const [v] = await m.query(
        `SELECT id FROM product_variants WHERE "erpName" = $1`,
        [item.erpName],
      );
      if (v) {
        ids.set(item.key, v.id);
        continue;
      }
    }
    const { brand, product, spec, unit, category } = item.manual;
    let [b] = await m.query(
      `SELECT id FROM brands WHERE lower(name) = lower($1)`,
      [brand],
    );
    if (!b)
      [b] = await m.query(
        `INSERT INTO brands (name) VALUES ($1) RETURNING id`,
        [brand],
      );
    let [p] = await m.query(
      `SELECT id FROM products WHERE lower(name) = lower($1)`,
      [product],
    );
    if (!p)
      [p] = await m.query(
        `INSERT INTO products (name, category) VALUES ($1, $2) RETURNING id`,
        [product, category],
      );
    let [v] = await m.query(
      `SELECT id FROM product_variants WHERE "productId" = $1 AND "brandId" = $2 AND spec = $3`,
      [p.id, b.id, spec],
    );
    if (!v) {
      [v] = await m.query(
        `INSERT INTO product_variants ("productId", "brandId", spec, unit, "erpName") VALUES ($1, $2, $3, $4, NULL) RETURNING id`,
        [p.id, b.id, spec, unit],
      );
    }
    ids.set(item.key, v.id);
  }
  return ids;
}

async function write(
  m: EntityManager,
  plan: Plan,
  userId: string,
  variantOf: Map<string, string>,
) {
  const clientId = new Map<string, string>();
  for (const c of plan.clients) {
    const [row] = await m.query(
      `INSERT INTO clients (code, name, status, "repId", city, "paymentTermsDays", "creditLimit", "openingBalance", "purchasingEmail", notes, "createdAt")
       VALUES ($1, $2, 'ACTIVE', $3, $4, $5, $6, $7, $8, $9, COALESCE($10::date, now())) RETURNING id`,
      [
        c.code,
        c.name,
        userId,
        c.city,
        c.paymentTermsDays,
        c.creditLimit,
        c.openingBalance,
        c.email,
        c.notes,
        c.startDate,
      ],
    );
    clientId.set(c.key, row.id);
    if (c.guarantee) {
      await m.query(
        `INSERT INTO client_guarantees ("clientId", type, status, notes, "createdById") VALUES ($1, $2, 'ACTIVE', $3, $4)`,
        [
          row.id,
          c.guarantee.type,
          `From the 2026 sheet ("${c.guarantee.text}"): add the amount, number and file.`,
          userId,
        ],
      );
    }
  }

  /* Projects: one per client and name (spellings that differ only in capitals are the same project) */
  const projectId = new Map<string, string>();
  for (const o of plan.orders) {
    if (!o.project) continue;
    const k = `${o.clientKey}|${o.project.toLowerCase()}`;
    if (projectId.has(k)) continue;
    const [row] = await m.query(
      `INSERT INTO client_projects ("clientId", name) VALUES ($1, $2) RETURNING id`,
      [clientId.get(o.clientKey), o.project.slice(0, 160)],
    );
    projectId.set(k, row.id);
  }

  for (const o of plan.orders) {
    const [order] = await m.query(
      `INSERT INTO orders (number, "clientId", "projectId", "createdById", "orderDate", status, notes, "createdAt")
       VALUES ($1, $2, $3, $4, $5, $6, $7, $5::date) RETURNING id`,
      [
        o.number,
        clientId.get(o.clientKey),
        o.project
          ? projectId.get(`${o.clientKey}|${o.project.toLowerCase()}`)
          : null,
        userId,
        o.date,
        o.status,
        o.notes,
      ],
    );
    const lineIds: string[] = [];
    for (const [i, l] of o.lines.entries()) {
      const [line] = await m.query(
        `INSERT INTO order_lines ("orderId", "variantId", description, unit, qty, "unitPrice", position) VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
        [
          order.id,
          variantOf.get(l.item.key),
          l.description.slice(0, 300),
          l.unit,
          l.qty,
          l.unitPrice,
          i,
        ],
      );
      lineIds.push(line.id);
    }
    await m.query(
      `INSERT INTO order_events ("orderId", "userId", type, data, "createdAt") VALUES ($1, $2, 'CREATED', $3, $4::date)`,
      [
        order.id,
        userId,
        JSON.stringify({
          number: o.number,
          total: appOrderTotal(o.lines),
          imported: '2026 sheet',
        }),
        o.date,
      ],
    );
    if (o.status !== 'IN_TRANSIT') {
      const [delivery] = await m.query(
        `INSERT INTO deliveries ("orderId", date, notes, "createdById") VALUES ($1, $2, 'From the 2026 sheet', $3) RETURNING id`,
        [order.id, o.deliveryDate, userId],
      );
      for (const [i, l] of o.lines.entries()) {
        await m.query(
          `INSERT INTO delivery_lines ("deliveryId", "orderLineId", qty) VALUES ($1, $2, $3)`,
          [delivery.id, lineIds[i], l.qty],
        );
      }
    }
    for (const inv of o.invoices) {
      await m.query(
        `INSERT INTO sales_invoices ("orderId", number, date, amount, "createdById") VALUES ($1, $2, $3, $4, $5)`,
        [order.id, inv.number, inv.date, inv.amount, userId],
      );
    }
  }

  for (const p of plan.payments) {
    await m.query(
      `INSERT INTO payments ("clientId", amount, date, method, status, notes, "createdById", "createdAt") VALUES ($1, $2, $3, 'TRANSFER', 'RECEIVED', $4, $5, $3::date)`,
      [clientId.get(p.clientKey), p.amount, p.date, p.notes, userId],
    );
  }

  /* Approved prices: an accepted quotation per client and date, numbered like the app's (CODE-00001). */
  for (const a of plan.priceApprovals) {
    const client = plan.clients.find((c) => c.key === a.clientKey)!;
    const prefix = client.code?.trim() || 'NEW';
    const [{ n }] = await m.query(
      `SELECT COALESCE(MAX(NULLIF(substring(number FROM '-(\\d+)$'), '')::int), 0) AS n FROM quotations WHERE number LIKE $1`,
      [`${prefix.replace(/[\\%_]/g, '\\$&')}-%`],
    );
    const number = `${prefix}-${String(Number(n) + 1).padStart(5, '0')}`;
    const date = a.date ?? '2026-12-31';
    const [q] = await m.query(
      `INSERT INTO quotations (number, "clientId", date, status, terms, notes, "acceptedAt", "creditDays", "createdById", "createdAt")
       VALUES ($1, $2, $3, 'ACCEPTED', $4, $5, $3, $6, $7, $3::date) RETURNING id`,
      [
        number,
        clientId.get(a.clientKey),
        date,
        '- Prices approved by the client (2026 sheet).',
        a.date
          ? 'Price approval from the 2026 sheet'
          : 'Price approval from the 2026 sheet (no date in the sheet)',
        client.paymentTermsDays,
        userId,
      ],
    );
    for (const [i, l] of a.lines.entries()) {
      await m.query(
        `INSERT INTO quotation_lines ("quotationId", position, name, "variantIds", unit, qty, "unitPrice") VALUES ($1, $2, $3, $4, $5, 1, $6)`,
        [
          q.id,
          i,
          l.description.slice(0, 200),
          [variantOf.get(l.item.key)],
          l.unit,
          l.unitPrice,
        ],
      );
    }
    await m.query(
      `INSERT INTO quotation_events ("quotationId", "userId", type, data, "createdAt") VALUES ($1, $2, 'CREATED', $3, $4::date)`,
      [q.id, userId, JSON.stringify({ number, imported: '2026 sheet' }), date],
    );
  }

  /* Balance check, with the app's own arithmetic, before the transaction commits */
  const results: { name: string; app: number; sheet: number | null }[] = [];
  for (const c of plan.clients) {
    const [r] = await m.query(
      `SELECT c."openingBalance"::float
              + COALESCE((SELECT SUM(t.total) FROM (
                   SELECT ROUND(SUM(l.qty * l."unitPrice"), 2) + ROUND(ROUND(SUM(l.qty * l."unitPrice"), 2) * o."vatRate" / 100, 2) AS total
                     FROM orders o JOIN order_lines l ON l."orderId" = o.id AND l."removedAt" IS NULL
                    WHERE o."clientId" = c.id AND o.status <> 'CANCELLED' GROUP BY o.id) t), 0)::float
              - COALESCE((SELECT SUM(amount) FROM payments p WHERE p."clientId" = c.id AND p."removedAt" IS NULL AND p.status = 'RECEIVED'), 0)::float AS balance
         FROM clients c WHERE c.id = $1`,
      [clientId.get(c.key)],
    );
    results.push({
      name: c.name,
      app: Math.round(r.balance * 100) / 100,
      sheet:
        c.sheetBalance === null ? null : Math.round(c.sheetBalance * 100) / 100,
    });
  }
  return results;
}
