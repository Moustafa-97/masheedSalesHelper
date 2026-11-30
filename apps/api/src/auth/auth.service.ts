import {
  BadRequestException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  ServiceUnavailableException,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { InjectDataSource, InjectRepository } from '@nestjs/typeorm';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'node:crypto';
import { DataSource, IsNull, MoreThan, Repository } from 'typeorm';
import { EmailKind } from '../alerts/alert.entities.js';
import { emailFrame, esc, MailService } from '../alerts/mail.service.js';
import { LoginChallenge, LoginEvent, LoginOutcome, LoginThrottle, TrustedDevice } from '../security/security.entities.js';
import { Role, User } from '../users/user.entity.js';
import { ChangePasswordDto, UpdateProfileDto } from './auth.dto.js';
import { hashPassword, normalizePhone, passwordProblem, verifyPassword } from './password.js';

/** Where a request comes from: kept with sign-ins and trusted devices. */
export interface ClientInfo {
  ip: string | null;
  userAgent: string | null;
  /** The trusted-device cookie, when the browser has one. */
  deviceToken?: string;
}

const MINUTE = 60_000;
/** Wrong passwords for one login before it's locked; the lock doubles each time (15 min → 24 h). */
const MAX_FAILURES = 5;
const BASE_LOCK_MS = 15 * MINUTE;
const MAX_LOCK_MS = 24 * 60 * MINUTE;
/** Wrong passwords from one address (any logins) before the address is slowed down. */
const MAX_IP_FAILURES = 20;
const CODE_TTL_MS = 10 * MINUTE;
const CODE_ATTEMPTS = 5;
export const TRUSTED_DAYS = 30;

const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const sameHash = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));
const maskEmail = (email: string) => email.replace(/^(.{2}).*(@.*)$/, (_, a: string, b: string) => `${a}•••${b}`);

export class TooManyAttempts extends HttpException {
  constructor(minutes: number) {
    super({ statusCode: 429, message: `Too many attempts. Try again in ${minutes} minutes`, code: 'LOCKED', minutes }, HttpStatus.TOO_MANY_REQUESTS);
  }
}

@Injectable()
export class AuthService {
  private readonly logger = new Logger(AuthService.name);

  constructor(
    @InjectRepository(User) private readonly users: Repository<User>,
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly jwt: JwtService,
    private readonly mail: MailService,
  ) {}

  /* ---------- Sign in ---------- */

  /**
   * Password first. Then, for a user with two-step sign-in on an untrusted browser, a 6-digit code
   * is emailed and the session only starts once it's entered (see verifyCode).
   */
  async login(identifier: string, password: string, client: ClientInfo) {
    const id = identifier.trim();
    const key = id.includes('@') ? id.toLowerCase() : normalizePhone(id);
    const where = id.includes('@') ? { email: key, isActive: true } : { phone: key, isActive: true };
    const idKey = `id:${key}`.slice(0, 300);
    const ipKey = client.ip ? `ip:${client.ip}` : null;

    const locked = await this.lockedFor(idKey, ipKey);
    if (locked) {
      await this.record(null, key, client, LoginOutcome.LOCKED);
      throw new TooManyAttempts(locked);
    }

    const user = await this.users.findOne({ where, select: { id: true, passwordHash: true } });
    // Always run the hash check, so unknown logins and wrong passwords take the same time.
    const ok = await verifyPassword(password, user?.passwordHash);
    if (!user || !ok) {
      const lockedNow = await this.fail(idKey);
      if (ipKey) await this.fail(ipKey, MAX_IP_FAILURES);
      await this.record(user?.id ?? null, key, client, LoginOutcome.BAD_PASSWORD);
      if (lockedNow && user) await this.warnLocked(user.id, client);
      throw new UnauthorizedException('Invalid credentials');
    }
    await this.dataSource.getRepository(LoginThrottle).delete({ key: idKey });

    const full = await this.users.findOneByOrFail({ id: user.id });
    // Client (portal) accounts always need the emailed code.
    if ((full.twoFactor || full.role === Role.CLIENT) && !(await this.trusted(full.id, client.deviceToken))) {
      return { needsCode: true as const, ...(await this.sendCode(full, client)) };
    }
    await this.record(full.id, key, client, LoginOutcome.OK);
    return { needsCode: false as const, token: await this.token(full.id), user: full };
  }

