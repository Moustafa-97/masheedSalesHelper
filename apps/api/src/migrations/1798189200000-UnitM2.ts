import type { MigrationInterface, QueryRunner } from 'typeorm';

/** Square metres (tiles). Postgres can't drop an enum value, so down() leaves it in place. */
export class UnitM21798189200000 implements MigrationInterface {
  name = 'UnitM21798189200000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`ALTER TYPE "public"."product_variants_unit_enum" ADD VALUE IF NOT EXISTS 'M2' AFTER 'M3'`);
  }

  public async down(): Promise<void> {}
}
