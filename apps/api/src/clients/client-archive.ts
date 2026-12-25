/**
 * A client's full backup (one .zip: every record and uploaded file), deleting a client with all of
 * its records, and restoring a client from its backup. Admins only.
 *
 * The backup stores each table's rows as Postgres JSON, so a restore puts them back exactly, with
 * the same ids. Things outside the client (catalogue items, competitors, users) are referenced and
 * matched again on restore: by ERP name or brand/product/size, by competitor name, and anyone no
 * longer in the system becomes the admin who restores.
 */
import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  Injectable,
  Module,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  StreamableFile,
  UploadedFile,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { InjectDataSource } from '@nestjs/typeorm';
import { IsString, MaxLength } from 'class-validator';
import JSZip from 'jszip';
import { DataSource, EntityManager } from 'typeorm';
import { CurrentUser, Roles } from '../common/auth.decorators.js';
import { competitorKey } from '../market/market.entities.js';
import {
  ALLOWED_MIME_TYPES,
  contentMatches,
  FileStorage,
} from '../orders/file-storage.js';
import { OrdersModule } from '../orders/orders.module.js';
import { Role, User } from '../users/user.entity.js';

export const BACKUP_FORMAT = 'masheed-client-backup';
const BACKUP_VERSION = 1;

const IN_ORDERS = `"orderId" IN (SELECT id FROM orders WHERE "clientId" = $1)`;
const IN_QUOTATIONS = `(SELECT id FROM quotations WHERE "clientId" = $1)`;
const IN_LOST = `(SELECT id FROM lost_deals WHERE "clientId" = $1)`;

/** Every table holding the client's records, in the order a restore inserts them. */
const TABLES: [table: string, where: string][] = [
  ['clients', `id = $1`],
  ['files', ''], // rows picked from the file ids the other tables use
  ['client_projects', `"clientId" = $1`],
  ['client_guarantees', `"clientId" = $1`],
  ['payments', `"clientId" = $1`],
  ['orders', `"clientId" = $1`],
  ['order_lines', IN_ORDERS],
  ['order_documents', IN_ORDERS],
  ['deliveries', IN_ORDERS],
  [
    'delivery_lines',
    `"deliveryId" IN (SELECT d.id FROM deliveries d JOIN orders o ON o.id = d."orderId" WHERE o."clientId" = $1)`,
  ],
  ['sales_invoices', IN_ORDERS],
  ['order_events', IN_ORDERS],
  ['quotations', `"clientId" = $1`],
  ['quotation_lines', `"quotationId" IN ${IN_QUOTATIONS}`],
  ['quotation_events', `"quotationId" IN ${IN_QUOTATIONS}`],
  ['lost_deals', `"clientId" = $1`],
  ['lost_deal_lines', `"lostDealId" IN ${IN_LOST}`],
  [
    'market_prices',
    `"quotationId" IN ${IN_QUOTATIONS} OR "lostDealId" IN ${IN_LOST}`,
  ],
  ['balance_confirmations', `"clientId" = $1`],
  ['credit_alert_levels', `"clientId" = $1`],
];

/** Columns that point at an uploaded file. */
const FILE_COLUMNS = ['fileId', 'approvalFileId'];
/** Columns that point at a user. */
const USER_COLUMNS = ['repId', 'createdById', 'userId'];

type Row = Record<string, unknown>;

interface VariantRef {
  id: string;
  erpName: string | null;
  brand: string | null;
  product: string;
  category: string;
  spec: string;
  unit: string;
}

export interface Backup {
  format: typeof BACKUP_FORMAT;
  version: number;
  exportedAt: string;
  /** Last database migration when exported. */
  schema: string | null;
  client: { id: string; name: string; code: string | null };
  tables: Record<string, Row[]>;
  refs: {
    users: { id: string; name: string; email: string | null }[];
    variants: VariantRef[];
    competitors: { id: string; name: string }[];
  };
  /** Uploaded file id -> path inside the zip. */
  files: Record<string, string>;
}

