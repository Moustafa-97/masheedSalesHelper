import { ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { InjectDataSource } from '@nestjs/typeorm';
import { DataSource, In, IsNull } from 'typeorm';
import { Client } from '../clients/client.entity.js';
import { AccountService, addDays, orderTotals } from '../orders/account.service.js';
import { Delivery, DocumentType, Order, OrderDocument, OrderLine, Payment, PaymentMethod, SalesInvoice } from '../orders/order.entities.js';
import { Role, User } from '../users/user.entity.js';
import { PortalView } from './portal.entities.js';

/** The only documents a client ever gets: their PO, delivery notes and sales invoices. */
export const CLIENT_DOCUMENTS = [DocumentType.PO, DocumentType.DELIVERY_NOTE, DocumentType.SALES_INVOICE];

/**
 * Everything the client portal shows, built field by field from scratch: nothing internal is
 * passed through (no purchase prices, margins, purchase invoices, notes, reasons, approvals,
 * guarantees, quotations or history). Every query is bound to the signed-in client's own id.
 */
@Injectable()
export class PortalService {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly accounts: AccountService,
  ) {}

  /** The signed-in client user's company; anything else is refused. */
  async clientOf(user: User) {
    if (user.role !== Role.CLIENT || !user.clientId) throw new ForbiddenException();
    const client = await this.dataSource.getRepository(Client).findOneBy({ id: user.clientId });
    if (!client) throw new ForbiddenException();
    return client;
  }

  log(user: User, clientId: string, action: string, ref: string | null, ip: string | null) {
    return this.dataSource.getRepository(PortalView).insert({ userId: user.id, clientId, action, ref: ref?.slice(0, 200) ?? null, ip: ip?.slice(0, 64) ?? null });
  }

  async summary(client: Client) {
    const [account, profile] = await Promise.all([this.accounts.account(client), this.accounts.profile(client)]);
    const cheques = await this.dataSource.getRepository(Payment).find({
      where: { clientId: client.id, method: PaymentMethod.CHEQUE, removedAt: IsNull() },
      order: { dueDate: 'DESC' },
      take: 50,
    });
    const used = account.balance;
    return {
      client: { name: client.name, code: client.code, paymentTermsDays: client.paymentTermsDays },
      creditLimit: account.creditLimit,
      used,
      // Limit minus what is owed: internal credit approvals don't show here.
      available: Math.max(Math.round((account.creditLimit - used) * 100) / 100, 0),
      usagePct: account.creditLimit > 0 ? Math.round((used / account.creditLimit) * 100) : null,
      overdue: profile.overdue,
      dues: profile.items
        .filter((i) => i.outstanding > 0)
        .map((i) => ({ reference: i.type === 'OPENING' ? null : i.reference, opening: i.type === 'OPENING', date: i.date, dueDate: i.dueDate, outstanding: i.outstanding, daysOverdue: i.daysOverdue })),
      cheques: cheques.map((p) => ({
        id: p.id,
        amount: p.amount,
        date: p.date,
        dueDate: p.dueDate,
        reference: p.reference,
        bank: p.bank,
        status: p.status,
        collectedDate: p.collectedDate,
      })),
    };
  }

  async orders(client: Client) {
    const orders = await this.dataSource.getRepository(Order).find({
      where: { clientId: client.id },
      relations: { project: true, lines: true },
      order: { orderDate: 'DESC', createdAt: 'DESC' },
    });
    const delivered = await this.delivered(orders.flatMap((o) => o.lines.map((l) => l.id)));
    return orders.map((o) => {
      const active = o.lines.filter((l) => !l.removedAt);
      const ordered = active.reduce((s, l) => s + l.qty, 0);
      const got = active.reduce((s, l) => s + Math.min(delivered.get(l.id) ?? 0, l.qty), 0);
      return {
        id: o.id,
        number: o.number,
        orderDate: o.orderDate,
        status: o.status,
        project: o.project?.name ?? null,
        total: orderTotals(o.lines, o.vatRate).total,
        dueDate: addDays(o.orderDate, client.paymentTermsDays),
        deliveredPct: ordered ? Math.round((got / ordered) * 100) : 0,
      };
    });
  }

  private async orderOf(client: Client, id: string) {
    const order = await this.dataSource.getRepository(Order).findOne({ where: { id, clientId: client.id }, relations: { project: true } });
    if (!order) throw new NotFoundException('Order not found');
    return order;
  }

  async order(client: Client, id: string) {
    const order = await this.orderOf(client, id);
    const m = this.dataSource.manager;
    const [lines, deliveries, documents, invoices] = await Promise.all([
      m.find(OrderLine, { where: { orderId: id, removedAt: IsNull() }, order: { position: 'ASC' } }),
      m.find(Delivery, { where: { orderId: id, removedAt: IsNull() }, relations: { lines: true }, order: { date: 'ASC', createdAt: 'ASC' } }),
      this.documents(id),
      m.find(SalesInvoice, { where: { orderId: id, removedAt: IsNull() }, order: { date: 'ASC' } }),
    ]);
    const got = new Map<string, number>();
    for (const d of deliveries) for (const l of d.lines) got.set(l.orderLineId, (got.get(l.orderLineId) ?? 0) + l.qty);
    const name = new Map(lines.map((l) => [l.id, l.description]));
    return {
      id: order.id,
      number: order.number,
      orderDate: order.orderDate,
      status: order.status,
      project: order.project?.name ?? null,
      dueDate: addDays(order.orderDate, client.paymentTermsDays),
      vatRate: order.vatRate,
      totals: orderTotals(lines, order.vatRate),
      lines: lines.map((l) => ({
        id: l.id,
        description: l.description,
        unit: l.unit,
        color: l.color,
        qty: l.qty,
        unitPrice: l.unitPrice,
        total: Math.round(l.qty * l.unitPrice * 100) / 100,
        delivered: got.get(l.id) ?? 0,
      })),
      deliveries: deliveries.map((d) => ({
        id: d.id,
        date: d.date,
        reference: d.reference,
        lines: d.lines.filter((l) => name.has(l.orderLineId)).map((l) => ({ description: name.get(l.orderLineId)!, qty: l.qty })),
      })),
      documents: documents.map((d) => ({ id: d.id, type: d.type, reference: d.reference, name: d.file.originalName, mimeType: d.file.mimeType, size: d.file.size, createdAt: d.createdAt })),
      invoices: invoices.map((i) => ({ number: i.number, date: i.date, amount: i.amount })),
    };
  }

  /** The order's client documents (never purchase invoices or "other" internal files). */
  documents(orderId: string) {
    return this.dataSource.getRepository(OrderDocument).find({
      where: { orderId, removedAt: IsNull(), type: In(CLIENT_DOCUMENTS) },
      relations: { file: true },
      order: { createdAt: 'ASC' },
    });
  }

  /** One document of the client's own order, with its storage key, or 404. */
  async document(client: Client, orderId: string, documentId: string) {
    const order = await this.orderOf(client, orderId);
    const doc = await this.dataSource
      .getRepository(OrderDocument)
      .createQueryBuilder('d')
      .innerJoinAndSelect('d.file', 'f')
      .addSelect('f.storageKey')
      .where('d.id = :documentId AND d.orderId = :orderId AND d.removedAt IS NULL AND d.type IN (:...types)', {
        documentId,
        orderId: order.id,
        types: CLIENT_DOCUMENTS,
      })
      .getOne();
    if (!doc) throw new NotFoundException('Document not found');
    return { order, doc };
  }

  async documentsWithKeys(client: Client, orderId: string) {
    const order = await this.orderOf(client, orderId);
    const docs = await this.dataSource
      .getRepository(OrderDocument)
      .createQueryBuilder('d')
      .innerJoinAndSelect('d.file', 'f')
      .addSelect('f.storageKey')
      .where('d.orderId = :orderId AND d.removedAt IS NULL AND d.type IN (:...types)', { orderId: order.id, types: CLIENT_DOCUMENTS })
      .orderBy('d.createdAt', 'ASC')
      .getMany();
    return { order, docs };
  }

  async statement(client: Client, from: string | null, to: string | null) {
    const st = await this.accounts.statement(client, from, to);
    return {
      client: { name: client.name, code: client.code },
      from: st.from,
      to: st.to,
      opening: st.opening,
      entries: st.entries.map((e) => ({ date: e.date, type: e.type, reference: e.reference, description: e.description, debit: e.debit, credit: e.credit, balance: e.balance })),
      totalDebit: st.totalDebit,
      totalCredit: st.totalCredit,
      closing: st.closing,
      // Their own cheques and transfers not collected yet (guarantees stay internal).
      pending: st.pending.map((p) => ({ method: p.method, amount: p.amount, date: p.date, dueDate: p.dueDate, reference: p.reference, bank: p.bank })),
    };
  }

  private async delivered(lineIds: string[]) {
    if (!lineIds.length) return new Map<string, number>();
    const rows: { id: string; qty: number }[] = await this.dataSource.query(
      `SELECT dl."orderLineId" AS id, sum(dl.qty)::float AS qty
         FROM delivery_lines dl JOIN deliveries d ON d.id = dl."deliveryId"
        WHERE d."removedAt" IS NULL AND dl."orderLineId" = ANY($1::uuid[])
        GROUP BY dl."orderLineId"`,
      [lineIds],
    );
    return new Map(rows.map((r) => [r.id, r.qty]));
  }
}
