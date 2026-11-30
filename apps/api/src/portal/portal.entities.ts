import { Column, CreateDateColumn, Entity, Index, ManyToOne, PrimaryGeneratedColumn } from 'typeorm';
import type { Client } from '../clients/client.entity.js';
import { numericTransformer } from '../database/transformers.js';
import type { StoredFile } from '../orders/order.entities.js';
import type { User } from '../users/user.entity.js';

/** The emailed link a client's procurement contact uses to set their own password: 48 hours, once. */
@Entity('portal_invites')
export class PortalInvite {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  userId: string;

  @ManyToOne('User', { onDelete: 'CASCADE' })
  user: User;

  /** SHA-256 of the token in the link; the token itself is never stored. */
  @Index({ unique: true })
  @Column({ type: 'varchar', length: 64 })
  tokenHash: string;

  @Column({ type: 'timestamptz' })
  expiresAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  usedAt: Date | null;

  @Column({ type: 'uuid' })
  createdById: string;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}

/** What the client opened in the portal, and when (e.g. their statement, an order, a document). */
@Entity('portal_views')
@Index(['clientId', 'createdAt'])
export class PortalView {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  userId: string;

  @ManyToOne('User', { onDelete: 'CASCADE' })
  user: User;

  @Column({ type: 'uuid' })
  clientId: string;

  /** SUMMARY, ORDERS, ORDER, DOCUMENT, DOCUMENTS_ZIP, STATEMENT, STATEMENT_EXPORT */
  @Column({ type: 'varchar', length: 30 })
  action: string;

  /** The order number or document name opened, when there is one. */
  @Column({ type: 'varchar', length: 200, nullable: true })
  ref: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  ip: string | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}

/**
 * A balance confirmation the client stamped and handed over: the date it confirms, the balance it
 * states, and the scan. Kept internally (the client never sees this section).
 */
@Entity('balance_confirmations')
@Index(['clientId', 'asOfDate'])
export class BalanceConfirmation {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  clientId: string;

  @ManyToOne('Client', { onDelete: 'CASCADE' })
  client: Client;

  /** The date the balance is confirmed at. */
  @Column({ type: 'date' })
  asOfDate: string;

  /** The balance written on the confirmation. */
  @Column({ type: 'numeric', precision: 14, scale: 2, transformer: numericTransformer })
  balance: number;

  /** The day the stamped copy was received. */
  @Column({ type: 'date' })
  receivedDate: string;

  @Column({ type: 'uuid' })
  fileId: string;

  @ManyToOne('StoredFile', { onDelete: 'RESTRICT' })
  file: StoredFile;

  @Column({ type: 'text', nullable: true })
  notes: string | null;

  @Column({ type: 'uuid' })
  createdById: string;

  @ManyToOne('User', { onDelete: 'RESTRICT' })
  createdBy: User;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  removedAt: Date | null;

  @Column({ type: 'text', nullable: true })
  removedReason: string | null;
}
