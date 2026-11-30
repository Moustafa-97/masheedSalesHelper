import { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { DataSource } from 'typeorm';
import { MailService } from '../src/alerts/mail.service.js';
import { AppModule } from '../src/app.module.js';
import { hashPassword, passwordProblem } from '../src/auth/password.js';
import { contentMatches } from '../src/orders/file-storage.js';
import { checkProductionConfig, configureApp, internalKeyCheck } from '../src/setup.js';
import { Role, User } from '../src/users/user.entity.js';

describe('Security (e2e)', () => {
  let app: INestApplication;
  let mail: MailService;
  let admin: string[];

  const http = () => request(app.getHttpServer());
  const login = (identifier: string, password: string, cookies: string[] = []) =>
    http().post('/auth/login').set('Cookie', cookies).send({ identifier, password });
  const cookie = (res: request.Response, name: string) =>
    (res.get('Set-Cookie') ?? []).find((c) => c.startsWith(`${name}=`) && !c.startsWith(`${name}=;`));
  const lastCode = () => mail.outbox.at(-1)!.text.slice(0, 6);

  beforeAll(async () => {
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] }).compile();
    app = configureApp(moduleRef.createNestApplication());
    await app.init();
    mail = app.get(MailService);
    const users = app.get(DataSource).getRepository(User);
    await users.save(
      users.create({ name: 'Admin', email: 'admin@test.com', passwordHash: await hashPassword('admin-pass-1'), role: Role.ADMIN }),
    );
    admin = (await login('admin@test.com', 'admin-pass-1')).get('Set-Cookie')!;
    await http().post('/users').set('Cookie', admin).send({ name: 'Rep', email: 'rep@test.com', password: 'rep-pass-123', role: 'REP' }).expect(201);
  });

  afterAll(() => app.close());

  it('refuses weak passwords', async () => {
    expect(passwordProblem('short1')).toMatch(/10 characters/);
    expect(passwordProblem('password123')).toMatch(/common/);
    expect(passwordProblem('aaaaaaaaaaaa')).toMatch(/easy/);
    expect(passwordProblem('moustafa-2026!', { email: 'moustafa@masheed.com' })).toMatch(/email/);
    expect(passwordProblem('Riyadh-Rebar-48')).toBeNull();
    await http().post('/users').set('Cookie', admin).send({ name: 'X', email: 'x@test.com', password: '12345678910', role: 'REP' }).expect(400);
  });

  it('locks a login after 5 wrong passwords, the same way for an unknown one, and warns the owner', async () => {
    for (let i = 0; i < 5; i++) await login('rep@test.com', 'wrong-password-x').expect(401);
    const locked = await login('rep@test.com', 'rep-pass-123').expect(429); // even the right password
    expect(locked.body).toMatchObject({ code: 'LOCKED' });
    expect(mail.outbox.some((m) => m.to === 'rep@test.com' && m.kind === 'SECURITY')).toBe(true);

    for (let i = 0; i < 5; i++) await login('nobody@test.com', 'wrong-password-x').expect(401);
    expect((await login('nobody@test.com', 'whatever-123')).body).toMatchObject({ code: 'LOCKED' });

    const events = (await http().get('/auth/logins').set('Cookie', admin).expect(200)).body;
    expect(events.filter((e: { outcome: string }) => e.outcome === 'BAD_PASSWORD').length).toBe(10);
    await app.get(DataSource).query('DELETE FROM login_throttle');
  });

  it('ends every session on a password change, and on "sign out everywhere"', async () => {
    const a = (await login('rep@test.com', 'rep-pass-123').expect(200)).get('Set-Cookie')!;
    const b = (await login('rep@test.com', 'rep-pass-123').expect(200)).get('Set-Cookie')!;
    await http().post('/auth/change-password').set('Cookie', a).send({ currentPassword: 'rep-pass-123', newPassword: 'short' }).expect(400);
    const changed = await http()
      .post('/auth/change-password')
      .set('Cookie', a)
      .send({ currentPassword: 'rep-pass-123', newPassword: 'Riyadh-Rebar-48' })
      .expect(204);
    await http().get('/auth/me').set('Cookie', b).expect(401); // the other device is out
    const fresh = [cookie(changed, 'access_token')!];
    await http().get('/auth/me').set('Cookie', fresh).expect(200); // this one continues

    await http().post('/auth/sign-out-everywhere').set('Cookie', fresh).expect(204);
    await http().get('/auth/me').set('Cookie', fresh).expect(401);
  });

  it('asks for an emailed code on an untrusted browser when two-step sign-in is on', async () => {
    const rep = (await login('rep@test.com', 'Riyadh-Rebar-48').expect(200)).get('Set-Cookie')!;
    await http().post('/auth/two-factor').set('Cookie', rep).send({ enabled: true, password: 'wrong' }).expect(400);
    await http().post('/auth/two-factor').set('Cookie', rep).send({ enabled: true, password: 'Riyadh-Rebar-48' }).expect(200);

    const step1 = await login('rep@test.com', 'Riyadh-Rebar-48').expect(200);
    expect(step1.body).toMatchObject({ needsCode: true, sentTo: 're•••@test.com' });
    expect(cookie(step1, 'access_token')).toBeUndefined(); // no session yet
    const code = lastCode();
    expect(mail.outbox.at(-1)).toMatchObject({ to: 'rep@test.com', kind: 'LOGIN_CODE' });

    const wrong = code === '000000' ? '111111' : '000000';
    await http().post('/auth/login/verify').send({ challengeId: step1.body.challengeId, code: wrong }).expect(400);
    const ok = await http().post('/auth/login/verify').send({ challengeId: step1.body.challengeId, code, trustDevice: true }).expect(200);
    const device = cookie(ok, 'trusted_device')!;
    expect(device).toMatch(/HttpOnly/i);
    // Used once.
    await http().post('/auth/login/verify').send({ challengeId: step1.body.challengeId, code }).expect(400);

    // The trusted browser signs in with the password only; another browser needs a code again.
    const trusted = await login('rep@test.com', 'Riyadh-Rebar-48', [device.split(';')[0]]).expect(200);
    expect(trusted.body.needsCode).toBeUndefined();
    expect((await login('rep@test.com', 'Riyadh-Rebar-48').expect(200)).body.needsCode).toBe(true);

    // Five wrong codes and the challenge is gone.
    const step = (await login('rep@test.com', 'Riyadh-Rebar-48')).body;
    for (let i = 0; i < 5; i++) await http().post('/auth/login/verify').send({ challengeId: step.challengeId, code: '999999' === lastCode() ? '888888' : '999999' });
    const after = await http().post('/auth/login/verify').send({ challengeId: step.challengeId, code: lastCode() }).expect(400);
    expect(after.body.code).toBe('CODE_EXPIRED');

    const sec = (await http().get('/auth/security').set('Cookie', [cookie(trusted, 'access_token')!]).expect(200)).body;
    expect(sec).toMatchObject({ twoFactor: true, devices: [expect.objectContaining({ ip: expect.anything() })] });
    expect(sec.devices[0].tokenHash).toBeUndefined();
  });

  it('refuses changes from another site and files whose content lies about their type', async () => {
    await http().patch('/auth/me').set('Cookie', admin).set('Origin', 'https://evil.example').send({ jobTitle: 'x' }).expect(403);
    await http().patch('/auth/me').set('Cookie', admin).set('Origin', 'http://localhost:3000').send({ jobTitle: 'Engineer' }).expect(200);
    const res = await http()
      .post('/files')
      .set('Cookie', admin)
      .attach('file', Buffer.from('<html><script>alert(1)</script></html>'), { filename: 'invoice.pdf', contentType: 'application/pdf' })
      .expect(400);
    expect(res.body.message).toMatch(/content/);
    expect(contentMatches(Buffer.from('%PDF-1.7 ...'), 'application/pdf')).toBe(true);
    const health = await http().get('/health').expect(200);
    expect(health.get('X-Content-Type-Options')).toBe('nosniff');
    expect(health.get('X-Powered-By')).toBeUndefined();
  });

  it('refuses to start in production with unsafe settings', () => {
    expect(() => checkProductionConfig({ NODE_ENV: 'production', COOKIE_SECURE: 'false', WEB_ORIGIN: 'http://x', JWT_SECRET: 'change-me' })).toThrow(
      /COOKIE_SECURE[\s\S]*WEB_ORIGIN[\s\S]*JWT_SECRET[\s\S]*INTERNAL_KEY/,
    );
    expect(() =>
      checkProductionConfig({
        NODE_ENV: 'production',
        COOKIE_SECURE: 'true',
        WEB_ORIGIN: 'https://sales.example.com',
        JWT_SECRET: 'k3Jd9fL2mQ8vX1zR7tY4wB6nH0cP5sA2eG9uI3oK',
        INTERNAL_KEY: 'q8Vt2LmX0rP4nZ7cW1sY6bH3fJ9kD5gA',
      }),
    ).not.toThrow();
  });

  it('answers only requests carrying the web app key, once one is set', () => {
    const check = internalKeyCheck('q8Vt2LmX0rP4nZ7cW1sY6bH3fJ9kD5gA');
    const run = (path: string, key?: string) => {
      let status = 200;
      const res = { status: (s: number) => ((status = s), { json: () => undefined }) };
      check({ path, get: () => key } as never, res as never, () => undefined);
      return status;
    };
    expect(run('/auth/me')).toBe(403);
    expect(run('/auth/me', 'wrong-key-of-the-same-length-000')).toBe(403);
    expect(run('/auth/me', 'q8Vt2LmX0rP4nZ7cW1sY6bH3fJ9kD5gA')).toBe(200);
    expect(run('/health')).toBe(200);
  });
});
