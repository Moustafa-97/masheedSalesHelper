import {
  BadRequestException,
  Body,
  ConflictException,
  Controller,
  Delete,
  Get,
  HttpCode,
  Injectable,
  Module,
  NotFoundException,
  Param,
  ParseUUIDPipe,
  Post,
  Query,
  Req,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource, TypeOrmModule } from '@nestjs/typeorm';
import { IsDateString, IsEmail, IsNumber, IsOptional, IsString, IsUUID, MaxLength, MinLength } from 'class-validator';
import ExcelJS from 'exceljs';
import type { Request, Response } from 'express';
import JSZip from 'jszip';
import { createHash, randomBytes } from 'node:crypto';
import type { Readable } from 'node:stream';
import { DataSource, IsNull, MoreThan } from 'typeorm';
import { EmailKind } from '../alerts/alert.entities.js';
import { AlertsModule } from '../alerts/alerts.module.js';
import { emailFrame, esc, MailService } from '../alerts/mail.service.js';
import { hashPassword, passwordProblem } from '../auth/password.js';
import { Client } from '../clients/client.entity.js';
import { CurrentUser, Public, Roles } from '../common/auth.decorators.js';
import { AccountService } from '../orders/account.service.js';
import { FileStorage, INLINE_TYPES } from '../orders/file-storage.js';
import { StoredFile } from '../orders/order.entities.js';
import { OrdersModule } from '../orders/orders.module.js';
import { LoginEvent, LoginOutcome, TrustedDevice } from '../security/security.entities.js';
import { Role, User } from '../users/user.entity.js';
import { BalanceConfirmation, PortalInvite, PortalView } from './portal.entities.js';
import { PortalService } from './portal.service.js';

const INVITE_HOURS = 48;
const sha256 = (s: string) => createHash('sha256').update(s).digest('hex');
const isUniqueViolation = (e: unknown) => (e as { code?: string })?.code === '23505';

/* ---------- DTOs ---------- */

export class InviteDto {
  @IsString() @MinLength(2) @MaxLength(120) name: string;
  @IsEmail() @MaxLength(255) email: string;
  @IsOptional() @IsString() @MaxLength(32) phone?: string;
}

export class AcceptInviteDto {
  @IsString() @MinLength(10) @MaxLength(200) password: string;
}

export class StatementQuery {
  @IsOptional() @IsDateString({ strict: true }) from?: string;
  @IsOptional() @IsDateString({ strict: true }) to?: string;
}

export class ConfirmationDto {
  @IsDateString({ strict: true }) asOfDate: string;
  @IsNumber({ maxDecimalPlaces: 2 }) balance: number;
  @IsDateString({ strict: true }) receivedDate: string;
  @IsUUID() fileId: string;
  @IsOptional() @IsString() @MaxLength(2000) notes?: string | null;
}

export class RemoveDto {
  @IsString() @MinLength(2) @MaxLength(500) reason: string;
}

const TOKEN = /^[A-Za-z0-9_-]{30,80}$/;

/* ---------- The client's portal account (one per client: procurement) ---------- */