export class DeleteClientDto {
  /** The client's name, typed to confirm. */
  @IsString() @MaxLength(200) confirmName: string;
}

interface UploadedZip {
  buffer: Buffer;
  originalname: string;
  size: number;
}

/** Biggest backup accepted, and the most its files may unpack to (a zip can be small and unpack huge). */
const MAX_BACKUP_BYTES = 300 * 1024 * 1024;
const MAX_UNPACKED_BYTES = 1024 * 1024 * 1024;

const safeName = (s: string) =>
  s.replace(/[^\w.\-\u0600-\u06FF]+/g, '_').slice(0, 80) || 'file';
const uniq = <T>(xs: T[]) => [...new Set(xs)];

@Injectable()
export class ClientArchiveService {
  constructor(
    @InjectDataSource() private readonly ds: DataSource,
    private readonly storage: FileStorage,
  ) {}

  private async client(id: string, m: EntityManager = this.ds.manager) {
    const [c] = await m.query(
      `SELECT id, name, code FROM clients WHERE id = $1`,
      [id],
    );
    if (!c) throw new NotFoundException('Client not found');
    return c as { id: string; name: string; code: string | null };
  }

  /** Every record of the client, as stored. */
  private async collect(m: EntityManager, clientId: string) {
    const tables: Record<string, Row[]> = {};
    for (const [table, where] of TABLES) {
      if (!where) continue;
      tables[table] = (
        await m.query(
          `SELECT to_jsonb(t) AS r FROM "${table}" t WHERE ${where}`,
          [clientId],
        )
      ).map((x: { r: Row }) => x.r);
    }
    const fileIds = uniq(
      Object.values(tables)
        .flat()
        .flatMap((r) => FILE_COLUMNS.map((c) => r[c]))
        .filter((v): v is string => typeof v === 'string'),
    );
    tables.files = fileIds.length
      ? (
          await m.query(
            `SELECT to_jsonb(t) AS r FROM files t WHERE id = ANY($1)`,
            [fileIds],
          )
        ).map((x: { r: Row }) => x.r)
      : [];
    return tables;
  }

  /** The client's backup: backup.json plus every uploaded file, in one zip. */
  async backup(clientId: string) {
    const client = await this.client(clientId);
    const tables = await this.collect(this.ds.manager, clientId);
    const all = Object.values(tables).flat();

    const userIds = uniq(
      all
        .flatMap((r) => USER_COLUMNS.map((c) => r[c]))
        .filter((v): v is string => typeof v === 'string'),
    );
    const variantIds = uniq(
      all
        .flatMap((r) => [
          r.variantId,
          ...(Array.isArray(r.variantIds) ? r.variantIds : []),
        ])
        .filter((v): v is string => typeof v === 'string'),
    );
    const competitorIds = uniq(
      all
        .map((r) => r.competitorId)
        .filter((v): v is string => typeof v === 'string'),
    );
    const [schema] = await this.ds
      .query(`SELECT name FROM migrations ORDER BY timestamp DESC LIMIT 1`)
      .catch(() => []);

    const zip = new JSZip();
    const files: Record<string, string> = {};
    for (const f of tables.files) {
      const path = `files/${String(f.id)}-${safeName(String(f.originalName))}`;
      try {
        const chunks: Buffer[] = [];
        for await (const chunk of await this.storage.read(String(f.storageKey)))
          chunks.push(Buffer.from(chunk as Buffer));
        zip.file(path, Buffer.concat(chunks));
        files[String(f.id)] = path;
      } catch {
        // Missing from storage: the record is still backed up; the restore keeps it without bytes.
      }
    }

    const backup: Backup = {
      format: BACKUP_FORMAT,
      version: BACKUP_VERSION,
      exportedAt: new Date().toISOString(),
      schema: (schema as { name: string } | undefined)?.name ?? null,
      client,
      tables,
      refs: {
        users: userIds.length
          ? await this.ds.query(
              `SELECT id, name, email FROM users WHERE id = ANY($1)`,
              [userIds],
            )
          : [],
        variants: variantIds.length
          ? await this.ds.query(
              `SELECT v.id, v."erpName", b.name AS brand, p.name AS product, p.category, v.spec, v.unit::text AS unit
                 FROM product_variants v JOIN products p ON p.id = v."productId" LEFT JOIN brands b ON b.id = v."brandId"
                WHERE v.id = ANY($1)`,
              [variantIds],
            )
          : [],
        competitors: competitorIds.length
          ? await this.ds.query(
              `SELECT id, name FROM competitors WHERE id = ANY($1)`,
              [competitorIds],
            )
          : [],
      },
      files,
    };
    zip.file('backup.json', JSON.stringify(backup, null, 1));
    zip.file(
      'README.txt',
      `Backup of ${client.name}${client.code ? ` (${client.code})` : ''}, ${backup.exportedAt.slice(0, 10)}.\n` +
        `Restore it from the clients page (Restore from backup). Keep this file private: it holds the client's records and documents.\n`,
    );
    const name = `client-${safeName(client.code || client.name)}-${backup.exportedAt.slice(0, 10)}.zip`;
    return {
      name,
      buffer: await zip.generateAsync({
        type: 'nodebuffer',
        compression: 'DEFLATE',
      }),
    };
  }

