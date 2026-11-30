import { Injectable, Logger, OnApplicationBootstrap, OnApplicationShutdown } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In } from 'typeorm';
import { Client, ClientStatus } from '../clients/client.entity.js';
import { AccountService } from '../orders/account.service.js';
import { OrdersService } from '../orders/orders.service.js';
import { Role, User } from '../users/user.entity.js';
import { AlertMark, CreditAlertLevel, EmailKind, Setting } from './alert.entities.js';
import { AlertSection, AlertSettings, DEFAULT_ALERTS, localNow } from './alert-settings.js';
import { emailFrame, esc, MailService } from './mail.service.js';

export interface AlertItem {
  section: AlertSection;
  /** What exactly: e.g. CHEQUE_DUE / CHEQUE_OVERDUE / EXPIRING / OLD / AWAITING_REPLACEMENT. */
  kind: string;
  clientId: string | null;
  clientName: string;
  /** The order or quotation it's about, when it's about one. */
  ref: { type: 'order' | 'quotation'; id: string; label: string } | null;
  amount: number | null;
  date: string | null;
  pct: number | null;
  days: number | null;
}

const DAY = 86_400_000;
const daysSince = (d: Date | string) => Math.floor((Date.now() - new Date(d).getTime()) / DAY);

/* ---------- Wording (the email follows each user's language) ---------- */

const W = {
  ar: {
    digest: 'ملخص اليوم',
    instant: 'تنبيه عاجل',
    sections: {
      credit: 'استخدام حد الائتمان',
      cheques: 'شيكات التحصيل',
      bounced: 'شيكات مرتجعة',
      guarantees: 'الضمانات',
      lc: 'اعتمادات محتاجة متابعة',
      overdue: 'عملاء عليهم متأخرات',
      staleOrders: 'طلبيات محتاجة تحديث',
      quotes: 'عروض أسعار من غير رد',
      confirmations: 'مصادقات رصيد محتاجة تجديد',
    } as Record<AlertSection, string>,
    usage: (pct: number, available: string) => `استخدم ${pct}% من الحد · المتاح ${available}`,
    chequeDue: (d: string) => `شيك ميعاده ${d}`,
    chequeOverdue: (d: string, n: number) => `شيك ميعاده عدّى (${d}) من ${n} يوم ولسه متحصّلش`,
    bounced: (type: string) => (type === 'GUARANTEE' ? 'شيك ضمان رجع' : 'شيك رجع'),
    expiring: (d: string) => `ضمان بينتهي ${d}`,
    old: (d: string) => `شيك ضمان عدّى عليه 6 شهور (${d})`,
    replacement: 'شيك ضمان راجع ومستني تحويل أو اعتماد بداله',
    lc: (d: string, n: number) => `اعتماد من ${d} (${n} يوم) ولسه متحصّلش`,
    overdue: (amount: string, n: number, stop: boolean) => `متأخر ${amount} من ${n} يوم${stop ? ' · الطلبيات الجديدة موقوفة' : ''}`,
    stale: (label: string, n: number) => `طلبية ${label} من غير تحديث من ${n} يوم`,
    quote: (label: string, n: number) => `عرض ${label} اتبعت من ${n} يوم ومفيش رد`,
    confirmation: (d: string | null) => (d ? `آخر مصادقة رصيد بتاريخ ${d}` : 'مفيش مصادقة رصيد متسجلة'),
    open: 'افتح',
    footer: 'تنبيه من نظام متابعة المبيعات. تقدر تغيّر التنبيهات من صفحة الإعدادات.',
    nothing: 'مفيش حاجة محتاجة متابعة النهارده.',
  },
  en: {
    digest: "Today's summary",
    instant: 'Urgent alert',
    sections: {
      credit: 'Credit use',
      cheques: 'Collection cheques',
      bounced: 'Bounced cheques',
      guarantees: 'Guarantees',
      lc: 'LCs needing attention',
      overdue: 'Clients with overdue amounts',
      staleOrders: 'Orders needing an update',
      quotes: 'Quotations with no reply',
      confirmations: 'Balance confirmations to renew',
    } as Record<AlertSection, string>,
    usage: (pct: number, available: string) => `${pct}% of the limit used · ${available} available`,
    chequeDue: (d: string) => `Cheque due ${d}`,
    chequeOverdue: (d: string, n: number) => `Cheque due ${d}, ${n} days ago, not collected yet`,
    bounced: (type: string) => (type === 'GUARANTEE' ? 'Guarantee cheque bounced' : 'Cheque bounced'),
    expiring: (d: string) => `Guarantee expires ${d}`,
    old: (d: string) => `Guarantee cheque older than 6 months (${d})`,
    replacement: 'Bounced guarantee cheque waiting for a transfer or LC',
    lc: (d: string, n: number) => `LC from ${d} (${n} days) not collected yet`,
    overdue: (amount: string, n: number, stop: boolean) => `${amount} overdue for ${n} days${stop ? ' · new orders stopped' : ''}`,
    stale: (label: string, n: number) => `Order ${label} not updated for ${n} days`,
    quote: (label: string, n: number) => `Quotation ${label} sent ${n} days ago, no reply`,
    confirmation: (d: string | null) => (d ? `Last balance confirmation dated ${d}` : 'No balance confirmation on file'),
    open: 'Open',
    footer: 'Alert from the sales tracking system. Change the alerts from the settings page.',
    nothing: 'Nothing needs following up today.',
  },
};

