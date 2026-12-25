/**
 * Sales incentives, per salesperson and period (a quarter, usually):
 *  - non-steel sales: a rate (0.2%) of every order's non-steel lines, excl. VAT, by order date;
 *  - steel collections: a rate (0.2%) of what was collected for steel, excl. VAT, by collection date.
 *
 * A payment isn't tied to a material, so each client's collections are applied to its debts oldest
 * first (opening balance, then orders by date), as on the aging; the share of a payment that lands
 * on an order's steel lines is steel collection. Write-offs settle debts but earn nothing, and so
 * does money that lands on the opening balance (its materials aren't known). Steel = products in
 * the "Steel" category. Each client counts for its current salesperson.
 */
import { BadRequestException, Body, Controller, ForbiddenException, Get, Injectable, Module, Put, Query } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { IsDateString, IsNumber, IsOptional, IsUUID, Max, Min } from 'class-validator';
import { DataSource } from 'typeorm';
import { CurrentUser, Roles } from '../common/auth.decorators.js';
import { Role, User } from '../users/user.entity.js';

const r2 = (n: number) => Math.round(n * 100) / 100;

function groupBy<T>(items: T[], key: (x: T) => string) {
  const map = new Map<string, T[]>();
  for (const x of items) map.set(key(x), [...(map.get(key(x)) ?? []), x]);
  return map;
}

export interface IncentiveRates {
  /** Of non-steel sales, excl. VAT (0.002 = 0.2%). */
  salesRate: number;
  /** Of steel collections, excl. VAT. */
  steelCollectionRate: number;
}
export const DEFAULT_RATES: IncentiveRates = { salesRate: 0.002, steelCollectionRate: 0.002 };
const SETTINGS_KEY = 'incentives';

export class IncentiveQuery {
  @IsDateString({ strict: true }) from: string;
  @IsDateString({ strict: true }) to: string;
  @IsOptional() @IsUUID() repId?: string;
}

export class IncentiveRatesDto {
  @IsNumber({ maxDecimalPlaces: 6 }) @Min(0) @Max(0.2) salesRate: number;
  @IsNumber({ maxDecimalPlaces: 6 }) @Min(0) @Max(0.2) steelCollectionRate: number;
}

export interface SaleRow {
  orderId: string;
  number: string;
  date: string;
  client: string;
  /** Non-steel lines, excl. VAT. */
  amount: number;
}

export interface CollectionRow {
  paymentId: string;
  date: string;
  client: string;
  /** The whole payment, incl. VAT. */
  payment: number;
  /** The part that paid for steel, incl. and excl. VAT. */
  steel: number;
  steelExVat: number;
  orders: string[];
}

export interface RepIncentive {
  rep: { id: string; name: string };
  nonSteelSales: number;
  salesIncentive: number;
  steelCollections: number;
  collectionIncentive: number;
  total: number;
  sales: SaleRow[];
  collections: CollectionRow[];
}

interface Debt {
  ref: string | null;
  left: number;
  /** Share of the debt that is steel (0..1), and its VAT rate. */
  steel: number;
  vat: number;
}

@Injectable()
export class IncentivesService {
  constructor(@InjectDataSource() private readonly ds: DataSource) {}

  async rates(): Promise<IncentiveRates> {
    const [row] = await this.ds.query(`SELECT value FROM settings WHERE key = $1`, [SETTINGS_KEY]);
    return { ...DEFAULT_RATES, ...(row?.value ?? {}) };
  }

  async setRates(user: User, dto: IncentiveRatesDto) {
    await this.ds.query(
      `INSERT INTO settings (key, value, "updatedById", "updatedAt") VALUES ($1, $2, $3, now())
       ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value, "updatedById" = EXCLUDED."updatedById", "updatedAt" = now()`,
      [SETTINGS_KEY, JSON.stringify({ salesRate: dto.salesRate, steelCollectionRate: dto.steelCollectionRate }), user.id],
    );
    return this.rates();
  }