  /** Deletes the client and every record of it, then its uploaded files. */
  async remove(clientId: string, confirmName: string) {
    const client = await this.client(clientId);
    if (confirmName.trim() !== client.name.trim())
      throw new BadRequestException('The name typed does not match the client');
    const storageKeys = await this.ds.transaction(async (m) => {
      const files = (await this.collect(m, clientId)).files;
      // Records that would block deleting the client (the rest go with it).
      await m.query(`DELETE FROM orders WHERE "clientId" = $1`, [clientId]);
      await m.query(`DELETE FROM payments WHERE "clientId" = $1`, [clientId]);
      await m.query(`DELETE FROM quotations WHERE "clientId" = $1`, [clientId]);
      await m.query(`DELETE FROM lost_deals WHERE "clientId" = $1`, [clientId]);
      await m.query(`DELETE FROM client_guarantees WHERE "clientId" = $1`, [
        clientId,
      ]);
      await m.query(`DELETE FROM credit_alert_levels WHERE "clientId" = $1`, [
        clientId,
      ]);
      await m.query(`DELETE FROM portal_views WHERE "clientId" = $1`, [
        clientId,
      ]);
      await m.query(`DELETE FROM clients WHERE id = $1`, [clientId]);
      if (files.length)
        await m.query(`DELETE FROM files WHERE id = ANY($1)`, [
          files.map((f) => f.id),
        ]);
      return files.map((f) => String(f.storageKey));
    });
    let missing = 0;
    for (const key of storageKeys)
      await this.storage.remove(key).catch(() => missing++);
    return { deleted: client.name, files: storageKeys.length - missing };
  }

  /** Reads a backup zip and checks it before anything is written. */
  async read(buffer: Buffer) {
    let zip: JSZip;
    try {
      zip = await JSZip.loadAsync(buffer);
    } catch {
      throw new BadRequestException('The file is not a client backup (.zip)');
    }
    let unpacked = 0;
    for (const f of Object.values(zip.files)) {
      unpacked +=
        (f as unknown as { _data?: { uncompressedSize?: number } })._data
          ?.uncompressedSize ?? 0;
    }
    if (unpacked > MAX_UNPACKED_BYTES)
      throw new BadRequestException('The backup is too large');
    const json = await zip.file('backup.json')?.async('string');
    let backup: Backup;
    try {
      backup = JSON.parse(json ?? '') as Backup;
    } catch {
      throw new BadRequestException(
        'The file is not a client backup (no backup.json)',
      );
    }
    if (backup.format !== BACKUP_FORMAT || !backup.tables?.clients?.length)
      throw new BadRequestException('The file is not a client backup');
    if (backup.version > BACKUP_VERSION)
      throw new BadRequestException(
        'This backup is from a newer version of the app',
      );
    return { zip, backup };
  }

