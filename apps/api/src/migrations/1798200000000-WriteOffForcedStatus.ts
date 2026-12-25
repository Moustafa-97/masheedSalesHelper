import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Debt write-offs (a payment method) and order statuses set by an admin. */
export class WriteOffForcedStatus1798200000000 implements MigrationInterface {
  name = 'WriteOffForcedStatus1798200000000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TYPE "public"."payments_method_enum" ADD VALUE IF NOT EXISTS 'WRITE_OFF'`,
    );
    await queryRunner.query(
      `ALTER TABLE "orders" ADD "statusForcedAt" TIMESTAMP WITH TIME ZONE`,
    );
    await queryRunner.query(
      `ALTER TABLE "orders" ADD "statusForcedReason" text`,
    );
    // Orders imported from the 2026 sheet have their status without the documents: keep it.
    await queryRunner.query(
      `UPDATE orders SET "statusForcedAt" = now(), "statusForcedReason" = 'Imported from the 2026 sheet'
        WHERE status IN ('DELIVERED', 'INVOICED') AND id IN (SELECT "orderId" FROM order_events WHERE data ? 'imported')`,
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "orders" DROP COLUMN "statusForcedReason"`,
    );
    await queryRunner.query(
      `ALTER TABLE "orders" DROP COLUMN "statusForcedAt"`,
    );
  }
}
