import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import JSZip from 'jszip';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { AppModule } from '../src/app.module.js';
import { hashPassword } from '../src/auth/password.js';
import { configureApp } from '../src/setup.js';
import { Role, User } from '../src/users/user.entity.js';

describe('Client backup, delete and restore (e2e)', () => {
  let app: INestApplication;
  let db: DataSource;
  let admin: string[];
  let rep: string[];
  let client: string;
  let other: string;
  let order: string;
  let fileId: string;
  let backup: Buffer;

  const http = () => request(app.getHttpServer());
  const as = (cookie: string[]) => ({
    get: (url: string) => http().get(url).set('Cookie', cookie),
    post: (url: string, body?: object) => http().post(url).set('Cookie', cookie).send(body),
    delete: (url: string, body?: object) => http().delete(url).set('Cookie', cookie).send(body),
  });
  const login = async (identifier: string, password: string) =>
    (await http().post('/auth/login').send({ identifier, password })).get('Set-Cookie')!;
  const binary = (res: request.Response, cb: (err: Error | null, body: Buffer) => void) => {
    const chunks: Buffer[] = [];
    res.on('data', (c: Buffer) => chunks.push(c));
    res.on('end', () => cb(null, Buffer.concat(chunks)));
  };
  const count = async (sql: string, params: unknown[] = []) => Number((await db.query(sql, params))[0].n);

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
    const variant = (await as(admin).post('/variants', { productId: product, brandId: brand, unit: 'TON' })).body.id;
    client = (await as(admin).post('/clients', { name: 'Al Samman', code: 'B2B-722', creditLimit: 500000, openingBalance: 20000, paymentTermsDays: 30, repId })).body.id;
    other = (await as(admin).post('/clients', { name: 'Other Co', creditLimit: 500000, paymentTermsDays: 30, repId })).body.id;

    order = (
      await as(rep)
        .post('/orders', { number: 'SO/26/000001', clientId: client, orderDate: '2026-11-20', lines: [{ variantId: variant, qty: 10, unitPrice: 2800 }] })
        .expect(201)
    ).body.id;
    fileId = (
      await http().post('/files').set('Cookie', rep).attach('file', Buffer.from('%PDF-1.4 po'), { filename: 'po.pdf', contentType: 'application/pdf' }).expect(201)
    ).body.id;
    await as(rep).post(`/orders/${order}/documents`, { fileId, type: 'PO' }).expect(201);
    await as(rep).post(`/clients/${client}/payments`, { amount: 5000, date: '2026-11-21', method: 'TRANSFER' }).expect(201);
    await as(rep).post(`/clients/${client}/guarantees`, { type: 'EPN', amount: 100000, date: '2026-11-01' }).expect(201);
    await as(rep).post('/orders', { number: 'SO/26/000002', clientId: other, orderDate: '2026-11-20', lines: [{ variantId: variant, qty: 1, unitPrice: 2800 }] }).expect(201);
  });

  afterAll(() => app.close());

  it('lets only admins back up, delete or restore', async () => {
    await as(rep).get(`/clients/${client}/backup`).expect(403);
    await as(rep).delete(`/clients/${client}`, { confirmName: 'Al Samman' }).expect(403);
    await http().post('/clients/restore').set('Cookie', rep).attach('file', Buffer.from('x'), 'b.zip').expect(403);
  });

  it('downloads every record and file of the client in one zip', async () => {
    const res = await as(admin).get(`/clients/${client}/backup`).buffer(true).parse(binary).expect(200);
    expect(res.headers['content-type']).toBe('application/zip');
    expect(res.headers['content-disposition']).toContain('client-B2B-722-');
    backup = res.body as Buffer;
    const zip = await JSZip.loadAsync(backup);
    const json = JSON.parse(await zip.file('backup.json')!.async('string'));
    expect(json.client).toMatchObject({ name: 'Al Samman', code: 'B2B-722' });
    expect(json.tables.orders).toHaveLength(1);
    expect(json.tables.payments).toHaveLength(1);
    expect(json.tables.client_guarantees).toHaveLength(1);
    expect(json.tables.files).toHaveLength(1);
    expect(await zip.file(json.files[fileId])!.async('string')).toBe('%PDF-1.4 po');
    // Nothing of the other client.
    expect(JSON.stringify(json)).not.toContain('SO/26/000002');
  });

  it('deletes the client with everything, only when its name is typed', async () => {
    await as(admin).delete(`/clients/${client}`, { confirmName: 'Al Saman' }).expect(400);
    const res = await as(admin).delete(`/clients/${client}`, { confirmName: 'Al Samman' }).expect(200);
    expect(res.body).toEqual({ deleted: 'Al Samman', files: 1 });
    await as(admin).get(`/clients/${client}`).expect(404);
    expect(await count(`SELECT count(*) n FROM orders WHERE "clientId" = $1`, [client])).toBe(0);
    expect(await count(`SELECT count(*) n FROM files WHERE id = $1`, [fileId])).toBe(0);
    // The other client is untouched.
    expect(await count(`SELECT count(*) n FROM orders WHERE "clientId" = $1`, [other])).toBe(1);
  });

  it('restores the client from its backup, with the same balance and documents', async () => {
    await http().post('/clients/restore').set('Cookie', admin).attach('file', Buffer.from('not a zip'), 'b.zip').expect(400);
    const res = await http().post('/clients/restore').set('Cookie', admin).attach('file', backup, 'backup.zip').expect(201);
    expect(res.body).toMatchObject({ restored: 'Al Samman', id: client, orders: 1, payments: 1, files: 1 });

    const account = (await as(admin).get(`/clients/${client}/account`).expect(200)).body;
    expect(account).toMatchObject({ openingBalance: 20000, ordersTotal: 32200, paid: 5000, balance: 47200, guarantees: 100000 });
    const o = (await as(admin).get(`/orders/${order}`).expect(200)).body;
    expect(o.documents[0].file.id).toBe(fileId);
    const file = await as(admin).get(`/files/${fileId}`).buffer(true).parse(binary).expect(200);
    expect((file.body as Buffer).toString()).toBe('%PDF-1.4 po');
    // The rep still owns the client.
    expect((await as(rep).get(`/clients/${client}`).expect(200)).body.name).toBe('Al Samman');

    // Only once.
    await http().post('/clients/restore').set('Cookie', admin).attach('file', backup, 'backup.zip').expect(409);
  });

  it('refuses a backup whose files are not what they claim', async () => {
    const zip = await JSZip.loadAsync(backup);
    const json = JSON.parse(await zip.file('backup.json')!.async('string'));
    json.tables.clients[0].id = '11111111-1111-4111-8111-111111111111';
    json.tables.clients[0].code = 'X-1';
    json.tables.orders = [];
    zip.file('backup.json', JSON.stringify(json));
    zip.file(json.files[fileId], '<script>alert(1)</script>');
    const bad = await zip.generateAsync({ type: 'nodebuffer' });
    await http().post('/clients/restore').set('Cookie', admin).attach('file', bad, 'bad.zip').expect(400);
    expect(await count(`SELECT count(*) n FROM clients WHERE code = 'X-1'`)).toBe(0);
  });
});