@Injectable()
export class PortalAccounts {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly mail: MailService,
    private readonly config: ConfigService,
  ) {}

  private link(token: string) {
    const base = (this.config.get<string>('WEB_URL') ?? this.config.get<string>('WEB_ORIGIN') ?? 'http://localhost:3000').split(',')[0].replace(/\/$/, '');
    return `${base}/invite/${token}`;
  }

  async status(clientId: string) {
    const users = this.dataSource.getRepository(User);
    const user = await users.findOne({ where: { clientId, role: Role.CLIENT, isActive: true } });
    if (!user) return { account: null, invite: null, lastSignIn: null, views: [] };
    const [invite, lastSignIn, views] = await Promise.all([
      this.dataSource.getRepository(PortalInvite).findOne({ where: { userId: user.id }, order: { createdAt: 'DESC' } }),
      this.dataSource.getRepository(LoginEvent).findOne({ where: { userId: user.id, outcome: LoginOutcome.OK }, order: { createdAt: 'DESC' } }),
      this.dataSource.getRepository(PortalView).find({ where: { clientId }, order: { createdAt: 'DESC' }, take: 50 }),
    ]);
    return {
      account: { id: user.id, name: user.name, email: user.email, phone: user.phone, createdAt: user.createdAt },
      invite: invite ? { createdAt: invite.createdAt, expiresAt: invite.expiresAt, usedAt: invite.usedAt } : null,
      lastSignIn: lastSignIn?.createdAt ?? null,
      views: views.map((v) => ({ action: v.action, ref: v.ref, at: v.createdAt })),
    };
  }

  /**
   * Creates the client's single account (or replaces the previous one) and emails a link to set
   * a password. Sign-in always needs an emailed code for client accounts.
   */
  async invite(admin: User, clientId: string, dto: InviteDto) {
    const client = await this.dataSource.getRepository(Client).findOneBy({ id: clientId });
    if (!client) throw new NotFoundException('Client not found');
    const email = dto.email.trim().toLowerCase();
    const token = randomBytes(32).toString('base64url');
    const user = await this.dataSource.transaction(async (m) => {
      const users = m.getRepository(User);
      const current = await users.findOne({ where: { clientId, role: Role.CLIENT, isActive: true } });
      let account: User;
      if (current && current.email === email) {
        account = current;
        await users.update({ id: current.id }, { name: dto.name.trim() });
      } else {
        if (current) await this.close(m, current.id);
        const taken = await users.findOne({ where: { email } });
        if (taken && !(taken.role === Role.CLIENT && taken.clientId === clientId)) throw new ConflictException('This email is already used by another account');
        if (taken) {
          await users.update({ id: taken.id }, { name: dto.name.trim(), isActive: true, twoFactor: true });
          account = await users.findOneByOrFail({ id: taken.id });
        } else {
          try {
            account = await users.save(
              users.create({
                name: dto.name.trim(),
                email,
                phone: null,
                // Unusable until the invite sets a real one.
                passwordHash: await hashPassword(randomBytes(32).toString('hex')),
                role: Role.CLIENT,
                clientId,
                twoFactor: true,
                locale: 'ar',
              }),
            );
          } catch (e) {
            if (isUniqueViolation(e)) throw new ConflictException('This email is already used by another account');
            throw e;
          }
        }
      }
      // Older links stop working.
      await m.getRepository(PortalInvite).update({ userId: account.id, usedAt: IsNull() }, { usedAt: new Date() });
      await m.getRepository(PortalInvite).save({
        userId: account.id,
        tokenHash: sha256(token),
        expiresAt: new Date(Date.now() + INVITE_HOURS * 3_600_000),
        createdById: admin.id,
      });
      return account;
    });
    const link = this.link(token);
    const sent = await this.mail.send({
      to: email,
      userId: user.id,
      kind: EmailKind.SECURITY,
      subject: `دعوة لبوابة العملاء — ${client.name}`,
      html: emailFrame(
        'ar',
        'بوابة العملاء',
        `<p>أهلاً ${esc(dto.name)}،</p><p>تقدر تتابع طلبياتكم وكشف حسابكم لـ <b>${esc(client.name)}</b> من البوابة. اضغط اللينك واختار كلمة السر (صالح ${INVITE_HOURS} ساعة):</p>` +
          `<p><a href="${esc(link)}" style="display:inline-block;background:#0f6b55;color:#fff;padding:10px 18px;border-radius:8px;text-decoration:none">اختار كلمة السر</a></p>` +
          `<p style="color:#6b7570;font-size:12px" dir="ltr">${esc(link)}</p><p>${esc(admin.name)}</p>`,
        'لو مش انت المقصود بالرسالة دي، تجاهلها.',
      ),
      text: `${client.name}\n${link}\n(${INVITE_HOURS}h)`,
    });
    // Without a real email provider the link is given back, to send to the client by hand.
    return { sent: sent && this.mail.configured, ...(await this.status(clientId)), ...(this.mail.configured ? {} : { link }) };
  }

  /** Ends the client's access: account off, sessions ended, links dead. */
  async revoke(clientId: string) {
    const current = await this.dataSource.getRepository(User).findOne({ where: { clientId, role: Role.CLIENT, isActive: true } });
    if (!current) throw new NotFoundException('This client has no portal account');
    await this.dataSource.transaction((m) => this.close(m, current.id));
  }

  private async close(m: import('typeorm').EntityManager, userId: string) {
    await m.getRepository(User).update({ id: userId }, { isActive: false });
    await m.getRepository(User).increment({ id: userId }, 'tokenVersion', 1);
    await m.getRepository(TrustedDevice).delete({ userId });
    await m.getRepository(PortalInvite).update({ userId, usedAt: IsNull() }, { usedAt: new Date() });
  }

  async checkInvite(token: string) {
    const invite = await this.validInvite(token);
    return { name: invite.user.name, email: invite.user.email, client: invite.client };
  }

  async acceptInvite(token: string, password: string) {
    const invite = await this.validInvite(token);
    const problem = passwordProblem(password, invite.user);
    if (problem) throw new BadRequestException(problem);
    await this.dataSource.transaction(async (m) => {
      const used = await m.getRepository(PortalInvite).update({ id: invite.id, usedAt: IsNull() }, { usedAt: new Date() });
      if (!used.affected) throw new BadRequestException({ message: 'This link has expired', code: 'INVITE_EXPIRED' });
      await m.getRepository(User).update({ id: invite.user.id }, { passwordHash: await hashPassword(password), twoFactor: true });
      await m.getRepository(User).increment({ id: invite.user.id }, 'tokenVersion', 1);
    });
    return { email: invite.user.email };
  }

  private async validInvite(token: string) {
    if (!TOKEN.test(token)) throw new BadRequestException({ message: 'This link has expired', code: 'INVITE_EXPIRED' });
    const invite = await this.dataSource.getRepository(PortalInvite).findOne({
      where: { tokenHash: sha256(token), usedAt: IsNull(), expiresAt: MoreThan(new Date()) },
      relations: { user: true },
    });
    if (!invite || !invite.user.isActive || invite.user.role !== Role.CLIENT) {
      throw new BadRequestException({ message: 'This link has expired', code: 'INVITE_EXPIRED' });
    }
    const client = await this.dataSource.getRepository(Client).findOneByOrFail({ id: invite.user.clientId! });
    return { ...invite, client: client.name };
  }
}

