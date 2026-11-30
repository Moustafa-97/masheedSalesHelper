import type { MigrationInterface, QueryRunner } from "typeorm";

export class AlertsSecurity1796045812840 implements MigrationInterface {
    name = 'AlertsSecurity1796045812840'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "settings" ("key" character varying(60) NOT NULL, "value" jsonb NOT NULL, "updatedById" uuid, "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_c8639b7626fa94ba8265628f214" PRIMARY KEY ("key"))`);
        await queryRunner.query(`CREATE TYPE "public"."email_log_kind_enum" AS ENUM('DIGEST', 'INSTANT', 'TEST', 'LOGIN_CODE', 'SECURITY')`);
        await queryRunner.query(`CREATE TYPE "public"."email_log_status_enum" AS ENUM('SENT', 'FAILED')`);
        await queryRunner.query(`CREATE TABLE "email_log" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "userId" uuid, "to" character varying(255) NOT NULL, "subject" character varying(300) NOT NULL, "kind" "public"."email_log_kind_enum" NOT NULL, "status" "public"."email_log_status_enum" NOT NULL, "provider" character varying(20) NOT NULL, "items" integer NOT NULL DEFAULT '0', "error" character varying(500), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_edfd3f7225051fc07bdd63a22dc" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_a5b20641430041a3207e8cd471" ON "email_log"  ("createdAt") `);
        await queryRunner.query(`CREATE TABLE "alert_marks" ("key" character varying(200) NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_643be426dfc0d5b505346417fe4" PRIMARY KEY ("key"))`);
        await queryRunner.query(`CREATE TABLE "credit_alert_levels" ("clientId" uuid NOT NULL, "level" integer NOT NULL, "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_0ac554aefbe9bad258ed535ee48" PRIMARY KEY ("clientId"))`);
        await queryRunner.query(`CREATE TYPE "public"."login_events_outcome_enum" AS ENUM('OK', 'BAD_PASSWORD', 'LOCKED', 'CODE_SENT', 'BAD_CODE', 'CODE_FAILED')`);
        await queryRunner.query(`CREATE TABLE "login_events" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "userId" uuid, "identifier" character varying(255) NOT NULL, "ip" character varying(64), "userAgent" character varying(300), "outcome" "public"."login_events_outcome_enum" NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_5cd6102474db62bc181590b9902" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_129f9a341354255d7735fe495c" ON "login_events"  ("createdAt") `);
        await queryRunner.query(`CREATE INDEX "IDX_e94e3aaed1fbfa905394ccb667" ON "login_events"  ("userId", "createdAt") `);
        await queryRunner.query(`CREATE TABLE "login_throttle" ("key" character varying(300) NOT NULL, "failures" integer NOT NULL DEFAULT '0', "locks" integer NOT NULL DEFAULT '0', "lockedUntil" TIMESTAMP WITH TIME ZONE, "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL, CONSTRAINT "PK_14c03bac82292a8310c54cb98d0" PRIMARY KEY ("key"))`);
        await queryRunner.query(`CREATE TABLE "trusted_devices" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "userId" uuid NOT NULL, "tokenHash" character varying(64) NOT NULL, "userAgent" character varying(300), "ip" character varying(64), "expiresAt" TIMESTAMP WITH TIME ZONE NOT NULL, "lastUsedAt" TIMESTAMP WITH TIME ZONE, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_bc545fd72c357ff2edc8bbc7deb" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_7658b89ffdb76e2df93fb913a8" ON "trusted_devices"  ("tokenHash") `);
        await queryRunner.query(`CREATE TABLE "login_challenges" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "userId" uuid NOT NULL, "codeHash" character varying(64) NOT NULL, "attempts" integer NOT NULL DEFAULT '0', "expiresAt" TIMESTAMP WITH TIME ZONE NOT NULL, "usedAt" TIMESTAMP WITH TIME ZONE, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_85b9467d340eb112cb0fa7a0cde" PRIMARY KEY ("id"))`);
        await queryRunner.query(`ALTER TABLE "payments" ADD "updatedAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()`);
        // Existing payments: their last change is unknown, so it's their creation (no old bounce alerts).
        await queryRunner.query(`UPDATE "payments" SET "updatedAt" = "createdAt"`);
        await queryRunner.query(`ALTER TABLE "users" ADD "tokenVersion" integer NOT NULL DEFAULT '0'`);
        await queryRunner.query(`ALTER TABLE "users" ADD "twoFactor" boolean NOT NULL DEFAULT false`);
        await queryRunner.query(`ALTER TABLE "login_events" ADD CONSTRAINT "FK_1fd154de0075f094be611bed079" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "trusted_devices" ADD CONSTRAINT "FK_d1623ce96eb58dbfc177e00e413" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "login_challenges" ADD CONSTRAINT "FK_32964d33d14f55fba6e83ee9045" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "login_challenges" DROP CONSTRAINT "FK_32964d33d14f55fba6e83ee9045"`);
        await queryRunner.query(`ALTER TABLE "trusted_devices" DROP CONSTRAINT "FK_d1623ce96eb58dbfc177e00e413"`);
        await queryRunner.query(`ALTER TABLE "login_events" DROP CONSTRAINT "FK_1fd154de0075f094be611bed079"`);
        await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "twoFactor"`);
        await queryRunner.query(`ALTER TABLE "users" DROP COLUMN "tokenVersion"`);
        await queryRunner.query(`ALTER TABLE "payments" DROP COLUMN "updatedAt"`);
        await queryRunner.query(`DROP TABLE "login_challenges"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_7658b89ffdb76e2df93fb913a8"`);
        await queryRunner.query(`DROP TABLE "trusted_devices"`);
        await queryRunner.query(`DROP TABLE "login_throttle"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_e94e3aaed1fbfa905394ccb667"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_129f9a341354255d7735fe495c"`);
        await queryRunner.query(`DROP TABLE "login_events"`);
        await queryRunner.query(`DROP TYPE "public"."login_events_outcome_enum"`);
        await queryRunner.query(`DROP TABLE "credit_alert_levels"`);
        await queryRunner.query(`DROP TABLE "alert_marks"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_a5b20641430041a3207e8cd471"`);
        await queryRunner.query(`DROP TABLE "email_log"`);
        await queryRunner.query(`DROP TYPE "public"."email_log_status_enum"`);
        await queryRunner.query(`DROP TYPE "public"."email_log_kind_enum"`);
        await queryRunner.query(`DROP TABLE "settings"`);
    }

}