  /** The second step: the emailed code. Optionally trusts this browser for 30 days. */
  async verifyCode(challengeId: string, code: string, trust: boolean, client: ClientInfo) {
    const repo = this.dataSource.getRepository(LoginChallenge);
    const ch = await repo.findOne({ where: { id: challengeId }, relations: { user: true } });
    const expired = !ch || ch.usedAt || ch.expiresAt < new Date() || ch.attempts >= CODE_ATTEMPTS || !ch.user.isActive;
    if (expired) throw new BadRequestException({ message: 'The code has expired. Sign in again', code: 'CODE_EXPIRED' });

    if (!sameHash(sha256(`${ch.id}:${code.trim()}`), ch.codeHash)) {
      await repo.update({ id: ch.id }, { attempts: ch.attempts + 1 });
      await this.record(ch.userId, ch.user.email ?? ch.user.phone ?? '', client, LoginOutcome.BAD_CODE);
      const left = CODE_ATTEMPTS - ch.attempts - 1;
      throw new BadRequestException({ message: left > 0 ? `Wrong code (${left} tries left)` : 'Wrong code. Sign in again', code: left > 0 ? 'BAD_CODE' : 'CODE_EXPIRED' });
    }
    // Used once: a second request with the same code finds it used.
    const used = await repo.update({ id: ch.id, usedAt: IsNull() }, { usedAt: new Date() });
    if (!used.affected) throw new BadRequestException({ message: 'The code has expired. Sign in again', code: 'CODE_EXPIRED' });

    let deviceToken: string | null = null;
    if (trust) {
      deviceToken = randomBytes(32).toString('base64url');
      await this.dataSource.getRepository(TrustedDevice).save({
        userId: ch.userId,
        tokenHash: sha256(deviceToken),
        userAgent: client.userAgent?.slice(0, 300) ?? null,
        ip: client.ip,
        expiresAt: new Date(Date.now() + TRUSTED_DAYS * 24 * 60 * MINUTE),
        lastUsedAt: new Date(),
      });
    }
    await this.record(ch.userId, ch.user.email ?? ch.user.phone ?? '', client, LoginOutcome.OK);
    return { token: await this.token(ch.userId), user: await this.users.findOneByOrFail({ id: ch.userId }), deviceToken };
  }

  private async sendCode(user: User, client: ClientInfo) {
    if (!user.email) throw new ServiceUnavailableException('Two-step sign-in needs an email on your account');
    const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
    const repo = this.dataSource.getRepository(LoginChallenge);
    const ch = await repo.save(repo.create({ userId: user.id, codeHash: '', expiresAt: new Date(Date.now() + CODE_TTL_MS) }));
    await repo.update({ id: ch.id }, { codeHash: sha256(`${ch.id}:${code}`) });
    const ar = user.locale !== 'en';
    const where = [client.ip, client.userAgent?.slice(0, 80)].filter(Boolean).join(' · ');
    const sent = await this.mail.send({
      to: user.email,
      userId: user.id,
      kind: EmailKind.LOGIN_CODE,
      subject: ar ? `كود الدخول: ${code}` : `Sign-in code: ${code}`,
      html: emailFrame(
        user.locale,
        ar ? 'كود الدخول' : 'Sign-in code',
        `<p style="font-size:28px;letter-spacing:6px;font-weight:bold" dir="ltr">${code}</p>` +
          `<p>${ar ? 'صالح 10 دقايق. لو مش انت اللي بتدخل، غيّر كلمة السر فورًا.' : 'Valid for 10 minutes. If this is not you, change your password now.'}</p>` +
          `<p style="color:#6b7570;font-size:12px" dir="ltr">${esc(where)}</p>`,
        '',
      ),
      text: `${code}\n${ar ? 'صالح 10 دقايق.' : 'Valid for 10 minutes.'}\n${where}`,
    });
    if (!sent) {
      await this.record(user.id, user.email, client, LoginOutcome.CODE_FAILED);
      throw new ServiceUnavailableException("The sign-in code couldn't be emailed. Try again in a few minutes");
    }
    await this.record(user.id, user.email, client, LoginOutcome.CODE_SENT);
    return { challengeId: ch.id, sentTo: maskEmail(user.email) };
  }

