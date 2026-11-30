import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module.js';
import { hashPassword } from '../src/auth/password.js';
import { configureApp } from '../src/setup.js';
import { Role, User } from '../src/users/user.entity.js';

describe('Admin dashboard (e2e)', () => {
  let app: INestApplication;
  let admin: string[];
  let rep: string[];

  const http = () => request(app.getHttpServer());
  const as = (cookie: string[]) => ({
    get: (url: string) => http().get(url).set('Cookie', cookie),
    post: (url: string, body?: object) => http().post(url).set('Cookie', cookie).send(body),
  });
  const login = async (identifier: string, password: string) =>
    (await http().post('/auth/login').send({ identifier, password })).get('Set-Cookie')!;
  const month = new Date().toISOString().slice(0, 7);
  const today = new Date().toISOString().slice(0, 10);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configureApp(moduleRef.createNestApplication());
    await app.init();
    const users = app.get(DataSource).getRepository(User);
    await users.save(users.create({ name: 'Admin', email: 'admin@test.com', passwordHash: await hashPassword('admin-pass-1'), role: Role.ADMIN }));
    admin = await login('admin@test.com', 'admin-pass-1');
    await as(admin).post('/users', { name: 'Rep One', email: 'rep@test.com', password: 'rep-pass-123', role: 'REP' }).expect(201);
    rep = await login('rep@test.com', 'rep-pass-123');
    const repId = (await as(rep).get('/auth/me')).body.id;
    const brand = (await as(admin).post('/brands', { name: 'Rajhi Steel' })).body.id;
    const product = (await as(admin).post('/products', { name: 'Rebar 12mm', category: 'Steel' })).body.id;
    const variant = (await as(admin).post('/variants', { productId: product, brandId: brand, unit: 'TON' })).body.id;
    const client = (await as(admin).post('/clients', { name: 'Al Samman', creditLimit: 1000000, paymentTermsDays: 30, repId })).body.id;
    await app.get(DataSource).query(`UPDATE clients SET status = 'ACTIVE'`);
    // 10 t at 2,800 with cost 2,700 (margin 1,000), and 5 t at 2,900 with no cost entered.
    await as(rep)
      .post('/orders', {
        number: 'SO/26/000001',
        clientId: client,
        orderDate: today,
        lines: [
          { variantId: variant, qty: 10, unitPrice: 2800, purchasePrice: 2700 },
          { variantId: variant, qty: 5, unitPrice: 2900 },
        ],
      })
      .expect(201);
    await as(rep).post(`/clients/${client}/payments`, { amount: 10000, date: today, method: 'TRANSFER', reference: 'TRX-1' }).expect(201);
  });

  afterAll(() => app.close());

  it('gives sales, margin (on costed lines) and collections month by month, admin only', async () => {
    await as(rep).get('/dashboard/admin').expect(403);
    const d = (await as(admin).get('/dashboard/admin?months=6').expect(200)).body;
    expect(d.months).toHaveLength(6);
    expect(d.months.at(-1)).toMatchObject({ month, orders: 1, sales: 42500, margin: 1000, marginPct: 3.6, collected: 10000 });
    expect(d.totals).toMatchObject({ sales: 42500, margin: 1000, costCoveragePct: 65.9 });
    expect(d.topBySales).toEqual([expect.objectContaining({ name: 'Al Samman', sales: 42500, rep: 'Rep One' })]);
    expect(d.reps.find((r: { name: string }) => r.name === 'Rep One')).toMatchObject({ clients: 1, sales: 42500, margin: 1000, collected: 10000 });
    expect(d.receivables.balance).toBeGreaterThan(0);
  });
});