/* ---------- Controllers ---------- */

/** Admin: the client's portal account and what they opened. */
@Controller('clients/:clientId/portal-account')
@Roles(Role.ADMIN)
export class PortalAccountController {
  constructor(private readonly accounts: PortalAccounts) {}

  @Get()
  status(@Param('clientId', ParseUUIDPipe) clientId: string) {
    return this.accounts.status(clientId);
  }

  @Post('invite')
  @HttpCode(200)
  invite(@CurrentUser() user: User, @Param('clientId', ParseUUIDPipe) clientId: string, @Body() dto: InviteDto) {
    return this.accounts.invite(user, clientId, dto);
  }

  @Delete()
  @HttpCode(204)
  revoke(@Param('clientId', ParseUUIDPipe) clientId: string) {
    return this.accounts.revoke(clientId);
  }
}

/** The invite link, before the client has a password. */
@Controller('auth/invite')
export class InviteController {
  constructor(private readonly accounts: PortalAccounts) {}

  @Public()
  @Get(':token')
  check(@Param('token') token: string) {
    return this.accounts.checkInvite(token);
  }

  @Public()
  @Post(':token')
  @HttpCode(200)
  accept(@Param('token') token: string, @Body() dto: AcceptInviteDto) {
    return this.accounts.acceptInvite(token, dto.password);
  }
}

const sendFile = async (res: Response, storage: FileStorage, file: StoredFile) => {
  if (!(await storage.exists(file.storageKey))) throw new NotFoundException('The file is missing from storage');
  res.setHeader('Content-Type', file.mimeType);
  res.setHeader(
    'Content-Disposition',
    `${INLINE_TYPES.has(file.mimeType) ? 'inline' : 'attachment'}; filename="${file.originalName.replace(/[^\x20-\x7e]|"/g, '_')}"; filename*=UTF-8''${encodeURIComponent(file.originalName)}`,
  );
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('Cache-Control', 'private, no-store');
  if (file.mimeType === 'application/pdf') res.removeHeader('Content-Security-Policy');
  return new StreamableFile(await storage.read(file.storageKey));
};

const streamToBuffer = async (stream: Readable) => {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk));
  return Buffer.concat(chunks);
};

/** The client portal: client accounts only, their own company only, read only. */
@Controller('portal')
@Roles(Role.CLIENT)
export class PortalController {
  constructor(
    private readonly portal: PortalService,
    private readonly storage: FileStorage,
  ) {}