  private async trusted(userId: string, deviceToken?: string) {
    if (!deviceToken || deviceToken.length > 100) return false;
    const repo = this.dataSource.getRepository(TrustedDevice);
    const device = await repo.findOneBy({ userId, tokenHash: sha256(deviceToken), expiresAt: MoreThan(new Date()) });
    if (device) await repo.update({ id: device.id }, { lastUsedAt: new Date() });
    return !!device;
  }

  /** The session token carries the user's token version: raising it ends every session. */
  async token(userId: string) {
    const { tokenVersion } = await this.users.findOneOrFail({ where: { id: userId }, select: { id: true, tokenVersion: true } });
    return this.jwt.signAsync({ sub: userId, v: tokenVersion });
  }

  /* ---------- Throttling ---------- */

  /** Minutes left on a lock (of the login or of the address), or 0. */
  private async lockedFor(...keys: (string | null)[]) {
    const rows = await this.dataSource.getRepository(LoginThrottle).findBy(keys.filter((k): k is string => !!k).map((key) => ({ key })));
    const until = Math.max(0, ...rows.map((r) => r.lockedUntil?.getTime() ?? 0));
    return until > Date.now() ? Math.ceil((until - Date.now()) / MINUTE) : 0;
  }

  /** Counts a failure; returns true when it just locked the key. */
  private async fail(key: string, max = MAX_FAILURES) {
    const repo = this.dataSource.getRepository(LoginThrottle);
    const row = (await repo.findOneBy({ key })) ?? repo.create({ key, failures: 0, locks: 0, lockedUntil: null });
    // Failures older than a day are forgotten.
    if (row.updatedAt && Date.now() - row.updatedAt.getTime() > 24 * 60 * MINUTE) row.failures = 0;
    row.failures += 1;
    row.updatedAt = new Date();
    let locked = false;
    if (row.failures >= max) {
      row.lockedUntil = new Date(Date.now() + Math.min(BASE_LOCK_MS * 2 ** row.locks, MAX_LOCK_MS));
      row.locks += 1;
      row.failures = 0;
      locked = true;
    }
    await repo.save(row);
    return locked;
  }

  private async record(userId: string | null, identifier: string, client: ClientInfo, outcome: LoginOutcome) {
    await this.dataSource.getRepository(LoginEvent).save({
      userId,
      identifier: identifier.slice(0, 255),
      ip: client.ip?.slice(0, 64) ?? null,
      userAgent: client.userAgent?.slice(0, 300) ?? null,
      outcome,
    });
  }

  /** The account owner (and the admins) learn that someone kept trying wrong passwords. */
  private async warnLocked(userId: string, client: ClientInfo) {
    const owner = await this.users.findOneBy({ id: userId });
    const admins = await this.users.findBy({ role: Role.ADMIN, isActive: true });
    const to = new Map([owner, ...admins].filter((u): u is User => !!u?.email).map((u) => [u.email!, u]));
    for (const u of to.values()) {
      const ar = u.locale !== 'en';
      const who = owner?.email ?? owner?.phone ?? '';
      const text = ar
        ? `حد حاول يدخل على حساب ${who} بكلمة سر غلط أكتر من مرة، والحساب اتقفل مؤقتًا. لو مش انت، غيّر كلمة السر.`
        : `Someone tried wrong passwords on ${who} several times and the sign-in was locked for a while. If it wasn't you, change the password.`;
      await this.mail.send({
        to: u.email!,
        userId: u.id,
        kind: EmailKind.SECURITY,
        subject: ar ? 'تنبيه أمان: محاولات دخول غلط' : 'Security alert: failed sign-ins',
        html: emailFrame(u.locale, ar ? 'تنبيه أمان' : 'Security alert', `<p>${esc(text)}</p><p dir="ltr" style="color:#6b7570;font-size:12px">${esc([client.ip, client.userAgent].filter(Boolean).join(' · '))}</p>`, ''),
        text,
      });
    }
  }

