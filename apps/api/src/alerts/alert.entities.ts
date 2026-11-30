import { Column, CreateDateColumn, Entity, Index, PrimaryColumn, PrimaryGeneratedColumn, UpdateDateColumn } from 'typeorm';

/** App-wide settings changed from the settings page, one JSON value per key (e.g. "alerts"). */
@Entity('settings')
export class Setting {
  @PrimaryColumn({ type: 'varchar', length: 60 })
  key: string;

  @Column({ type: 'jsonb' })
  value: Record<string, unknown>;

  @Column({ type: 'uuid', nullable: true })
  updatedById: string | null;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}

export enum EmailKind {
  DIGEST = 'DIGEST',
  INSTANT = 'INSTANT',
  TEST = 'TEST',
  LOGIN_CODE = 'LOGIN_CODE',
  SECURITY = 'SECURITY',
}

export enum EmailStatus {
  SENT = 'SENT',
  FAILED = 'FAILED',
}

/** Every email the app tried to send, for the alerts log. Bodies are not kept (they hold codes). */
@Entity('email_log')
@Index(['createdAt'])
export class EmailLog {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid', nullable: true })
  userId: string | null;

  @Column({ type: 'varchar', length: 255 })
  to: string;

  @Column({ type: 'varchar', length: 300 })
  subject: string;

  @Column({ type: 'enum', enum: EmailKind })
  kind: EmailKind;

  @Column({ type: 'enum', enum: EmailStatus })
  status: EmailStatus;

  @Column({ type: 'varchar', length: 20 })
  provider: string;

  /** How many alert items the email carried (digest / instant). */
  @Column({ type: 'int', default: 0 })
  items: number;

  @Column({ type: 'varchar', length: 500, nullable: true })
  error: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}

/** Something already alerted, so it is never sent twice (an instant alert, a day's digest). */
@Entity('alert_marks')
export class AlertMark {
  @PrimaryColumn({ type: 'varchar', length: 200 })
  key: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}

/** The highest credit-use step (50 / 75 / 90…) each client has reached, to alert on a new crossing only. */
@Entity('credit_alert_levels')
export class CreditAlertLevel {
  @PrimaryColumn({ type: 'uuid' })
  clientId: string;

  @Column({ type: 'int' })
  level: number;

  @UpdateDateColumn({ type: 'timestamptz' })
  updatedAt: Date;
}
