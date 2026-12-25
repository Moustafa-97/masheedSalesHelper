import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module.js';
import { hashPassword } from '../src/auth/password.js';
import { configureApp } from '../src/setup.js';
import { Role, User } from '../src/users/user.entity.js';

describe('Debt write-off and statuses set by an admin (e2e)', () => {
  let app: INestApplication;
  let db: DataSource;
  let admin: string[];
  let rep: string[];
  let client: string;
  let variant: string;
  let order: string;

  const http = () => request(app.getHttpServer());
  const as = (cookie: string[]) => ({
    get: (url: string) => http().get(url).set('Cookie', cookie),
    post: (url: string, body?: object) => http().post(url).set('Cookie', cookie).send(body),
    put: (url: string, body?: object) => http().put(url).set('Cookie', cookie).send(body),
    delete: (url: string, body?: object) => http().delete(url).set('Cookie', cookie).send(body),
  });
  const login = async (identifier: string, password: string) =>
    (await http().post('/auth/login').send({ identifier, password })).get('Set-Cookie')!;

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configureApp(moduleRef.createNestApplication());
    await app.init();
    db = app.get(DataSource);
    const users = db.getRepository(User);
    await users.save(users.create({ name: 'Admin', email: 'admin@test.com', passwordHash: await hashPassword('admin-pass-1'), role: Role.ADMIN }));
    admin = await login('admin@test.com', 'admin-pass-1');
    await as(admin).post('/users', { name: 'Rep', email: 'rep@test.com', password: 'rep-pass-123', role: 'REP' }).expect(201);
    rep = await login('rep@test.com', 'rep-pass-123');
    const repId = (await as(rep).get('/auth/me')).body.id;
    const brand = (await as(admin).post('/brands', { name: 'Rajhi Steel' })).body.id;
    const product = (await as(admin).post('/products', { name: 'Rebar 12mm', category: 'Steel' })).body.id;
    variant = (await as(admin).post('/variants', { productId: product, brandId: brand, unit: 'TON' })).body.id;
    client = (await as(admin).post('/clients', { name: 'Disputed Co', creditLimit: 100000, paymentTermsDays: 30, repId })).body.id;
    order = (
      await as(rep)
        .post('/orders', { number: 'SO/OLD/1', clientId: client, orderDate: '2026-01-10', lines: [{ variantId: variant, qty: 20, unitPrice: 2800 }] })
        .expect(201)
    ).body.id;
    await as(rep).post(`/clients/${client}/payments`, { amount: 10000, date: '2026-02-01', method: 'TRANSFER' }).expect(201);
  });

  afterAll(() => app.close());

  it('stops new orders while the old balance is overdue', async () => {
    const credit = (await as(admin).get(`/clients/${client}/credit`).expect(200)).body;
    expect(credit.account.balance).toBe(54400); // 56,000 + 15% − 10,000
    expect(credit.profile.overdueStop).toBe(true);
    const r = await as(rep).post('/orders', { number: 'SO/NEW/1', clientId: client, orderDate: '2026-12-20', lines: [{ variantId: variant, qty: 1, unitPrice: 2800 }] });
    expect(r.status).toBe(422);
    expect(r.body.code).toBe('OVERDUE');
  });

  it('writes the debt off (admin only): balance zero, not a collection, orders allowed again', async () => {
    const body = { amount: 54400, date: '2026-12-25', approvedBy: 'Ali Gamil', reason: 'Invoice dispute settled: start from zero' };
    await as(rep).post(`/clients/${client}/write-offs`, body).expect(403);
    await as(rep).post(`/clients/${client}/payments`, { amount: 100, date: '2026-12-25', method: 'WRITE_OFF' }).expect(400);
    await as(admin).post(`/clients/${client}/write-offs`, { ...body, reason: '' }).expect(400);
    const w = (await as(admin).post(`/clients/${client}/write-offs`, body).expect(201)).body;
    expect(w).toMatchObject({ method: 'WRITE_OFF', status: 'RECEIVED', approvedBy: 'Ali Gamil', notes: body.reason });

    const credit = (await as(admin).get(`/clients/${client}/credit`).expect(200)).body;
    expect(credit.account).toMatchObject({ paid: 10000, writtenOff: 54400, balance: 0, available: 100000 });
    expect(credit.profile).toMatchObject({ overdue: 0, overdueStop: false, avgCollectionDays: null });

    const st = (await as(admin).get(`/clients/${client}/statement`).expect(200)).body;
    expect(st.entries.at(-1)).toMatchObject({ type: 'PAYMENT', description: 'WRITE_OFF', credit: 54400, balance: 0 });

    // Not money collected.
    const dash = (await as(admin).get('/dashboard/admin?months=12').expect(200)).body;
    expect(JSON.stringify(dash)).not.toContain('64400');

    await as(rep).post('/orders', { number: 'SO/NEW/1', clientId: client, orderDate: '2026-12-26', lines: [{ variantId: variant, qty: 1, unitPrice: 2800 }] }).expect(201);

    // Only an admin can undo it.
    await as(rep).delete(`/clients/${client}/payments/${w.id}`, { reason: 'mistake' }).expect(403);
  });

  it('lets an admin mark an old order delivered without its documents, and keeps it so', async () => {
    await as(rep).put(`/orders/${order}/status`, { status: 'DELIVERED' }).expect(409); // documents missing
    await as(rep).post(`/orders/${order}/force-status`, { status: 'DELIVERED', reason: 'Delivered in 2026' }).expect(403);
    await as(admin).post(`/orders/${order}/force-status`, { status: 'DELIVERED', reason: '' }).expect(400);
    const o = (await as(admin).post(`/orders/${order}/force-status`, { status: 'DELIVERED', reason: 'Delivered in 2026, papers with accounts' }).expect(201)).body;
    expect(o).toMatchObject({ status: 'DELIVERED', statusForcedReason: 'Delivered in 2026, papers with accounts' });
    expect(o.statusForcedAt).toBeTruthy();
    expect(o.events.some((e: { type: string; data: { to: string } }) => e.type === 'STATUS_FORCED' && e.data.to === 'DELIVERED')).toBe(true);

    // Recording a partial delivery afterwards doesn't pull it back.
    const lineId = o.lines[0].id;
    await as(rep).post(`/orders/${order}/deliveries`, { date: '2026-12-25', lines: [{ orderLineId: lineId, qty: 5 }] }).expect(201);
    expect((await as(rep).get(`/orders/${order}`)).body.status).toBe('DELIVERED');

    // Handed back to the automatic rules: it follows its documents again.
    const back = (await as(admin).post(`/orders/${order}/force-status`, { status: null, reason: 'Back to normal' }).expect(201)).body;
    expect(back.statusForcedAt).toBeNull();
    expect(back.status).toBe('IN_TRANSIT'); // documents still missing
  });
});
