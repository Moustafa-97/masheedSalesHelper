import { Column, CreateDateColumn, Entity, Index, ManyToOne, PrimaryColumn, PrimaryGeneratedColumn } from 'typeorm';
import type { User } from '../users/user.entity.js';

export enum LoginOutcome {
  OK = 'OK',
  BAD_PASSWORD = 'BAD_PASSWORD',
  LOCKED = 'LOCKED',
  CODE_SENT = 'CODE_SENT',
  BAD_CODE = 'BAD_CODE',
  CODE_FAILED = 'CODE_FAILED',
}

/** Every sign-in attempt, good or bad: who (when known), from where, and what happened. */
@Entity('login_events')
@Index(['userId', 'createdAt'])
@Index(['createdAt'])
export class LoginEvent {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid', nullable: true })
  userId: string | null;

  @ManyToOne('User', { onDelete: 'CASCADE', nullable: true })
  user: User | null;

  /** What was typed to sign in (email or phone), kept short. */
  @Column({ type: 'varchar', length: 255 })
  identifier: string;

  @Column({ type: 'varchar', length: 64, nullable: true })
  ip: string | null;

  @Column({ type: 'varchar', length: 300, nullable: true })
  userAgent: string | null;

  @Column({ type: 'enum', enum: LoginOutcome })
  outcome: LoginOutcome;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}

/**
 * Failed sign-ins counted per typed identifier and per IP address. Five wrong tries lock the
 * identifier for 15 minutes (longer each time); an address trying many accounts is slowed too.
 * Counted per identifier, not per user, so a locked unknown login looks the same as a real one.
 */
@Entity('login_throttle')
export class LoginThrottle {
  @PrimaryColumn({ type: 'varchar', length: 300 })
  key: string;

  @Column({ type: 'int', default: 0 })
  failures: number;

  /** How many times this key has been locked: each lock lasts longer. */
  @Column({ type: 'int', default: 0 })
  locks: number;

  @Column({ type: 'timestamptz', nullable: true })
  lockedUntil: Date | null;

  @Column({ type: 'timestamptz' })
  updatedAt: Date;
}

/** A browser the user chose to trust after entering an emailed code: no code there for 30 days. */
@Entity('trusted_devices')
export class TrustedDevice {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  userId: string;

  @ManyToOne('User', { onDelete: 'CASCADE' })
  user: User;

  /** SHA-256 of the random token in the browser's cookie; the token itself is never stored. */
  @Index({ unique: true })
  @Column({ type: 'varchar', length: 64 })
  tokenHash: string;

  @Column({ type: 'varchar', length: 300, nullable: true })
  userAgent: string | null;

  @Column({ type: 'varchar', length: 64, nullable: true })
  ip: string | null;

  @Column({ type: 'timestamptz' })
  expiresAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  lastUsedAt: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}

/** A sign-in waiting for its emailed code: 10 minutes, 5 tries, used once. */
@Entity('login_challenges')
export class LoginChallenge {
  @PrimaryGeneratedColumn('uuid')
  id: string;

  @Column({ type: 'uuid' })
  userId: string;

  @ManyToOne('User', { onDelete: 'CASCADE' })
  user: User;

  /** SHA-256 of the code with the challenge id: the code itself is never stored. */
  @Column({ type: 'varchar', length: 64 })
  codeHash: string;

  @Column({ type: 'int', default: 0 })
  attempts: number;

  @Column({ type: 'timestamptz' })
  expiresAt: Date;

  @Column({ type: 'timestamptz', nullable: true })
  usedAt: Date | null;

  @CreateDateColumn({ type: 'timestamptz' })
  createdAt: Date;
}