  /* ---------- Account ---------- */

  async updateProfile(user: User, dto: UpdateProfileDto) {
    const changes: Partial<User> = { ...dto };
    if (dto.email) changes.email = dto.email.toLowerCase();
    if (dto.phone) changes.phone = normalizePhone(dto.phone);
    if (dto.supplyContactPhone) changes.supplyContactPhone = normalizePhone(dto.supplyContactPhone);
    if (user.twoFactor && dto.email !== undefined && changes.email !== user.email) {
      throw new BadRequestException('Turn off two-step sign-in before changing your email');
    }
    await this.users.update({ id: user.id }, changes);
    return this.users.findOneByOrFail({ id: user.id });
  }

  private async checkPassword(user: User, password: string) {
    const found = await this.users.findOne({ where: { id: user.id }, select: { id: true, passwordHash: true } });
    if (!(await verifyPassword(password, found?.passwordHash))) throw new BadRequestException('Current password is wrong');
  }

  /** A new password ends every other session; the caller gets a fresh token for this one. */
  async changePassword(user: User, dto: ChangePasswordDto) {
    await this.checkPassword(user, dto.currentPassword);
    const problem = passwordProblem(dto.newPassword, user);
    if (problem) throw new BadRequestException(problem);
    await this.users.update({ id: user.id }, { passwordHash: await hashPassword(dto.newPassword) });
    await this.users.increment({ id: user.id }, 'tokenVersion', 1);
    return this.token(user.id);
  }

  async setTwoFactor(user: User, enabled: boolean, password: string) {
    await this.checkPassword(user, password);
    if (!enabled && user.role === Role.CLIENT) throw new BadRequestException('Two-step sign-in is required for client accounts');
    if (enabled) {
      if (!user.email) throw new BadRequestException('Add your email in your profile first');
      if (!this.mail.configured && process.env.NODE_ENV === 'production') {
        throw new BadRequestException('Email sending is not set up yet, so codes could not be sent');
      }
    }
    await this.users.update({ id: user.id }, { twoFactor: enabled });
    return this.users.findOneByOrFail({ id: user.id });
  }

  /** Ends every session (this one included) and forgets every trusted browser. */
  async signOutEverywhere(user: User) {
    await this.users.increment({ id: user.id }, 'tokenVersion', 1);
    await this.dataSource.getRepository(TrustedDevice).delete({ userId: user.id });
  }

  async security(user: User) {
    const [devices, logins] = await Promise.all([
      this.dataSource.getRepository(TrustedDevice).find({
        where: { userId: user.id, expiresAt: MoreThan(new Date()) },
        order: { lastUsedAt: 'DESC' },
      }),
      this.dataSource.getRepository(LoginEvent).find({ where: { userId: user.id }, order: { createdAt: 'DESC' }, take: 20 }),
    ]);
    return {
      twoFactor: user.twoFactor,
      mailConfigured: this.mail.configured || process.env.NODE_ENV !== 'production',
      devices: devices.map(({ tokenHash: _h, ...d }) => d),
      logins,
    };
  }

  async forgetDevice(user: User, id: string) {
    await this.dataSource.getRepository(TrustedDevice).delete({ id, userId: user.id });
  }

  /** Admin: everyone's recent sign-ins, failures first to look at. */
  async logins() {
    const rows = await this.dataSource.getRepository(LoginEvent).find({ relations: { user: true }, order: { createdAt: 'DESC' }, take: 200 });
    return rows.map(({ user, ...e }) => ({ ...e, user: user ? { id: user.id, name: user.name } : null }));
  }
}