  async restore(admin: User, file: UploadedZip | undefined) {
    if (!file?.buffer?.length)
      throw new BadRequestException(
        'Attach the client backup (.zip) as "file"',
      );
    const { zip, backup } = await this.read(file.buffer);
    const t = backup.tables;
    const clientRow = t.clients[0];

    /* Clashes: the same client, code, order or quotation number already here */
    const [exists] = await this.ds.query(
      `SELECT name FROM clients WHERE id = $1 OR (code IS NOT NULL AND code = $2)`,
      [clientRow.id, clientRow.code ?? null],
    );
    if (exists)
      throw new ConflictException(
        `A client with this id or code already exists (${exists.name})`,
      );
    const numbers = async (table: string) => {
      const list = (t[table] ?? []).map((r) => r.number);
      return list.length
        ? ((await this.ds.query(
            `SELECT number FROM ${table} WHERE number = ANY($1)`,
            [list],
          )) as { number: string }[])
        : [];
    };
    const taken = [
      ...(await numbers('orders')),
      ...(await numbers('quotations')),
    ];
    if (taken.length)
      throw new ConflictException(
        `These numbers are already used: ${taken
          .map((x) => x.number)
          .slice(0, 5)
          .join(', ')}`,
      );

    /* The files' bytes, checked like any upload */
    const bytes = new Map<string, Buffer>();
    for (const f of t.files ?? []) {
      const path = backup.files?.[String(f.id)];
      const entry = path ? zip.file(path) : null;
      if (!entry) continue;
      const data = await entry.async('nodebuffer');
      const mime = String(f.mimeType);
      if (!ALLOWED_MIME_TYPES.has(mime) || !contentMatches(data, mime)) {
        throw new BadRequestException(
          `The backup has a file that isn't what it claims to be: ${String(f.originalName)}`,
        );
      }
      bytes.set(String(f.id), data);
    }

    const putKeys: string[] = [];
    try {
      return await this.ds.transaction(async (m) => {
        const users = await this.userMap(m, backup, admin);
        const variants = await this.variantMap(m, backup);
        const competitors = await this.competitorMap(m, backup, admin);
        const fix = (row: Row): Row => {
          const r = { ...row };
          for (const c of USER_COLUMNS)
            if (typeof r[c] === 'string')
              r[c] = users.get(r[c] as string) ?? admin.id;
          if (typeof r.variantId === 'string')
            r.variantId = variants.get(r.variantId) ?? r.variantId;
          if (Array.isArray(r.variantIds))
            r.variantIds = (r.variantIds as string[]).map(
              (v) => variants.get(v) ?? v,
            );
          if (typeof r.competitorId === 'string')
            r.competitorId = competitors.get(r.competitorId) ?? null;
          return r;
        };

        for (const [table] of TABLES) {
          let rows = (t[table] ?? []).map(fix);
          if (table === 'files') {
            rows = [];
            for (const f of t.files ?? []) {
              const data = bytes.get(String(f.id));
              if (!data) continue; // missing from the backup: the records keep pointing at nothing
              const key = await this.storage.put(data, String(f.originalName));
              putKeys.push(key);
              rows.push({
                ...fix(f),
                storageKey: key,
                uploadedById: users.get(String(f.uploadedById)) ?? admin.id,
              });
            }
          }
          if (!rows.length) continue;
          await m.query(
            `INSERT INTO "${table}" SELECT * FROM jsonb_populate_recordset(NULL::"${table}", $1::jsonb)`,
            [JSON.stringify(rows)],
          );
        }
        return {
          restored: String(clientRow.name),
          id: String(clientRow.id),
          orders: t.orders?.length ?? 0,
          payments: t.payments?.length ?? 0,
          quotations: t.quotations?.length ?? 0,
          files: putKeys.length,
        };
      });
    } catch (e) {
      for (const key of putKeys)
        await this.storage.remove(key).catch(() => undefined);
      throw e;
    }
  }

