import { Type } from 'class-transformer';
import {
  ArrayMaxSize,
  ArrayUnique,
  IsArray,
  IsBoolean,
  IsIn,
  IsInt,
  IsString,
  Matches,
  Max,
  Min,
  ValidateNested,
} from 'class-validator';

/** Which alerts go out, and their numbers. Changed by the admin from the settings page. */
export class AlertSettings {
  /** The morning summary: on/off, local time (HH:MM, Riyadh) and the days it goes out (0 = Sunday … 6 = Saturday). */
  @IsBoolean() digestEnabled: boolean;
  @IsString() @Matches(/^([01]\d|2[0-3]):[0-5]\d$/) digestTime: string;
  @IsArray() @ArrayUnique() @ArrayMaxSize(7) @IsInt({ each: true }) @Min(0, { each: true }) @Max(6, { each: true })
  digestDays: number[];

  /** Credit use: the steps that are reported (e.g. 50, 75, 90) and the one that also emails at once. */
  @IsBoolean() credit: boolean;
  @IsArray() @ArrayUnique() @ArrayMaxSize(6) @IsInt({ each: true }) @Min(1, { each: true }) @Max(200, { each: true })
  creditSteps: number[];
  @IsInt() @Min(0) @Max(200) instantCreditPct: number;

  /** Collection cheques: reported this many days before their date (and while past it, uncollected). */
  @IsBoolean() cheques: boolean;
  @IsInt() @Min(0) @Max(60) chequeDaysBefore: number;

  /** A bounced cheque (payment or guarantee) emails at once. */
  @IsBoolean() instantBounced: boolean;

  @IsBoolean() guaranteeExpiring: boolean;
  @IsInt() @Min(1) @Max(180) guaranteeExpiryDays: number;
  /** Guarantee cheques older than six months. */
  @IsBoolean() guaranteeOld: boolean;
  /** Bounced guarantee cheques not replaced yet. */
  @IsBoolean() awaitingReplacement: boolean;
  /** Payment LCs not collected 20 days after their date. */
  @IsBoolean() lcAttention: boolean;
  /** Clients with an amount past due beyond their overdue-stop days. */
  @IsBoolean() overdue: boolean;

  @IsBoolean() staleOrders: boolean;
  @IsInt() @Min(1) @Max(60) staleOrderDays: number;

  /** Clients with an amount owed whose last stamped balance confirmation is older than this (or missing). */
  @IsBoolean() balanceConfirmation: boolean;
  @IsInt() @Min(1) @Max(24) balanceConfirmationMonths: number;

  /** Sent quotations with no answer after this many days. */
  @IsBoolean() quoteFollowUp: boolean;
  @IsInt() @Min(1) @Max(60) quoteFollowUpDays: number;
}

export class AlertSettingsDto {
  @ValidateNested() @Type(() => AlertSettings) alerts: AlertSettings;
}

export const DEFAULT_ALERTS: AlertSettings = {
  digestEnabled: true,
  digestTime: '08:30',
  digestDays: [0, 1, 2, 3, 4, 5, 6],
  credit: true,
  creditSteps: [50, 75, 90],
  instantCreditPct: 90,
  cheques: true,
  chequeDaysBefore: 3,
  instantBounced: true,
  guaranteeExpiring: true,
  guaranteeExpiryDays: 30,
  guaranteeOld: true,
  awaitingReplacement: true,
  lcAttention: true,
  overdue: true,
  staleOrders: true,
  staleOrderDays: 3,
  quoteFollowUp: true,
  quoteFollowUpDays: 3,
  balanceConfirmation: true,
  balanceConfirmationMonths: 6,
};

export const TIMEZONE = 'Asia/Riyadh';

/** The date, weekday and HH:MM in Riyadh right now. */
export function localNow(now = new Date()) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-GB', {
      timeZone: TIMEZONE,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      weekday: 'short',
      hourCycle: 'h23',
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  const weekday = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(parts.weekday);
  return { date: `${parts.year}-${parts.month}-${parts.day}`, time: `${parts.hour}:${parts.minute}`, weekday };
}

export const isAlertKey = (k: string): k is keyof AlertSettings => k in DEFAULT_ALERTS;
export const ALERT_SECTIONS = ['credit', 'cheques', 'bounced', 'guarantees', 'lc', 'overdue', 'staleOrders', 'quotes', 'confirmations'] as const;
export type AlertSection = (typeof ALERT_SECTIONS)[number];
export const IS_IN_SECTIONS = IsIn(ALERT_SECTIONS as unknown as string[]);
