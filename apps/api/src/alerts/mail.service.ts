import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDataSource } from '@nestjs/typeorm';
import { createTransport, type Transporter } from 'nodemailer';
import { DataSource } from 'typeorm';
import { EmailKind, EmailLog, EmailStatus } from './alert.entities.js';

export interface Mail {
  to: string;
  subject: string;
  html: string;
  text: string;
  kind: EmailKind;
  userId?: string | null;
  items?: number;
}

type Provider = 'brevo' | 'smtp' | 'log';

/** Escapes text put into an email's HTML (client names, notes…), so nothing typed can inject markup. */
export const esc = (v: unknown) =>
  String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

/**
 * Sends email through Brevo's API (default), any SMTP server (e.g. Outlook if IT allows it), or
 * nowhere ("log": development and tests keep the messages in memory). Keys and passwords come from
 * the environment only, never from the database or the settings page.
 */
@Injectable()
export class MailService {
  private readonly logger = new Logger(MailService.name);
  private smtp?: Transporter;
  /** "log" provider only: the messages "sent", for tests and local development. */
  readonly outbox: Mail[] = [];

  constructor(
    private readonly config: ConfigService,
    @InjectDataSource() private readonly dataSource: DataSource,
  ) {}

  get provider(): Provider {
    const p = this.config.get<string>('MAIL_PROVIDER')?.toLowerCase();
    if (p === 'brevo' || p === 'smtp' || p === 'log') return p;
    if (this.config.get('BREVO_API_KEY')) return 'brevo';
    if (this.config.get('SMTP_HOST')) return 'smtp';
    return 'log';
  }

  get from() {
    return { email: this.config.get<string>('MAIL_FROM') ?? '', name: this.config.get<string>('MAIL_FROM_NAME') ?? 'Masheed Sales' };
  }

  /** Real emails can go out (a provider and a sender are set). */
  get configured() {
    return this.provider !== 'log' && !!this.from.email;
  }

  status() {
    return { provider: this.provider, configured: this.configured, from: this.from.email || null };
  }

  /** Sends and logs. Never throws: returns whether it went out, so an alert can't break a request. */
  async send(mail: Mail): Promise<boolean> {
    let error: string | null = null;
    try {
      if (!/^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(mail.to)) throw new Error('Invalid recipient');
      await this.deliver(mail);
    } catch (e) {
      error = (e as Error).message.slice(0, 500);
      this.logger.warn(`Email "${mail.subject}" to ${mail.to} failed: ${error}`);
    }
    await this.dataSource.getRepository(EmailLog).save({
      userId: mail.userId ?? null,
      to: mail.to.slice(0, 255),
      subject: mail.subject.slice(0, 300),
      kind: mail.kind,
      status: error ? EmailStatus.FAILED : EmailStatus.SENT,
      provider: this.provider,
      items: mail.items ?? 0,
      error,
    });
    return !error;
  }

  private async deliver(mail: Mail) {
    const provider = this.provider;
    if (provider === 'log') {
      this.outbox.push(mail);
      if (this.outbox.length > 200) this.outbox.shift();
      // Development only: shows what would be sent (sign-in codes included) in the API's console.
      if (process.env.NODE_ENV !== 'production' && process.env.NODE_ENV !== 'test') {
        this.logger.log(`[email not sent: no provider] to ${mail.to} — ${mail.subject}\n${mail.text}`);
      }
      return;
    }
    if (!this.from.email) throw new Error('MAIL_FROM is not set');
    if (provider === 'brevo') {
      const res = await fetch('https://api.brevo.com/v3/smtp/email', {
        method: 'POST',
        headers: { 'api-key': this.config.getOrThrow<string>('BREVO_API_KEY'), 'content-type': 'application/json', accept: 'application/json' },
        body: JSON.stringify({
          sender: this.from,
          to: [{ email: mail.to }],
          subject: mail.subject,
          htmlContent: mail.html,
          textContent: mail.text,
        }),
        signal: AbortSignal.timeout(15_000),
      });
      if (!res.ok) throw new Error(`Brevo ${res.status}: ${(await res.text()).slice(0, 300)}`);
      return;
    }
    this.smtp ??= createTransport({
      host: this.config.getOrThrow<string>('SMTP_HOST'),
      port: Number(this.config.get('SMTP_PORT') ?? 587),
      secure: this.config.get('SMTP_SECURE') === 'true',
      requireTLS: this.config.get('SMTP_SECURE') !== 'true',
      auth: { user: this.config.getOrThrow<string>('SMTP_USER'), pass: this.config.getOrThrow<string>('SMTP_PASS') },
      tls: { minVersion: 'TLSv1.2' },
      connectionTimeout: 15_000,
    });
    await this.smtp.sendMail({
      from: { address: this.from.email, name: this.from.name },
      to: mail.to,
      subject: mail.subject,
      html: mail.html,
      text: mail.text,
    });
  }
}

/** The common frame of every email: right-to-left for Arabic, plain and readable on a phone. */
export function emailFrame(locale: 'ar' | 'en', title: string, body: string, footer: string) {
  const dir = locale === 'ar' ? 'rtl' : 'ltr';
  return `<!doctype html><html lang="${locale}" dir="${dir}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width"></head>
<body style="margin:0;background:#f3f2ee;font-family:Tahoma,Arial,sans-serif;color:#1d2a26">
<div style="max-width:640px;margin:0 auto;padding:16px" dir="${dir}">
<div style="background:#0f3b30;color:#fff;border-radius:12px 12px 0 0;padding:14px 18px;font-size:18px;font-weight:bold">${esc(title)}</div>
<div style="background:#fff;border-radius:0 0 12px 12px;padding:16px 18px;line-height:1.6">${body}</div>
<p style="color:#6b7570;font-size:12px;padding:8px 4px">${esc(footer)}</p>
</div></body></html>`;
}