  @Get('summary')
  async summary(@CurrentUser() user: User, @Req() req: Request) {
    const client = await this.portal.clientOf(user);
    await this.portal.log(user, client.id, 'SUMMARY', null, req.ip ?? null);
    return this.portal.summary(client);
  }

  @Get('orders')
  async orders(@CurrentUser() user: User, @Req() req: Request) {
    const client = await this.portal.clientOf(user);
    await this.portal.log(user, client.id, 'ORDERS', null, req.ip ?? null);
    return this.portal.orders(client);
  }

  @Get('orders/:id')
  async order(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request) {
    const client = await this.portal.clientOf(user);
    const order = await this.portal.order(client, id);
    await this.portal.log(user, client.id, 'ORDER', order.number, req.ip ?? null);
    return order;
  }

  @Get('orders/:id/documents/:documentId')
  async document(
    @CurrentUser() user: User,
    @Param('id', ParseUUIDPipe) id: string,
    @Param('documentId', ParseUUIDPipe) documentId: string,
    @Req() req: Request,
    @Res({ passthrough: true }) res: Response,
  ) {
    const client = await this.portal.clientOf(user);
    const { order, doc } = await this.portal.document(client, id, documentId);
    await this.portal.log(user, client.id, 'DOCUMENT', `${order.number} · ${doc.file.originalName}`, req.ip ?? null);
    return sendFile(res, this.storage, doc.file);
  }

  /** Every document of the order in one ZIP. */
  @Get('orders/:id/documents.zip')
  async zip(@CurrentUser() user: User, @Param('id', ParseUUIDPipe) id: string, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const client = await this.portal.clientOf(user);
    const { order, docs } = await this.portal.documentsWithKeys(client, id);
    if (!docs.length) throw new NotFoundException('No documents yet');
    if (docs.reduce((s, d) => s + d.file.size, 0) > 150 * 1024 * 1024) throw new BadRequestException('Too large for one ZIP: download the documents one by one');
    const zip = new JSZip();
    const used = new Set<string>();
    for (const d of docs) {
      if (!(await this.storage.exists(d.file.storageKey))) continue;
      const safe =
        [...d.file.originalName]
          .map((ch) => (ch.charCodeAt(0) < 32 || '\\/:*?"<>|'.includes(ch) ? '_' : ch))
          .join('')
          .slice(0, 150) || 'document';
      let name = `${d.type}/${safe}`;
      for (let i = 2; used.has(name); i++) name = `${d.type}/${i}-${safe}`;
      used.add(name);
      zip.file(name, await streamToBuffer(await this.storage.read(d.file.storageKey)));
    }
    await this.portal.log(user, client.id, 'DOCUMENTS_ZIP', order.number, req.ip ?? null);
    const filename = `${order.number.replace(/[^A-Za-z0-9_-]/g, '_')}-documents.zip`;
    res.setHeader('Content-Type', 'application/zip');
    res.setHeader('Content-Disposition', `attachment; filename="${filename}"`);
    res.setHeader('Cache-Control', 'private, no-store');
    return new StreamableFile(await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE' }));
  }

  @Get('statement')
  async statement(@CurrentUser() user: User, @Query() q: StatementQuery, @Req() req: Request) {
    const client = await this.portal.clientOf(user);
    await this.portal.log(user, client.id, 'STATEMENT', [q.from, q.to].filter(Boolean).join(' → ') || null, req.ip ?? null);
    return this.portal.statement(client, q.from ?? null, q.to ?? null);
  }

  @Get('statement/export')
  async statementExport(@CurrentUser() user: User, @Query() q: StatementQuery, @Req() req: Request, @Res({ passthrough: true }) res: Response) {
    const client = await this.portal.clientOf(user);
    const st = await this.portal.statement(client, q.from ?? null, q.to ?? null);
    await this.portal.log(user, client.id, 'STATEMENT_EXPORT', [q.from, q.to].filter(Boolean).join(' → ') || null, req.ip ?? null);
    const wb = new ExcelJS.Workbook();
    const ws = wb.addWorksheet('Statement', { views: [{ rightToLeft: true }] });
    ws.columns = [{ width: 12 }, { width: 10 }, { width: 18 }, { width: 30 }, { width: 14 }, { width: 14 }, { width: 14 }];
    ws.addRow([`كشف حساب: ${st.client.name}`]).font = { bold: true, size: 14 };
    ws.addRow([`الفترة: ${st.from ?? 'من البداية'} — ${st.to ?? new Date().toISOString().slice(0, 10)}`]);
    ws.addRow([]);
    ws.addRow(['التاريخ', 'النوع', 'المرجع', 'البيان', 'مدين', 'دائن', 'الرصيد']).font = { bold: true };
    ws.addRow([st.from ?? '', 'رصيد أول المدة', '', '', null, null, st.opening]);
    for (const e of st.entries) ws.addRow([e.date, e.type === 'ORDER' ? 'طلبية' : 'دفعة', e.reference, e.description, e.debit || null, e.credit || null, e.balance]);
    ws.addRow(['', 'الإجمالي', '', '', st.totalDebit, st.totalCredit, st.closing]).font = { bold: true };
    ws.getColumn(5).numFmt = ws.getColumn(6).numFmt = ws.getColumn(7).numFmt = '#,##0.00';
    res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
    res.setHeader('Content-Disposition', `attachment; filename="statement.xlsx"`);
    res.setHeader('Cache-Control', 'private, no-store');
    return new StreamableFile(Buffer.from(await wb.xlsx.writeBuffer()));
  }
}

/** Internal: the stamped balance confirmations handed over by the client (never shown in the portal). */
@Controller('clients/:clientId/balance-confirmations')
@Roles(Role.ADMIN, Role.REP)
export class BalanceConfirmationsController {
  constructor(
    @InjectDataSource() private readonly dataSource: DataSource,
    private readonly accounts: AccountService,
  ) {}