  /** Users from the backup that still exist keep their records; the rest become the restoring admin. */
  private async userMap(m: EntityManager, backup: Backup, admin: User) {
    const ids = backup.refs.users.map((u) => u.id);
    const found = new Set<string>(
      ids.length
        ? (await m.query(`SELECT id FROM users WHERE id = ANY($1)`, [ids])).map(
            (r: { id: string }) => r.id,
          )
        : [],
    );
    return new Map(ids.map((id) => [id, found.has(id) ? id : admin.id]));
  }

  /** Each catalogue item: the same one if it still exists, else matched by ERP name or brand/product/size, else added. */
  private async variantMap(m: EntityManager, backup: Backup) {
    const map = new Map<string, string>();
    for (const v of backup.refs.variants) {
      let [row] = await m.query(
        `SELECT id FROM product_variants WHERE id = $1`,
        [v.id],
      );
      if (!row && v.erpName)
        [row] = await m.query(
          `SELECT id FROM product_variants WHERE "erpName" = $1`,
          [v.erpName],
        );
      if (!row) {
        let [b] = v.brand
          ? await m.query(
              `SELECT id FROM brands WHERE lower(name) = lower($1)`,
              [v.brand],
            )
          : [null];
        if (v.brand && !b)
          [b] = await m.query(
            `INSERT INTO brands (name) VALUES ($1) RETURNING id`,
            [v.brand],
          );
        let [p] = await m.query(
          `SELECT id FROM products WHERE lower(name) = lower($1)`,
          [v.product],
        );
        if (!p)
          [p] = await m.query(
            `INSERT INTO products (name, category) VALUES ($1, $2) RETURNING id`,
            [v.product, v.category],
          );
        [row] = await m.query(
          `SELECT id FROM product_variants WHERE "productId" = $1 AND "brandId" IS NOT DISTINCT FROM $2 AND spec = $3`,
          [p.id, b?.id ?? null, v.spec],
        );
        if (!row) {
          [row] = await m.query(
            `INSERT INTO product_variants ("productId", "brandId", spec, unit) VALUES ($1, $2, $3, $4) RETURNING id`,
            [p.id, b?.id ?? null, v.spec, v.unit],
          );
        }
      }
      map.set(v.id, row.id);
    }
    return map;
  }

  /** Competitors: the same one, or the one with the same name, or added again. */
  private async competitorMap(m: EntityManager, backup: Backup, admin: User) {
    const map = new Map<string, string>();
    for (const c of backup.refs.competitors) {
      let [row] = await m.query(
        `SELECT id FROM competitors WHERE id = $1 OR key = $2 ORDER BY (id = $1) DESC LIMIT 1`,
        [c.id, competitorKey(c.name)],
      );
      if (!row)
        [row] = await m.query(
          `INSERT INTO competitors (name, key, "createdById") VALUES ($1, $2, $3) RETURNING id`,
          [c.name, competitorKey(c.name), admin.id],
        );
      map.set(c.id, row.id);
    }
    return map;
  }
}

@Controller('clients')
@Roles(Role.ADMIN)
export class ClientArchiveController {
  constructor(private readonly archive: ClientArchiveService) {}

  @Get(':id/backup')
  async backup(@Param('id', ParseUUIDPipe) id: string) {
    const { name, buffer } = await this.archive.backup(id);
    return new StreamableFile(buffer, {
      type: 'application/zip',
      disposition: `attachment; filename="${name.replace(/[^\x20-\x7E]/g, '_')}"; filename*=UTF-8''${encodeURIComponent(name)}`,
    });
  }

  @Delete(':id')
  remove(@Param('id', ParseUUIDPipe) id: string, @Body() dto: DeleteClientDto) {
    return this.archive.remove(id, dto.confirmName);
  }

  @Post('restore')
  @UseInterceptors(
    FileInterceptor('file', { limits: { fileSize: MAX_BACKUP_BYTES } }),
  )
  restore(
    @CurrentUser() user: User,
    @UploadedFile() file: UploadedZip | undefined,
  ) {
    return this.archive.restore(user, file);
  }
}

@Module({
  imports: [OrdersModule],
  controllers: [ClientArchiveController],
  providers: [ClientArchiveService],
})
export class ClientArchiveModule {}
