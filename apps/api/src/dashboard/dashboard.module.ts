import { Controller, Get, Injectable, Module, Query } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { Type } from 'class-transformer';
import { IsInt, IsOptional, Max, Min } from 'class-validator';
import { DataSource } from 'typeorm';
import { CurrentUser, Roles } from '../common/auth.decorators.js';
import { OrdersModule } from '../orders/orders.module.js';
import { OrdersService } from '../orders/orders.service.js';
import { Role, User } from '../users/user.entity.js';

export class DashboardQuery {
  @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(36) months?: number;
}

const r2 = (n: number) => Math.round(n * 100) / 100;
const pct = (part: number, whole: number) => (whole > 0 ? Math.round((part / whole) * 1000) / 10 : null);

/**
 * The admin's view of the business: sales and margin month by month (excl. VAT), collections,
 * the clients that matter most, credit risk, and each rep's results. Margin only counts lines
 * whose purchase price was entered; how much of the sales that covers is shown alongside.
 */
@Injectable()
export class DashboardService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly orders: OrdersService,
  ) {}

  async admin(user: User, months = 12) {
    const start = new Date();
    start.setUTCDate(1);
    start.setUTCMonth(start.getUTCMonth() - (months - 1));
    const from = start.toISOString().slice(0, 10);

    const monthly: { month: string; orders: number; sales: number; costed: number; cost: number }[] = await this.dataSource.query(
      `SELECT to_char(o."orderDate", 'YYYY-MM') AS month,
              count(DISTINCT o.id)::int AS orders,
              coalesce(sum(l.qty * l."unitPrice"), 0)::float AS sales,
              coalesce(sum(l.qty * l."unitPrice") FILTER (WHERE l."purchasePrice" IS NOT NULL), 0)::float AS costed,
              coalesce(sum(l.qty * l."purchasePrice") FILTER (WHERE l."purchasePrice" IS NOT NULL), 0)::float AS cost
         FROM orders o JOIN order_lines l ON l."orderId" = o.id AND l."removedAt" IS NULL
        WHERE o.status <> 'CANCELLED' AND o."orderDate" >= $1
        GROUP BY 1 ORDER BY 1`,
      [from],
    );
    const collectedRows: { month: string; collected: number }[] = await this.dataSource.query(
      `SELECT to_char(coalesce(p."collectedDate", p.date), 'YYYY-MM') AS month, sum(p.amount)::float AS collected
         FROM payments p
        WHERE p.status = 'RECEIVED' AND p.method <> 'WRITE_OFF' AND p."removedAt" IS NULL AND coalesce(p."collectedDate", p.date) >= $1
        GROUP BY 1`,
      [from],
    );
    const collected = new Map(collectedRows.map((r) => [r.month, r.collected]));
    const monthList: string[] = [];
    for (let d = new Date(start); monthList.length < months; d.setUTCMonth(d.getUTCMonth() + 1)) monthList.push(d.toISOString().slice(0, 7));
    const byMonth = new Map(monthly.map((m) => [m.month, m]));
    const series = monthList.map((month) => {
      const m = byMonth.get(month);
      const margin = m ? m.costed - m.cost : 0;
      return {
        month,
        orders: m?.orders ?? 0,
        sales: r2(m?.sales ?? 0),
        margin: r2(margin),
        marginPct: m ? pct(margin, m.costed) : null,
        costCoveragePct: m ? pct(m.costed, m.sales) : null,
        collected: r2(collected.get(month) ?? 0),
      };
    });

    const clients: { clientId: string; name: string; rep: string | null; sales: number; costed: number; cost: number; orders: number }[] = await this.dataSource.query(
      `SELECT c.id AS "clientId", c.name, u.name AS rep, count(DISTINCT o.id)::int AS orders,
              sum(l.qty * l."unitPrice")::float AS sales,
              coalesce(sum(l.qty * l."unitPrice") FILTER (WHERE l."purchasePrice" IS NOT NULL), 0)::float AS costed,
              coalesce(sum(l.qty * l."purchasePrice") FILTER (WHERE l."purchasePrice" IS NOT NULL), 0)::float AS cost
         FROM orders o
         JOIN clients c ON c.id = o."clientId"
         LEFT JOIN users u ON u.id = c."repId"
         JOIN order_lines l ON l."orderId" = o.id AND l."removedAt" IS NULL
        WHERE o.status <> 'CANCELLED' AND o."orderDate" >= $1
        GROUP BY c.id, c.name, u.name
        ORDER BY sales DESC`,
      [from],
    );
    const clientRows = clients.map((c) => ({
      clientId: c.clientId,
      name: c.name,
      rep: c.rep,
      orders: c.orders,
      sales: r2(c.sales),
      margin: r2(c.costed - c.cost),
      marginPct: pct(c.costed - c.cost, c.costed),
    }));

    const reps: { repId: string; name: string; clients: number; sales: number; costed: number; cost: number; collected: number; won: number; lost: number }[] =
      await this.dataSource.query(
        `SELECT u.id AS "repId", u.name,
                (SELECT count(*) FROM clients c WHERE c."repId" = u.id AND c.status = 'ACTIVE')::int AS clients,
                coalesce((SELECT sum(l.qty * l."unitPrice") FROM orders o JOIN clients c ON c.id = o."clientId"
                           JOIN order_lines l ON l."orderId" = o.id AND l."removedAt" IS NULL
                          WHERE c."repId" = u.id AND o.status <> 'CANCELLED' AND o."orderDate" >= $1), 0)::float AS sales,
                coalesce((SELECT sum(l.qty * l."unitPrice") FROM orders o JOIN clients c ON c.id = o."clientId"
                           JOIN order_lines l ON l."orderId" = o.id AND l."removedAt" IS NULL AND l."purchasePrice" IS NOT NULL
                          WHERE c."repId" = u.id AND o.status <> 'CANCELLED' AND o."orderDate" >= $1), 0)::float AS costed,
                coalesce((SELECT sum(l.qty * l."purchasePrice") FROM orders o JOIN clients c ON c.id = o."clientId"
                           JOIN order_lines l ON l."orderId" = o.id AND l."removedAt" IS NULL AND l."purchasePrice" IS NOT NULL
                          WHERE c."repId" = u.id AND o.status <> 'CANCELLED' AND o."orderDate" >= $1), 0)::float AS cost,
                coalesce((SELECT sum(p.amount) FROM payments p JOIN clients c ON c.id = p."clientId"
                          WHERE c."repId" = u.id AND p.status = 'RECEIVED' AND p.method <> 'WRITE_OFF' AND p."removedAt" IS NULL
                            AND coalesce(p."collectedDate", p.date) >= $1), 0)::float AS collected,
                (SELECT count(*) FROM quotations q JOIN clients c ON c.id = q."clientId"
                  WHERE c."repId" = u.id AND q.status = 'ACCEPTED' AND q."acceptedAt" >= $1)::int AS won,
                (SELECT count(*) FROM quotations q JOIN clients c ON c.id = q."clientId"
                  WHERE c."repId" = u.id AND q.status = 'LOST' AND q."lostAt" >= $1)::int AS lost
           FROM users u
          WHERE u.role IN ('ADMIN', 'REP') AND u."isActive"
          ORDER BY sales DESC`,
        [from],
      );

    const watch = await this.orders.summary(user);
    const totals = series.reduce((t, m) => ({ sales: t.sales + m.sales, margin: t.margin + m.margin, collected: t.collected + m.collected }), {
      sales: 0,
      margin: 0,
      collected: 0,
    });
    const costed = monthly.reduce((s, m) => s + m.costed, 0);
    return {
      from,
      months: series,
      totals: {
        sales: r2(totals.sales),
        margin: r2(totals.margin),
        marginPct: pct(totals.margin, costed),
        costCoveragePct: pct(costed, totals.sales),
        collected: r2(totals.collected),
        orders: series.reduce((s, m) => s + m.orders, 0),
      },
      receivables: watch.receivables,
      topBySales: clientRows.slice(0, 10),
      topByMargin: [...clientRows].filter((c) => c.margin > 0).sort((a, b) => b.margin - a.margin).slice(0, 10),
      risk: { nearLimit: watch.nearLimit, overdue: watch.overdueClients },
      reps: reps.map((r) => ({
        repId: r.repId,
        name: r.name,
        clients: r.clients,
        sales: r2(r.sales),
        margin: r2(r.costed - r.cost),
        marginPct: pct(r.costed - r.cost, r.costed),
        collected: r2(r.collected),
        won: r.won,
        lost: r.lost,
        winRate: pct(r.won, r.won + r.lost),
      })),
    };
  }
}

@Controller('dashboard')
@Roles(Role.ADMIN)
export class DashboardController {
  constructor(private readonly dashboard: DashboardService) {}

  @Get('admin')
  admin(@CurrentUser() user: User, @Query() q: DashboardQuery) {
    return this.dashboard.admin(user, q.months ?? 12);
  }
}

@Module({
  imports: [OrdersModule],
  controllers: [DashboardController],
  providers: [DashboardService],
})
export class DashboardModule {}
