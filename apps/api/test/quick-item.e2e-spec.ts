import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module.js';
import { hashPassword } from '../src/auth/password.js';
import { configureApp } from '../src/setup.js';
import { Role, User } from '../src/users/user.entity.js';

describe('Adding a typed item from an order (e2e)', () => {
  let app: INestApplication;
  let rep: string[];
  let admin: string[];
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configureApp(moduleRef.createNestApplication());
    await app.init();
    const users = app.get(DataSource).getRepository(User);
    await users.save(users.create({ name: 'Rep', email: 'rep@test.com', passwordHash: await hashPassword('rep-pass-123'), role: Role.REP }));
    await users.save(users.create({ name: 'Admin', email: 'admin@test.com', passwordHash: await hashPassword('admin-pass-1'), role: Role.ADMIN }));
    rep = (await http().post('/auth/login').send({ identifier: 'rep@test.com', password: 'rep-pass-123' })).get('Set-Cookie')!;
    admin = (await http().post('/auth/login').send({ identifier: 'admin@test.com', password: 'admin-pass-1' })).get('Set-Cookie')!;
  });
  afterAll(() => app.close());

  it('adds it under "Others" once, with the category chosen, and lets a rep order it', async () => {
    const body = { name: '  Gypsum   board 12mm ', category: 'Gypsum', unit: 'PIECE' };
    await http().post('/variants/quick').set('Cookie', rep).send({ ...body, category: '' }).expect(400);
    const first = (await http().post('/variants/quick').set('Cookie', rep).send(body).expect(201)).body;
    expect(first).toMatchObject({ created: true, unit: 'PIECE', brand: { name: 'Others' }, product: { name: 'Gypsum board 12mm', category: 'Gypsum' } });
    const again = (await http().post('/variants/quick').set('Cookie', rep).send({ ...body, name: 'gypsum board 12mm' }).expect(201)).body;
    expect(again).toMatchObject({ id: first.id, created: false });

    const repId = (await http().get('/auth/me').set('Cookie', rep)).body.id;
    const client = (await http().post('/clients').set('Cookie', admin).send({ name: 'Walk-in', creditLimit: 100000, paymentTermsDays: 30, repId }).expect(201)).body.id;
    await http()
      .post('/orders')
      .set('Cookie', rep)
      .send({ number: 'SO/Q/1', clientId: client, orderDate: '2026-12-30', lines: [{ variantId: first.id, qty: 50, unitPrice: 22 }] })
      .expect(201);
  });
});
