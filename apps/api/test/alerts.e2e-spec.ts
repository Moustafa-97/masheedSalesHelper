import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { localNow } from '../src/alerts/alert-settings.js';
import { AlertsService } from '../src/alerts/alerts.service.js';
import { MailService } from '../src/alerts/mail.service.js';
import { AppModule } from '../src/app.module.js';
import { hashPassword } from '../src/auth/password.js';
import { configureApp } from '../src/setup.js';
import { Role, User } from '../src/users/user.entity.js';

describe('Email alerts (e2e)', () => {
  let app: INestApplication;
  let mail: MailService;
  let alerts: AlertsService;
  let db: DataSource;
  let admin: string[];
  let rep: string[];
  let other: string[];
  let client: string;
  let otherClient: string;

  const http = () => request(app.getHttpServer());
  const as = (cookie: string[]) => ({
    get: (url: string) => http().get(url).set('Cookie', cookie),
    post: (url: string, body?: object) => http().post(url).set('Cookie', cookie).send(body),
    put: (url: string, body?: object) => http().put(url).set('Cookie', cookie).send(body),
  });
  const login = async (identifier: string, password: string) =>
    (await http().post('/auth/login').send({ identifier, password })).get('Set-Cookie')!;
  const inDays = (n: number) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configureApp(moduleRef.createNestApplication());
    await app.init();
    mail = app.get(MailService);
    alerts = app.get(AlertsService);
    db = app.get(DataSource);
    const users = db.getRepository(User);
    await users.save(users.create({ name: 'Admin', email: 'admin@test.com', passwordHash: await hashPassword('admin-pass-1'), role: Role.ADMIN }));
    admin = await login('admin@test.com', 'admin-pass-1');
    for (const [name, email] of [['Rep', 'rep@test.com'], ['Other', 'other@test.com']]) {
      await as(admin).post('/users', { name, email, password: 'rep-pass-123', role: 'REP' }).expect(201);
    }
    rep = await login('rep@test.com', 'rep-pass-123');
    other = await login('other@test.com', 'rep-pass-123');
    const repId = (await as(rep).get('/auth/me')).body.id;
    const otherId = (await as(other).get('/auth/me')).body.id;
    client = (await as(admin).post('/clients', { name: 'Al Khalig', creditLimit: 100000, openingBalance: 80000, paymentTermsDays: 45, repId })).body.id;
    otherClient = (await as(admin).post('/clients', { name: 'Other Co', creditLimit: 100000, openingBalance: 10000, paymentTermsDays: 45, repId: otherId })).body.id;
    await db.query(`UPDATE clients SET status = 'ACTIVE'`);
  });

  afterAll(() => app.close());

  it('keeps the settings, admin-only changes, starting at 8:30 with 3-day reminders', async () => {
    const s = (await as(rep).get('/alerts/settings').expect(200)).body;
    expect(s.alerts).toMatchObject({ digestTime: '08:30', quoteFollowUpDays: 3, staleOrderDays: 3, chequeDaysBefore: 3, creditSteps: [50, 75, 90] });
    expect(s.mail).toMatchObject({ provider: 'log', configured: false });
    await as(rep).put('/alerts/settings', { alerts: s.alerts }).expect(403);
    await as(admin).put('/alerts/settings', { alerts: { ...s.alerts, digestTime: '25:00' } }).expect(400);
    const saved = (await as(admin).put('/alerts/settings', { alerts: { ...s.alerts, digestTime: '07:45', creditSteps: [90, 50, 75], balanceConfirmation: false } }).expect(200)).body;
    expect(saved.alerts).toMatchObject({ digestTime: '07:45', creditSteps: [50, 75, 90] });
  });

  it("collects each rep's own follow-ups, everyone's for the admin", async () => {
    // A cheque due in 2 days, another in 10 (outside the 3 days).
    await as(rep).post(`/clients/${client}/payments`, { amount: 5000, date: inDays(0), method: 'CHEQUE', dueDate: inDays(2) }).expect(201);
    await as(rep).post(`/clients/${client}/payments`, { amount: 7000, date: inDays(0), method: 'CHEQUE', dueDate: inDays(10) }).expect(201);
    // A quotation sent 4 days ago with no reply.
    const q = (
      await as(rep).post('/quotations', { clientId: client, date: inDays(-4), terms: '- Payment: Cash.', lines: [{ name: 'Cement', unit: 'BAG', qty: 100, unitPrice: 14 }] })
    ).body;
    await as(rep).put(`/quotations/${q.id}/status`, { status: 'SENT' }).expect(200);
    await db.query(`UPDATE quotations SET "sentAt" = now() - interval '4 days'`);
    await db.query(`UPDATE quotation_events SET "createdAt" = now() - interval '4 days'`);

    const mine = (await as(rep).get('/alerts/today').expect(200)).body;
    const sections = mine.map((i: { section: string; kind: string }) => `${i.section}:${i.kind}`);
    expect(sections).toEqual(expect.arrayContaining(['credit:USAGE', 'cheques:CHEQUE_DUE', 'quotes:NO_REPLY']));
    expect(mine.filter((i: { section: string }) => i.section === 'cheques')).toHaveLength(1);
    expect(mine.find((i: { section: string }) => i.section === 'credit')).toMatchObject({ clientName: 'Al Khalig', pct: 80 });
    expect((await as(other).get('/alerts/today')).body).toEqual([]); // 10% used, nothing to do
    expect((await as(admin).get('/alerts/today')).body.length).toBe(mine.length);
  });

  it('sends the morning summary once a day per user, in their language', async () => {
    mail.outbox.length = 0;
    const s = await alerts.settings();
    const today = localNow().date;
    await alerts.sendDigests(s, today);
    await alerts.sendDigests(s, today); // a second run the same day sends nothing
    const digests = mail.outbox.filter((m) => m.kind === 'DIGEST');
    expect(digests.map((m) => m.to).sort()).toEqual(['admin@test.com', 'rep@test.com']); // nothing for the other rep
    const toRep = digests.find((m) => m.to === 'rep@test.com')!;
    expect(toRep.subject).toContain('ملخص اليوم');
    expect(toRep.html).toContain('dir="rtl"');
    expect(toRep.html).toContain('/quotations/');
    const log = (await as(admin).get('/alerts/log').expect(200)).body;
    expect(log.filter((l: { kind: string; status: string }) => l.kind === 'DIGEST' && l.status === 'SENT')).toHaveLength(2);
    expect((await as(rep).get('/alerts/log')).body.every((l: { to: string }) => l.to === 'rep@test.com')).toBe(true);
  });

  it('emails at once when a client crosses the urgent step or a cheque bounces, once', async () => {
    mail.outbox.length = 0;
    const s = await alerts.settings();
    await alerts.instantChecks(s); // first look: 80% is below 90, nothing urgent
    expect(mail.outbox).toHaveLength(0);

    await db.query(`UPDATE clients SET "openingBalance" = 95000 WHERE id = $1`, [client]);
    await alerts.instantChecks(s);
    await alerts.instantChecks(s); // still 95%: no second email
    const urgent = mail.outbox.filter((m) => m.kind === 'INSTANT');
    expect(urgent.map((m) => m.to).sort()).toEqual(['admin@test.com', 'rep@test.com']);
    expect(urgent[0].text).toContain('95%');

    // Back under, then over again: alerts again.
    await db.query(`UPDATE clients SET "openingBalance" = 40000 WHERE id = $1`, [client]);
    await alerts.instantChecks(s);
    await db.query(`UPDATE clients SET "openingBalance" = 92000 WHERE id = $1`, [client]);
    mail.outbox.length = 0;
    await alerts.instantChecks(s);
    expect(mail.outbox.filter((m) => m.kind === 'INSTANT')).toHaveLength(2);

    // A bounced cheque of the other rep's client: that rep and the admin.
    mail.outbox.length = 0;
    const cheque = (await as(other).post(`/clients/${otherClient}/payments`, { amount: 3000, date: inDays(0), method: 'CHEQUE', dueDate: inDays(1) })).body;
    await as(other).put(`/clients/${otherClient}/payments/${cheque.id}/status`, { status: 'BOUNCED', reason: 'No funds' }).expect(200);
    await alerts.instantChecks(s);
    await alerts.instantChecks(s);
    const bounced = mail.outbox.filter((m) => m.kind === 'INSTANT');
    expect(bounced.map((m) => m.to).sort()).toEqual(['admin@test.com', 'other@test.com']);
    expect(bounced[0].html).toContain('Other Co');
  });

  it('escapes what was typed, so a client name cannot inject anything into the email', async () => {
    await db.query(`UPDATE clients SET name = '<img src=x onerror=alert(1)>' WHERE id = $1`, [client]);
    const items = await alerts.collect((await db.getRepository(User).findOneByOrFail({ email: 'rep@test.com' })), await alerts.settings());
    const html = alerts.renderHtml('en', items);
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
  });

  it('sends a test email to me', async () => {
    mail.outbox.length = 0;
    await as(rep).post('/alerts/test').expect(200);
    expect(mail.outbox).toEqual([expect.objectContaining({ to: 'rep@test.com', kind: 'TEST' })]);
  });
});