const money = (n: number | null) => (n === null ? '' : n.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }));

/**
 * Collects what needs following up for a user (a rep: their clients; the admin: everyone), sends
 * the morning summary at the set time, and emails at once when a client crosses the urgent credit
 * step or a cheque bounces. Nothing is sent twice: every send is marked first.
 */
@Injectable()
export class AlertsService implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger(AlertsService.name);
  private timer?: NodeJS.Timeout;
  private running = false;
  private ticks = 0;

  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly config: ConfigService,
    private readonly mail: MailService,
    private readonly accounts: AccountService,
    private readonly orders: OrdersService,
  ) {}

  /* ---------- Settings ---------- */

  async settings(): Promise<AlertSettings> {
    const row = await this.dataSource.getRepository(Setting).findOneBy({ key: 'alerts' });
    return { ...DEFAULT_ALERTS, ...((row?.value ?? {}) as Partial<AlertSettings>) };
  }

  async saveSettings(user: User, alerts: AlertSettings) {
    const value = { ...alerts, creditSteps: [...alerts.creditSteps].sort((a, b) => a - b), digestDays: [...alerts.digestDays].sort() };
    await this.dataSource.getRepository(Setting).save({ key: 'alerts', value: value as unknown as Record<string, unknown>, updatedById: user.id });
    return this.settings();
  }

  /* ---------- Scheduler ---------- */

  onApplicationBootstrap() {
    if (this.config.get('ALERTS_SCHEDULER') === 'false') return;
    // Every minute: the morning summary when its time has come (a late start still sends today's),
    // and every 10 minutes the urgent checks.
    this.timer = setInterval(() => void this.tick(), 60_000);
    setTimeout(() => void this.tick(), 10_000);
  }

  onApplicationShutdown() {
    if (this.timer) clearInterval(this.timer);
  }

  async tick() {
    if (this.running) return;
    this.running = true;
    try {
      const s = await this.settings();
      if (this.ticks++ % 10 === 0) await this.instantChecks(s);
      const now = localNow();
      if (s.digestEnabled && s.digestDays.includes(now.weekday) && now.time >= s.digestTime) await this.sendDigests(s, now.date);
    } catch (e) {
      this.logger.error(`Alerts run failed: ${(e as Error).message}`);
    } finally {
      this.running = false;
    }
  }

  /** Marks a key; false if it was already marked (by this or another instance). */
  private async mark(key: string) {
    const res = await this.dataSource
      .createQueryBuilder()
      .insert()
      .into(AlertMark)
      .values({ key })
      .orIgnore()
      .returning('key')
      .execute();
    return (res.raw as unknown[]).length > 0;
  }

  private recipients() {
    return this.dataSource
      .getRepository(User)
      .find({ where: { isActive: true, role: In([Role.ADMIN, Role.REP]) } })
      .then((users) => users.filter((u) => !!u.email));
  }

  /** The day's summary for every user who has something to follow up. */
  async sendDigests(s: AlertSettings, date: string) {
    for (const user of await this.recipients()) {
      if (!(await this.mark(`digest:${user.id}:${date}`))) continue;
      const items = await this.collect(user, s);
      if (items.length) await this.sendDigest(user, items, date);
    }
  }

  async sendDigest(user: User, items: AlertItem[], date: string) {
    const w = W[user.locale] ?? W.ar;
    return this.mail.send({
      to: user.email!,
      userId: user.id,
      kind: EmailKind.DIGEST,
      items: items.length,
      subject: `${w.digest} · ${date} · ${items.length}`,
      html: emailFrame(user.locale, `${w.digest} · ${date}`, this.renderHtml(user.locale, items), w.footer),
      text: this.renderText(user.locale, items),
    });
  }

  /* ---------- Urgent: credit crossing and bounced cheques ---------- */

  async instantChecks(s: AlertSettings) {
    const urgent: AlertItem[] = [];
    if (s.credit) urgent.push(...(await this.creditCrossings(s)));
    if (s.instantBounced) urgent.push(...(await this.newBounces()));
    if (!urgent.length) return;

    const users = await this.recipients();
    const clientIds = [...new Set(urgent.map((i) => i.clientId).filter((id): id is string => !!id))];
    const clients = clientIds.length ? await this.dataSource.getRepository(Client).findBy({ id: In(clientIds) }) : [];
    const repOf = new Map(clients.map((c) => [c.id, c.repId]));
    for (const user of users) {
      const mine = urgent.filter((i) => user.role === Role.ADMIN || (i.clientId && repOf.get(i.clientId) === user.id));
      if (!mine.length) continue;
      const w = W[user.locale] ?? W.ar;
      await this.mail.send({
        to: user.email!,
        userId: user.id,
        kind: EmailKind.INSTANT,
        items: mine.length,
        subject: `${w.instant}: ${mine.map((i) => i.clientName).filter(Boolean).slice(0, 3).join('، ')}`,
        html: emailFrame(user.locale, w.instant, this.renderHtml(user.locale, mine), w.footer),
        text: this.renderText(user.locale, mine),
      });
    }
  }

  /**
   * Each client's highest step reached is remembered: crossing a higher step (and reaching the
   * urgent one) alerts once; going back down resets, so a new crossing later alerts again.
   */
  private async creditCrossings(s: AlertSettings) {
    const steps = [...s.creditSteps].sort((a, b) => a - b);
    const clients = await this.dataSource.getRepository(Client).findBy({ status: ClientStatus.ACTIVE });
    const known = new Map((await this.dataSource.getRepository(CreditAlertLevel).find()).map((l) => [l.clientId, l.level]));
    const items: AlertItem[] = [];
    for (const c of clients) {
      const account = await this.accounts.account(c);
      const pct = account.usagePct;
      const level = pct === null ? 0 : (steps.filter((st) => pct >= st).at(-1) ?? 0);
      const before = known.get(c.id) ?? 0;
      if (level === before) continue;
      await this.dataSource.getRepository(CreditAlertLevel).save({ clientId: c.id, level });
      if (level > before && s.instantCreditPct > 0 && level >= s.instantCreditPct) {
        items.push(this.creditItem(c, account.usagePct!, account.available));
      }
    }
    return items;
  }

  private async newBounces() {
    const rows: { id: string; source: 'PAYMENT' | 'GUARANTEE'; amount: number; clientId: string; clientName: string; date: string }[] =
      await this.dataSource.query(
        `SELECT p.id, 'PAYMENT' AS source, p.amount::float AS amount, c.id AS "clientId", c.name AS "clientName", to_char(p."dueDate", 'YYYY-MM-DD') AS date
           FROM payments p JOIN clients c ON c.id = p."clientId"
          WHERE p.status = 'BOUNCED' AND p."removedAt" IS NULL AND p."updatedAt" > now() - interval '7 days'
         UNION ALL
         SELECT g.id, 'GUARANTEE', g.amount::float, c.id, c.name, to_char(g.date, 'YYYY-MM-DD')
           FROM client_guarantees g JOIN clients c ON c.id = g."clientId"
          WHERE g.status = 'BOUNCED' AND g."removedAt" IS NULL AND g."updatedAt" > now() - interval '7 days'`,
      );
    const items: AlertItem[] = [];
    for (const r of rows) {
      if (!(await this.mark(`bounced:${r.source}:${r.id}`))) continue;
      items.push({ section: 'bounced', kind: r.source, clientId: r.clientId, clientName: r.clientName, ref: null, amount: r.amount, date: r.date, pct: null, days: null });
    }
    return items;
  }

  /* ---------- What a user has to follow up ---------- */

  async collect(user: User, s: AlertSettings): Promise<AlertItem[]> {
    const rep = user.role === Role.REP ? user.id : null;
    const items: AlertItem[] = [];
    const clientQb = this.dataSource.getRepository(Client).createQueryBuilder('c').where('c.status = :s', { s: ClientStatus.ACTIVE });
    if (rep) clientQb.andWhere('c.repId = :rep', { rep });
    const clients = s.credit || s.overdue ? await clientQb.getMany() : [];

    if (s.credit || s.overdue) {
      const minStep = Math.min(...s.creditSteps);
      for (const c of clients) {
        const [account, profile] = await Promise.all([this.accounts.account(c), this.accounts.profile(c)]);
        if (s.credit && account.usagePct !== null && account.usagePct >= minStep) items.push(this.creditItem(c, account.usagePct, account.available));
        if (s.overdue && profile.overdueStop) {
          items.push({
            section: 'overdue',
            kind: 'OVERDUE',
            clientId: c.id,
            clientName: c.name,
            ref: null,
            amount: profile.overdue,
            date: null,
            pct: null,
            days: profile.maxDaysOverdue,
          });
        }
      }
      items.sort((a, b) => (b.pct ?? 0) - (a.pct ?? 0));
    }

    if (s.balanceConfirmation) {
      // Only clients who owe something: a confirmation of a zero balance isn't worth chasing.
      const rows: { clientId: string; clientName: string; last: string | null }[] = await this.dataSource.query(
        `SELECT c.id AS "clientId", c.name AS "clientName",
                (SELECT to_char(max(b."asOfDate"), 'YYYY-MM-DD') FROM balance_confirmations b
                  WHERE b."clientId" = c.id AND b."removedAt" IS NULL) AS last
           FROM clients c
          WHERE c.status = 'ACTIVE' AND ($1::uuid IS NULL OR c."repId" = $1)`,
        [rep],
      );
      const cutoff = new Date();
      cutoff.setMonth(cutoff.getMonth() - s.balanceConfirmationMonths);
      const limit = cutoff.toISOString().slice(0, 10);
      for (const r of rows.filter((r) => !r.last || r.last < limit)) {
        const client = clients.find((c) => c.id === r.clientId) ?? (await this.dataSource.getRepository(Client).findOneBy({ id: r.clientId }));
        if (!client) continue;
        const balance = (await this.accounts.account(client)).balance;
        if (balance <= 0) continue;
        items.push({ section: 'confirmations', kind: r.last ? 'OLD' : 'NONE', clientId: r.clientId, clientName: r.clientName, ref: null, amount: balance, date: r.last, pct: null, days: null });
      }
    }

    if (s.cheques) {
      const rows: { amount: number; date: string; clientId: string; clientName: string; late: number }[] = await this.dataSource.query(
        `SELECT p.amount::float AS amount, to_char(p."dueDate", 'YYYY-MM-DD') AS date, c.id AS "clientId", c.name AS "clientName",
                (CURRENT_DATE - p."dueDate")::int AS late
           FROM payments p JOIN clients c ON c.id = p."clientId"
          WHERE p.method = 'CHEQUE' AND p.status = 'PENDING' AND p."removedAt" IS NULL AND p."dueDate" IS NOT NULL
            AND p."dueDate" <= CURRENT_DATE + $2::int AND ($1::uuid IS NULL OR c."repId" = $1)
          ORDER BY p."dueDate"`,
        [rep, s.chequeDaysBefore],
      );
      for (const r of rows) {
        items.push({
          section: 'cheques',
          kind: r.late > 0 ? 'CHEQUE_OVERDUE' : 'CHEQUE_DUE',
          clientId: r.clientId,
          clientName: r.clientName,
          ref: null,
          amount: r.amount,
          date: r.date,
          pct: null,
          days: r.late,
        });
      }
    }

    const follow = s.lcAttention || s.guaranteeOld || s.awaitingReplacement ? await this.orders.followUps(user) : [];
    for (const f of follow) {
      const base = { clientId: f.clientId, clientName: f.clientName, ref: null, amount: f.amount, date: f.date, pct: null };
      if (f.kind === 'LC_ATTENTION' && s.lcAttention) items.push({ ...base, section: 'lc', kind: 'LC', days: f.date ? daysSince(f.date) : null });
      if (f.kind === 'GUARANTEE_OLD' && s.guaranteeOld) items.push({ ...base, section: 'guarantees', kind: 'OLD', days: null });
      if (f.kind === 'AWAITING_REPLACEMENT' && s.awaitingReplacement) items.push({ ...base, section: 'guarantees', kind: 'AWAITING_REPLACEMENT', days: null });
    }

    if (s.guaranteeExpiring) {
      const rows: { amount: number; date: string; clientId: string; clientName: string }[] = await this.dataSource.query(
        `SELECT g.amount::float AS amount, to_char(g."expiryDate", 'YYYY-MM-DD') AS date, c.id AS "clientId", c.name AS "clientName"
           FROM client_guarantees g JOIN clients c ON c.id = g."clientId"
          WHERE g.status = 'ACTIVE' AND g."removedAt" IS NULL AND g."expiryDate" IS NOT NULL
            AND g."expiryDate" <= CURRENT_DATE + $2::int AND ($1::uuid IS NULL OR c."repId" = $1)
          ORDER BY g."expiryDate"`,
        [rep, s.guaranteeExpiryDays],
      );
      for (const r of rows) items.push({ section: 'guarantees', kind: 'EXPIRING', ...r, ref: null, pct: null, days: null });
    }

    if (s.staleOrders) {
      const open = await this.orders.list(user, { state: 'open' } as never);
      for (const o of open) {
        const days = daysSince(o.lastActivityAt);
        if (days < s.staleOrderDays) continue;
        items.push({
          section: 'staleOrders',
          kind: 'STALE',
          clientId: o.client.id,
          clientName: o.client.name,
          ref: { type: 'order', id: o.id, label: o.number },
          amount: null,
          date: null,
          pct: null,
          days,
        });
      }
    }

    if (s.quoteFollowUp) {
      const rows: { id: string; number: string; clientId: string; clientName: string; last: Date }[] = await this.dataSource.query(
        `SELECT q.id, q.number, c.id AS "clientId", c.name AS "clientName",
                GREATEST(q."sentAt", (SELECT max(e."createdAt") FROM quotation_events e WHERE e."quotationId" = q.id)) AS last
           FROM quotations q JOIN clients c ON c.id = q."clientId"
          WHERE q.status = 'SENT' AND ($1::uuid IS NULL OR c."repId" = $1)`,
        [rep],
      );
      for (const r of rows) {
        const days = daysSince(r.last);
        if (days < s.quoteFollowUpDays) continue;
        items.push({
          section: 'quotes',
          kind: 'NO_REPLY',
          clientId: r.clientId,
          clientName: r.clientName,
          ref: { type: 'quotation', id: r.id, label: r.number },
          amount: null,
          date: null,
          pct: null,
          days,
        });
      }
    }
    return items;
  }

  private creditItem(c: Client, pct: number, available: number): AlertItem {
    return { section: 'credit', kind: 'USAGE', clientId: c.id, clientName: c.name, ref: null, amount: available, date: null, pct, days: null };
  }

  /* ---------- Rendering ---------- */

  private line(locale: 'ar' | 'en', i: AlertItem) {
    const w = W[locale] ?? W.ar;
    const d = i.date ?? '';
    switch (i.section) {
      case 'credit':
        return w.usage(i.pct ?? 0, money(i.amount));
      case 'cheques':
        return (i.kind === 'CHEQUE_OVERDUE' ? w.chequeOverdue(d, i.days ?? 0) : w.chequeDue(d)) + ` · ${money(i.amount)}`;
      case 'bounced':
        return `${w.bounced(i.kind)} · ${money(i.amount)}`;
      case 'guarantees':
        return (i.kind === 'EXPIRING' ? w.expiring(d) : i.kind === 'OLD' ? w.old(d) : w.replacement) + (i.amount ? ` · ${money(i.amount)}` : '');
      case 'lc':
        return `${w.lc(d, i.days ?? 0)} · ${money(i.amount)}`;
      case 'overdue':
        return w.overdue(money(i.amount), i.days ?? 0, true);
      case 'staleOrders':
        return w.stale(i.ref?.label ?? '', i.days ?? 0);
      case 'quotes':
        return w.quote(i.ref?.label ?? '', i.days ?? 0);
      case 'confirmations':
        return w.confirmation(i.date) + (i.amount ? ` · ${money(i.amount)}` : '');
    }
  }

  private link(i: AlertItem) {
    const base = (this.config.get<string>('WEB_URL') ?? this.config.get<string>('WEB_ORIGIN') ?? 'http://localhost:3000').split(',')[0].replace(/\/$/, '');
    if (i.ref) return `${base}/${i.ref.type === 'order' ? 'orders' : 'quotations'}/${i.ref.id}`;
    return i.clientId ? `${base}/clients/${i.clientId}` : base;
  }

  private grouped(items: AlertItem[]) {
    const order: AlertSection[] = ['bounced', 'credit', 'overdue', 'cheques', 'lc', 'guarantees', 'confirmations', 'staleOrders', 'quotes'];
    return order.map((section) => ({ section, items: items.filter((i) => i.section === section) })).filter((g) => g.items.length);
  }

  renderHtml(locale: 'ar' | 'en', items: AlertItem[]) {
    const w = W[locale] ?? W.ar;
    if (!items.length) return `<p>${esc(w.nothing)}</p>`;
    return this.grouped(items)
      .map(
        (g) =>
          `<h3 style="margin:16px 0 6px;font-size:15px;color:#0f3b30">${esc(w.sections[g.section])} (${g.items.length})</h3>` +
          g.items
            .map(
              (i) =>
                `<div style="border-bottom:1px solid #eee;padding:6px 0"><b>${esc(i.clientName)}</b><br>` +
                `<span style="color:#444">${esc(this.line(locale, i))}</span> · <a href="${esc(this.link(i))}" style="color:#0f6b55">${esc(w.open)}</a></div>`,
            )
            .join(''),
      )
      .join('');
  }

  renderText(locale: 'ar' | 'en', items: AlertItem[]) {
    const w = W[locale] ?? W.ar;
    if (!items.length) return w.nothing;
    return this.grouped(items)
      .map((g) => `${w.sections[g.section]}\n` + g.items.map((i) => `- ${i.clientName}: ${this.line(locale, i)} ${this.link(i)}`).join('\n'))
      .join('\n\n');
  }
}
