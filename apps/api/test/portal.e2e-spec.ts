import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import JSZip from 'jszip';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AlertsService } from '../src/alerts/alerts.service.js';
import { MailService } from '../src/alerts/mail.service.js';
import { AppModule } from '../src/app.module.js';
import { hashPassword } from '../src/auth/password.js';
import { configureApp } from '../src/setup.js';
import { Role, User } from '../src/users/user.entity.js';

describe('Client portal (e2e)', () => {
  let app: INestApplication;
  let mail: MailService;
  let db: DataSource;
  let admin: string[];
  let rep: string[];
  let clientA: string;
  let clientB: string;
  let orderA: string;
  let orderB: string;
  let docB: string;
  let portal: string[];

  const http = () => request(app.getHttpServer());
  const as = (cookie: string[]) => ({
    get: (url: string) => http().get(url).set('Cookie', cookie),
    post: (url: string, body?: object) => http().post(url).set('Cookie', cookie).send(body),
    put: (url: string, body?: object) => http().put(url).set('Cookie', cookie).send(body),
    delete: (url: string, body?: object) => http().delete(url).set('Cookie', cookie).send(body),
  });
  const login = async (identifier: string, password: string) =>
    (await http().post('/auth/login').send({ identifier, password })).get('Set-Cookie')!;
  const upload = async (name: string, content = '%PDF-1.4 test') =>
    (
      await http()
        .post('/files')
        .set('Cookie', rep)
        .attach('file', Buffer.from(content), { filename: name, contentType: 'application/pdf' })
        .expect(201)
    ).body.id as string;
  const lastLink = () => mail.outbox.at(-1)!.text.match(/\/invite\/([A-Za-z0-9_-]+)/)![1];
  /** Password, then the emailed code (always required for client accounts). */
  const portalLogin = async (email: string, password: string) => {
    const step = await http().post('/auth/login').send({ identifier: email, password }).expect(200);
    expect(step.body.needsCode).toBe(true);
    const code = mail.outbox.at(-1)!.text.slice(0, 6);
    return (await http().post('/auth/login/verify').send({ challengeId: step.body.challengeId, code }).expect(200)).get('Set-Cookie')!;
  };

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configureApp(moduleRef.createNestApplication());
    await app.init();
    mail = app.get(MailService);
    db = app.get(DataSource);
    const users = db.getRepository(User);
    await users.save(users.create({ name: 'Admin', email: 'admin@test.com', passwordHash: await hashPassword('admin-pass-1'), role: Role.ADMIN }));
    admin = await login('admin@test.com', 'admin-pass-1');
    await as(admin).post('/users', { name: 'Rep', email: 'rep@test.com', password: 'rep-pass-123', role: 'REP' }).expect(201);
    rep = await login('rep@test.com', 'rep-pass-123');
    const repId = (await as(rep).get('/auth/me')).body.id;
    const brand = (await as(admin).post('/brands', { name: 'Rajhi Steel' })).body.id;
    const product = (await as(admin).post('/products', { name: 'Rebar 12mm', category: 'Steel' })).body.id;
    const variant = (await as(admin).post('/variants', { productId: product, brandId: brand, unit: 'TON' })).body.id;
    clientA = (await as(admin).post('/clients', { name: 'Al Samman', creditLimit: 500000, openingBalance: 20000, paymentTermsDays: 30, repId })).body.id;
    clientB = (await as(admin).post('/clients', { name: 'Other Co', creditLimit: 500000, paymentTermsDays: 30, repId })).body.id;
    await db.query(`UPDATE clients SET status = 'ACTIVE'`);

    const order = async (clientId: string, number: string) =>
      (
        await as(rep)
          .post('/orders', { number, clientId, orderDate: '2026-11-20', notes: 'internal note', lines: [{ variantId: variant, qty: 10, unitPrice: 2800, purchasePrice: 2700 }] })
          .expect(201)
      ).body;
    const a = await order(clientA, 'SO/26/000001');
    orderA = a.id;
    // A second line, removed with a reason: never shown to the client.
    await as(rep).post(`/orders/${orderA}/lines`, { variantId: variant, qty: 5, unitPrice: 2900 }).expect(201);
    const full = (await as(rep).get(`/orders/${orderA}`)).body;
    await as(rep).delete(`/orders/${orderA}/lines/${full.lines[1].id}`, { reason: 'Client changed mind' }).expect(200);
    for (const [type, name] of [['PO', 'po.pdf'], ['DELIVERY_NOTE', 'dn-1.pdf'], ['PURCHASE_INVOICE', 'supplier-invoice.pdf'], ['OTHER', 'internal.pdf']]) {
      await as(rep).post(`/orders/${orderA}/documents`, { fileId: await upload(name), type }).expect(201);
    }
    await as(rep).post(`/orders/${orderA}/deliveries`, { date: '2026-11-22', reference: 'DN-1', lines: [{ orderLineId: full.lines[0].id, qty: 4 }] }).expect(201);
    await as(rep).post(`/clients/${clientA}/payments`, { amount: 5000, date: '2026-11-21', method: 'CHEQUE', dueDate: '2026-12-21', reference: 'CHQ-1' }).expect(201);
    await as(rep).post(`/clients/${clientA}/guarantees`, { type: 'LG', amount: 100000, date: '2026-11-01', expiryDate: '2027-11-01', fileId: await upload('lg.pdf') }).expect(201);

    const b = await order(clientB, 'SO/26/000002');
    orderB = b.id;
    docB = (await as(rep).post(`/orders/${orderB}/documents`, { fileId: await upload('b-po.pdf'), type: 'PO' }).expect(201)).body.id;
  });

  afterAll(() => app.close());

  it('creates the single client account by an emailed invitation, never with a password set by us', async () => {
    await as(admin).post('/users', { name: 'X', email: 'x@client.com', password: 'Riyadh-Rebar-48', role: 'CLIENT', clientId: clientA }).expect(400);
    await as(rep).post(`/clients/${clientA}/portal-account/invite`, { name: 'Procurement', email: 'buyer@samman.com' }).expect(403);
    const inv = await as(admin).post(`/clients/${clientA}/portal-account/invite`, { name: 'Procurement', email: 'Buyer@Samman.com' }).expect(200);
    expect(inv.body.account).toMatchObject({ email: 'buyer@samman.com' });
    const token = lastLink();
    expect(mail.outbox.at(-1)!.to).toBe('buyer@samman.com');

    // Not usable before the invitation is accepted.
    expect((await http().post('/auth/login').send({ identifier: 'buyer@samman.com', password: 'anything-here' })).status).toBe(401);
    expect((await http().get(`/auth/invite/${token}`).expect(200)).body).toMatchObject({ name: 'Procurement', client: 'Al Samman' });
    await http().post(`/auth/invite/${token}`).send({ password: 'short' }).expect(400);
    await http().post(`/auth/invite/${token}`).send({ password: '12345678901' }).expect(400);
    await http().post(`/auth/invite/${token}`).send({ password: 'Samman-Steel-77' }).expect(200);
    await http().post(`/auth/invite/${token}`).send({ password: 'Other-Pass-778' }).expect(400); // once
    await http().get('/auth/invite/not-a-real-token-at-all-0000000000').expect(400);

    portal = await portalLogin('buyer@samman.com', 'Samman-Steel-77');
    const me = (await as(portal).get('/auth/me').expect(200)).body;
    expect(me).toMatchObject({ role: 'CLIENT', twoFactor: true });
    await as(portal).post('/auth/two-factor', { enabled: false, password: 'Samman-Steel-77' }).expect(400);
  });

  it('keeps the client out of every internal page', async () => {
    for (const url of ['/clients', '/orders', `/orders/${orderA}`, '/quotations', `/clients/${clientA}/account`, `/clients/${clientA}/guarantees`, '/market-prices', '/alerts/today', '/users', `/clients/${clientA}/balance-confirmations`, `/clients/${clientA}/portal-account`]) {
      expect([url, (await as(portal).get(url)).status]).toEqual([url, 403]);
    }
    const anyFile = (await db.query(`SELECT id FROM files LIMIT 1`))[0].id;
    expect((await as(portal).get(`/files/${anyFile}`)).status).toBe(403);
    // And staff can't use the portal endpoints.
    await as(rep).get('/portal/summary').expect(403);
  });

  it("shows only the client's own figures, orders and documents, without anything internal", async () => {
    const s = (await as(portal).get('/portal/summary').expect(200)).body;
    expect(s).toMatchObject({ client: { name: 'Al Samman' }, creditLimit: 500000, cheques: [expect.objectContaining({ reference: 'CHQ-1', status: 'PENDING' })] });
    expect(s.used).toBe(52200); // 20,000 opening + 28,000 + 15% VAT
    expect(s.available).toBe(447800);
    expect(JSON.stringify(s)).not.toMatch(/approv|guarantee|LG/i);

    const orders = (await as(portal).get('/portal/orders').expect(200)).body;
    expect(orders.map((o: { number: string }) => o.number)).toEqual(['SO/26/000001']);

    const o = (await as(portal).get(`/portal/orders/${orderA}`).expect(200)).body;
    expect(o.lines).toHaveLength(1);
    expect(o.lines[0]).toMatchObject({ qty: 10, unitPrice: 2800, delivered: 4 });
    expect(o.documents.map((d: { type: string }) => d.type).sort()).toEqual(['DELIVERY_NOTE', 'PO']);
    const text = JSON.stringify(o);
    for (const secret of ['purchasePrice', '2700', 'internal note', 'Client changed mind', 'supplier-invoice', 'internal.pdf', 'createdBy', 'history', 'events']) {
      expect([secret, text.includes(secret)]).toEqual([secret, false]);
    }

    // Another client's order or document: not found, never shown.
    await as(portal).get(`/portal/orders/${orderB}`).expect(404);
    await as(portal).get(`/portal/orders/${orderB}/documents/${docB}`).expect(404);
    await as(portal).get(`/portal/orders/${orderA}/documents/${docB}`).expect(404);
    const purchase = (await db.query(`SELECT d.id FROM order_documents d WHERE d."orderId" = $1 AND d.type = 'PURCHASE_INVOICE'`, [orderA]))[0].id;
    await as(portal).get(`/portal/orders/${orderA}/documents/${purchase}`).expect(404);

    const doc = await as(portal).get(`/portal/orders/${orderA}/documents/${o.documents[0].id}`).expect(200);
    expect(doc.get('Content-Type')).toContain('application/pdf');
  });

  it('downloads the order documents as one ZIP, client documents only', async () => {
    const res = await as(portal)
      .get(`/portal/orders/${orderA}/documents.zip`)
      .buffer(true)
      .parse((r, cb) => {
        const chunks: Buffer[] = [];
        r.on('data', (c: Buffer) => chunks.push(c));
        r.on('end', () => cb(null, Buffer.concat(chunks)));
      })
      .expect(200);
    const zip = await JSZip.loadAsync(res.body as Buffer);
    expect(Object.keys(zip.files).filter((n) => !zip.files[n].dir).sort()).toEqual(['DELIVERY_NOTE/dn-1.pdf', 'PO/po.pdf']);
  });

  it('gives the statement without guarantees, logs what was opened, and the admin sees it', async () => {
    const st = (await as(portal).get('/portal/statement').expect(200)).body;
    expect(st).toMatchObject({ opening: 20000, closing: 52200, pending: [expect.objectContaining({ reference: 'CHQ-1' })] });
    expect(st.guarantees).toBeUndefined();
    await as(portal).get('/portal/statement/export').expect(200);

    const status = (await as(admin).get(`/clients/${clientA}/portal-account`).expect(200)).body;
    const actions = status.views.map((v: { action: string }) => v.action);
    expect(actions).toEqual(expect.arrayContaining(['SUMMARY', 'ORDERS', 'ORDER', 'DOCUMENT', 'DOCUMENTS_ZIP', 'STATEMENT', 'STATEMENT_EXPORT']));
    expect(status.views.find((v: { action: string }) => v.action === 'ORDER').ref).toBe('SO/26/000001');
    expect(status.lastSignIn).toBeTruthy();
  });

  it('replaces the account when the procurement contact changes, ending the old one at once', async () => {
    await as(admin).post(`/clients/${clientA}/portal-account/invite`, { name: 'New buyer', email: 'new@samman.com' }).expect(200);
    await as(portal).get('/portal/summary').expect(401); // the old session is over
    expect((await http().post('/auth/login').send({ identifier: 'buyer@samman.com', password: 'Samman-Steel-77' })).status).toBe(401);
    const users = await db.query(`SELECT email FROM users WHERE "clientId" = $1 AND "isActive"`, [clientA]);
    expect(users).toEqual([{ email: 'new@samman.com' }]);
    await as(admin).delete(`/clients/${clientA}/portal-account`).expect(204);
    expect((await as(admin).get(`/clients/${clientA}/portal-account`)).body.account).toBeNull();
  });

  it('keeps stamped balance confirmations internally, compares them with our balance, and reminds when old', async () => {
    const fileId = await upload('confirmation.pdf');
    await as(rep).post(`/clients/${clientA}/balance-confirmations`, { asOfDate: '2026-05-31', balance: 20000, receivedDate: '2026-05-01', fileId }).expect(400);
    await as(rep).post(`/clients/${clientA}/balance-confirmations`, { asOfDate: '2026-05-31', balance: 19000, receivedDate: '2026-06-05', fileId }).expect(201);
    const list = (await as(rep).get(`/clients/${clientA}/balance-confirmations`).expect(200)).body;
    expect(list[0]).toMatchObject({ balance: 19000, ourBalance: 20000, difference: -1000, file: { name: 'confirmation.pdf' } });
    await as(rep).get(`/files/${fileId}`).expect(200);

    // Older than 6 months (on 2026-11-30 the cutoff is 2026-05-30… the end of May passes, so move it back).
    await db.query(`UPDATE balance_confirmations SET "asOfDate" = '2026-03-31'`);
    const alerts = app.get(AlertsService);
    const repUser = await db.getRepository(User).findOneByOrFail({ email: 'rep@test.com' });
    const items = await alerts.collect(repUser, await alerts.settings());
    expect(items.filter((i) => i.section === 'confirmations').map((i) => [i.clientName, i.kind])).toEqual([['Al Samman', 'OLD'], ['Other Co', 'NONE']]);

    await as(rep).delete(`/clients/${clientA}/balance-confirmations/${list[0].id}`, { reason: 'Wrong scan' }).expect(204);
    expect((await as(rep).get(`/clients/${clientA}/balance-confirmations`)).body[0]).toMatchObject({ removedReason: 'Wrong scan', difference: null });
  });
});