  async report(user: User, q: IncentiveQuery) {
    if (q.from > q.to) throw new BadRequestException('"from" is after "to"');
    if (user.role === Role.REP && q.repId && q.repId !== user.id) throw new ForbiddenException();
    const repId = user.role === Role.REP ? user.id : (q.repId ?? null);
    const rates = await this.rates();

    const reps: { id: string; name: string }[] = await this.ds.query(
      `SELECT id, name FROM users WHERE role IN ('ADMIN', 'REP') AND ($1::uuid IS NULL OR id = $1)
          AND (id = $1 OR "isActive" OR EXISTS (SELECT 1 FROM clients c WHERE c."repId" = users.id)) ORDER BY name`,
      [repId],
    );
    const result = new Map<string, RepIncentive>(
      reps.map((r) => [
        r.id,
        { rep: r, nonSteelSales: 0, salesIncentive: 0, steelCollections: 0, collectionIncentive: 0, total: 0, sales: [], collections: [] },
      ]),
    );

    /* Orders of these reps' clients: total incl. VAT and its steel share, as the account computes it */
    const orders: {
      id: string;
      number: string;
      date: string;
      clientId: string;
      client: string;
      repId: string;
      vat: number;
      subtotal: number;
      steelSubtotal: number;
    }[] = await this.ds.query(
      `SELECT o.id, o.number, to_char(o."orderDate", 'YYYY-MM-DD') AS date, c.id AS "clientId", c.name AS client, c."repId",
              o."vatRate"::float AS vat,
              ROUND(SUM(l.qty * l."unitPrice"), 2)::float AS subtotal,
              ROUND(COALESCE(SUM(l.qty * l."unitPrice") FILTER (WHERE lower(p.category) = 'steel'), 0), 2)::float AS "steelSubtotal"
         FROM orders o
         JOIN clients c ON c.id = o."clientId"
         JOIN order_lines l ON l."orderId" = o.id AND l."removedAt" IS NULL
         JOIN product_variants v ON v.id = l."variantId"
         JOIN products p ON p.id = v."productId"
        WHERE o.status <> 'CANCELLED' AND ($1::uuid IS NULL OR c."repId" = $1)
        GROUP BY o.id, c.id
        ORDER BY o."orderDate", o."createdAt"`,
      [repId],
    );

    // Non-steel sales by order date.
    for (const o of orders) {
      const amount = r2(o.subtotal - o.steelSubtotal);
      if (o.date < q.from || o.date > q.to || amount <= 0) continue;
      const r = result.get(o.repId);
      if (!r) continue;
      r.nonSteelSales = r2(r.nonSteelSales + amount);
      r.sales.push({ orderId: o.id, number: o.number, date: o.date, client: o.client, amount });
    }

    /* Steel collections: every client's payments applied to its debts, oldest first */
    const clients: { id: string; name: string; repId: string; opening: number; createdAt: string }[] = await this.ds.query(
      `SELECT id, name, "repId", "openingBalance"::float AS opening, to_char("createdAt", 'YYYY-MM-DD') AS "createdAt"
         FROM clients WHERE ($1::uuid IS NULL OR "repId" = $1)`,
      [repId],
    );
    const payments: { id: string; clientId: string; amount: number; date: string; method: string }[] = await this.ds.query(
      `SELECT p.id, p."clientId", p.amount::float AS amount, p.method::text AS method,
              to_char(COALESCE(p."collectedDate", p.date), 'YYYY-MM-DD') AS date
         FROM payments p JOIN clients c ON c.id = p."clientId"
        WHERE p."removedAt" IS NULL AND p.status = 'RECEIVED' AND ($1::uuid IS NULL OR c."repId" = $1)
        ORDER BY COALESCE(p."collectedDate", p.date), p."createdAt"`,
      [repId],
    );
    const ordersOf = groupBy(orders, (o) => o.clientId);
    const paymentsOf = groupBy(payments, (p) => p.clientId);

    for (const c of clients) {
      const r = result.get(c.repId);
      if (!r) continue;
      const debts: Debt[] = [
        ...(c.opening > 0 ? [{ ref: null, left: c.opening, steel: 0, vat: 15 }] : []),
        ...(ordersOf.get(c.id) ?? []).map((o) => {
          const total = r2(o.subtotal + r2((o.subtotal * o.vat) / 100));
          return { ref: o.number, left: total, steel: o.subtotal > 0 ? o.steelSubtotal / o.subtotal : 0, vat: o.vat };
        }),
      ];
      // A credit opening balance pays the first debts before any payment.
      let i = 0;
      const apply = (amount: number) => {
        let left = amount;
        let steel = 0;
        let steelExVat = 0;
        const refs: string[] = [];
        while (left > 0.005 && i < debts.length) {
          const d = debts[i];
          const take = Math.min(left, d.left);
          d.left = r2(d.left - take);
          left = r2(left - take);
          if (d.steel > 0) {
            steel += take * d.steel;
            steelExVat += (take * d.steel) / (1 + d.vat / 100);
            if (d.ref) refs.push(d.ref);
          }
          if (d.left <= 0.005) i++;
        }
        return { steel: r2(steel), steelExVat: r2(steelExVat), refs };
      };
      if (c.opening < 0) apply(-c.opening);
      for (const p of paymentsOf.get(c.id) ?? []) {
        const got = apply(p.amount);
        if (p.method === 'WRITE_OFF' || p.date < q.from || p.date > q.to || got.steelExVat <= 0) continue;
        r.steelCollections = r2(r.steelCollections + got.steelExVat);
        r.collections.push({ paymentId: p.id, date: p.date, client: c.name, payment: p.amount, steel: got.steel, steelExVat: got.steelExVat, orders: got.refs });
      }
    }

    const reps2 = [...result.values()].map((r) => {
      const salesIncentive = r2(r.nonSteelSales * rates.salesRate);
      const collectionIncentive = r2(r.steelCollections * rates.steelCollectionRate);
      return {
        ...r,
        salesIncentive,
        collectionIncentive,
        total: r2(salesIncentive + collectionIncentive),
        sales: r.sales.sort((a, b) => a.date.localeCompare(b.date)),
        collections: r.collections.sort((a, b) => a.date.localeCompare(b.date)),
      };
    });
    return {
      from: q.from,
      to: q.to,
      rates,
      reps: user.role === Role.ADMIN && !q.repId ? reps2.filter((r) => r.sales.length || r.collections.length || r.rep.id === user.id) : reps2,
    };
  }
}

@Controller('incentives')
@Roles(Role.ADMIN, Role.REP)
export class IncentivesController {
  constructor(private readonly incentives: IncentivesService) {}

  @Get()
  report(@CurrentUser() user: User, @Query() q: IncentiveQuery) {
    return this.incentives.report(user, q);
  }

  @Get('rates')
  rates() {
    return this.incentives.rates();
  }

  @Put('rates')
  @Roles(Role.ADMIN)
  setRates(@CurrentUser() user: User, @Body() dto: IncentiveRatesDto) {
    return this.incentives.setRates(user, dto);
  }
}

@Module({ controllers: [IncentivesController], providers: [IncentivesService] })
export class IncentivesModule {}