  @Get()
  async list(@CurrentUser() user: User, @Param('clientId', ParseUUIDPipe) clientId: string) {
    const client = await this.accounts.clientFor(user, clientId);
    const rows = await this.dataSource.getRepository(BalanceConfirmation).find({
      where: { clientId: client.id },
      relations: { file: true, createdBy: true },
      order: { asOfDate: 'DESC', createdAt: 'DESC' },
    });
    // Our own balance on the same date, to see at a glance whether the client agrees with us.
    return Promise.all(
      rows.map(async ({ file, createdBy, ...r }) => {
        const ours = r.removedAt ? null : (await this.accounts.statement(client, null, r.asOfDate)).closing;
        return {
          ...r,
          file: { id: file.id, name: file.originalName, mimeType: file.mimeType },
          createdBy: createdBy.name,
          ourBalance: ours,
          difference: ours === null ? null : Math.round((r.balance - ours) * 100) / 100,
        };
      }),
    );
  }

  @Post()
  async add(@CurrentUser() user: User, @Param('clientId', ParseUUIDPipe) clientId: string, @Body() dto: ConfirmationDto) {
    const client = await this.accounts.clientFor(user, clientId);
    const file = await this.dataSource.getRepository(StoredFile).findOneBy({ id: dto.fileId });
    if (!file || (user.role !== Role.ADMIN && file.uploadedById !== user.id)) throw new BadRequestException('Upload the stamped copy first');
    if (dto.receivedDate < dto.asOfDate) throw new BadRequestException('It was received before the date it confirms');
    const saved = await this.dataSource.getRepository(BalanceConfirmation).save({
      clientId: client.id,
      asOfDate: dto.asOfDate,
      balance: dto.balance,
      receivedDate: dto.receivedDate,
      fileId: file.id,
      notes: dto.notes?.trim() || null,
      createdById: user.id,
    });
    return { id: saved.id };
  }

  @Delete(':id')
  @HttpCode(204)
  async remove(@CurrentUser() user: User, @Param('clientId', ParseUUIDPipe) clientId: string, @Param('id', ParseUUIDPipe) id: string, @Body() dto: RemoveDto) {
    const client = await this.accounts.clientFor(user, clientId);
    const res = await this.dataSource
      .getRepository(BalanceConfirmation)
      .update({ id, clientId: client.id, removedAt: IsNull() }, { removedAt: new Date(), removedReason: dto.reason.trim() });
    if (!res.affected) throw new NotFoundException('Confirmation not found');
  }
}

@Module({
  imports: [TypeOrmModule.forFeature([PortalInvite, PortalView, BalanceConfirmation]), OrdersModule, AlertsModule],
  controllers: [PortalAccountController, InviteController, PortalController, BalanceConfirmationsController],
  providers: [PortalService, PortalAccounts],
})
export class PortalModule {}

