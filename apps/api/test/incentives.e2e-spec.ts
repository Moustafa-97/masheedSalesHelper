import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module.js';
import { hashPassword } from '../src/auth/password.js';
import { configureApp } from '../src/setup.js';
import { Role, User } from '../src/users/user.entity.js';

describe('Sales incentives (e2e)', () => {
  let app: INestApplication;
  let admin: string[];
  let rep: string[];
  let other: string[];
  let repId: string;

  const http = () => request(app.getHttpServer());
  const as = (cookie: string[]) => ({
    get: (url: string) => http().get(url).set('Cookie', cookie),
    post: (url: string, body?: object) => http().post(url).set('Cookie', cookie).send(body),
    put: (url: string, body?: object) => http().put(url).set('Cookie', cookie).send(body),
  });
  const login = async (identifier: string, password: string) =>
    (await http().post('/auth/login').send({ identifier, password })).get('Set-Cookie')!;
  const Q1 = 'from=2026-01-01&to=2026-03-31';

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configureApp(moduleRef.createNestApplication());
    await app.init();
    const db = app.get(DataSource);
    const users = db.getRepository(User);
    await users.save(users.create({ name: 'Admin', email: 'admin@test.com', passwordHash: await hashPassword('admin-pass-1'), role: Role.ADMIN }));
    admin = await login('admin@test.com', 'admin-pass-1');
    await as(admin).post('/users', { name: 'Rep', email: 'rep@test.com', password: 'rep-pass-123', role: 'REP' }).expect(201);
    await as(admin).post('/users', { name: 'Other', email: 'other@test.com', password: 'Second-rep-pass-9', role: 'REP' }).expect(201);
    rep = await login('rep@test.com', 'rep-pass-123');
    other = await login('other@test.com', 'Second-rep-pass-9');
    repId = (await as(rep).get('/auth/me')).body.id;

    const brand = (await as(admin).post('/brands', { name: 'Rajhi Steel' })).body.id;
    const steelProduct = (await as(admin).post('/products', { name: 'Rebar 12mm', category: 'Steel' })).body.id;
    const cementProduct = (await as(admin).post('/products', { name: 'OPC', category: 'Grey Cement' })).body.id;
    const steel = (await as(admin).post('/variants', { productId: steelProduct, brandId: brand, unit: 'TON' })).body.id;
    const cement = (await as(admin).post('/variants', { productId: cementProduct, brandId: brand, unit: 'BAG' })).body.id;
    const client = (await as(admin).post('/clients', { name: 'Builder', creditLimit: 10_000_000, paymentTermsDays: 60, overdueStopDays: 0, repId })).body.id;
    const order = (number: string, orderDate: string, lines: object[]) =>
      as(rep).post('/orders', { number, clientId: client, orderDate, lines }).expect(201);

    // Q1: 1,000,000 of cement (counts on sale) and 1,000,000 of steel (counts when collected).
    await order('C-1', '2026-01-15', [{ variantId: cement, qty: 100000, unitPrice: 10 }]);
    await order('S-1', '2026-02-01', [{ variantId: steel, qty: 400, unitPrice: 2500 }]);
    // Q2: a mixed order, half steel.
    await order('M-1', '2026-04-10', [{ variantId: steel, qty: 40, unitPrice: 2500 }, { variantId: cement, qty: 10000, unitPrice: 10 }]);

    // Payments, oldest debts first: the first 1,150,000 pays the cement order (no steel), the next pays the steel order.
    const pay = (amount: number, date: string) => as(rep).post(`/clients/${client}/payments`, { amount, date, method: 'TRANSFER' }).expect(201);
    await pay(1_150_000, '2026-02-10');
    await pay(1_150_000, '2026-03-20');
    await pay(115_000, '2026-04-20'); // pays half of M-1: 57,500 of it steel
    // A write-off settles the rest of M-1 but earns nothing.
    await as(admin).post(`/clients/${client}/write-offs`, { amount: 115_000, date: '2026-05-01', approvedBy: 'GM', reason: 'Agreed to drop' }).expect(201);
  });

  afterAll(() => app.close());

  it('gives 0.2% of non-steel sales and 0.2% of steel collections, excl. VAT', async () => {
    const r = (await as(rep).get(`/incentives?${Q1}`).expect(200)).body;
    expect(r.rates).toEqual({ salesRate: 0.002, steelCollectionRate: 0.002 });
    expect(r.reps).toHaveLength(1);
    const me = r.reps[0];
    expect(me).toMatchObject({ nonSteelSales: 1_000_000, salesIncentive: 2000, steelCollections: 1_000_000, collectionIncentive: 2000, total: 4000 });
    expect(me.collections).toEqual([expect.objectContaining({ date: '2026-03-20', steel: 1_150_000, steelExVat: 1_000_000, orders: ['S-1'] })]);
  });

  it('splits a payment on a mixed order and leaves write-offs out', async () => {
    const r = (await as(rep).get('/incentives?from=2026-04-01&to=2026-06-30').expect(200)).body.reps[0];
    expect(r.nonSteelSales).toBe(100_000);
    expect(r.steelCollections).toBe(50_000);
    expect(r.collections).toHaveLength(1);
    expect(r.total).toBe(300);
  });

  it('shows each rep only their own; admins see everyone and set the rates', async () => {
    await as(other).get(`/incentives?${Q1}&repId=${repId}`).expect(403);
    expect((await as(other).get(`/incentives?${Q1}`).expect(200)).body.reps[0]).toMatchObject({ rep: { name: 'Other' }, total: 0 });
    await as(rep).put('/incentives/rates', { salesRate: 0.01, steelCollectionRate: 0.01 }).expect(403);
    await as(admin).put('/incentives/rates', { salesRate: 0.003, steelCollectionRate: 0.002 }).expect(200);
    const all = (await as(admin).get(`/incentives?${Q1}`).expect(200)).body;
    expect(all.reps.find((x: { rep: { id: string } }) => x.rep.id === repId)).toMatchObject({ salesIncentive: 3000, collectionIncentive: 2000 });
  });
});
