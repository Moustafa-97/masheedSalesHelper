import { BadRequestException, Body, Controller, Get, HttpCode, Module, Post, Put } from '@nestjs/common';
import { InjectDataSource, TypeOrmModule } from '@nestjs/typeorm';
import { DataSource } from 'typeorm';
import { CurrentUser, Roles } from '../common/auth.decorators.js';
import { OrdersModule } from '../orders/orders.module.js';
import { Role, User } from '../users/user.entity.js';
import { AlertMark, CreditAlertLevel, EmailKind, EmailLog, Setting } from './alert.entities.js';
import { AlertSettingsDto, localNow } from './alert-settings.js';
import { AlertsService } from './alerts.service.js';
import { emailFrame, MailService } from './mail.service.js';

@Controller('alerts')
@Roles(Role.ADMIN, Role.REP)
export class AlertsController {
  constructor(
    private readonly alerts: AlertsService,
    private readonly mail: MailService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  @Get('settings')
  async settings() {
    return { alerts: await this.alerts.settings(), mail: this.mail.status() };
  }

  @Put('settings')
  @Roles(Role.ADMIN)
  async save(@CurrentUser() user: User, @Body() dto: AlertSettingsDto) {
    if (!dto.alerts.creditSteps.length) throw new BadRequestException('Add at least one credit step');
    return { alerts: await this.alerts.saveSettings(user, dto.alerts), mail: this.mail.status() };
  }

  /** What would be in my summary right now. */
  @Get('today')
  async today(@CurrentUser() user: User) {
    return this.alerts.collect(user, await this.alerts.settings());
  }

  /** Sends my summary now (to check what it looks like); the scheduled one still goes out. */
  @Post('digest')
  @HttpCode(200)
  async digest(@CurrentUser() user: User) {
    if (!user.email) throw new BadRequestException('Add your email in your profile first');
    const items = await this.alerts.collect(user, await this.alerts.settings());
    const sent = await this.alerts.sendDigest(user, items, localNow().date);
    return { sent, items: items.length };
  }

  @Post('test')
  @HttpCode(200)
  async test(@CurrentUser() user: User) {
    if (!user.email) throw new BadRequestException('Add your email in your profile first');
    const ar = user.locale !== 'en';
    const sent = await this.mail.send({
      to: user.email,
      userId: user.id,
      kind: EmailKind.TEST,
      subject: ar ? 'رسالة تجربة من نظام المبيعات' : 'Test email from the sales system',
      html: emailFrame(user.locale, ar ? 'رسالة تجربة' : 'Test email', `<p>${ar ? 'الإيميلات شغالة.' : 'Emails are working.'}</p>`, ''),
      text: ar ? 'الإيميلات شغالة.' : 'Emails are working.',
    });
    if (!sent) {
      const [last] = await this.dataSource.getRepository(EmailLog).find({ where: { userId: user.id }, order: { createdAt: 'DESC' }, take: 1 });
      throw new BadRequestException(`The email was not sent: ${last?.error ?? 'unknown error'}`);
    }
    return { sent, ...this.mail.status() };
  }

  /** The emails sent: everyone's for the admin, mine for a rep. */
  @Get('log')
  log(@CurrentUser() user: User) {
    return this.dataSource.getRepository(EmailLog).find({
      where: user.role === Role.ADMIN ? {} : { userId: user.id },
      order: { createdAt: 'DESC' },
      take: 100,
    });
  }
}

@Module({
  imports: [TypeOrmModule.forFeature([Setting, EmailLog, AlertMark, CreditAlertLevel]), OrdersModule],
  controllers: [AlertsController],
  providers: [MailService, AlertsService],
  exports: [MailService],
})
export class AlertsModule {}
