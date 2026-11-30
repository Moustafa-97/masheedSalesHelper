import type { MigrationInterface, QueryRunner } from "typeorm";

export class Portal1796050387862 implements MigrationInterface {
    name = 'Portal1796050387862'

    public async up(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`CREATE TABLE "portal_invites" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "userId" uuid NOT NULL, "tokenHash" character varying(64) NOT NULL, "expiresAt" TIMESTAMP WITH TIME ZONE NOT NULL, "usedAt" TIMESTAMP WITH TIME ZONE, "createdById" uuid NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_2776f7ef3fc8bf089978bd3070e" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE UNIQUE INDEX "IDX_a4cc683e9902c4ac974c6f7a5b" ON "portal_invites"  ("tokenHash") `);
        await queryRunner.query(`CREATE TABLE "portal_views" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "userId" uuid NOT NULL, "clientId" uuid NOT NULL, "action" character varying(30) NOT NULL, "ref" character varying(200), "ip" character varying(64), "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), CONSTRAINT "PK_95e4fffa5a433ec7069466b22a3" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_7ed857447e163a46de305271cc" ON "portal_views"  ("clientId", "createdAt") `);
        await queryRunner.query(`CREATE TABLE "balance_confirmations" ("id" uuid NOT NULL DEFAULT gen_random_uuid(), "clientId" uuid NOT NULL, "asOfDate" date NOT NULL, "balance" numeric(14,2) NOT NULL, "receivedDate" date NOT NULL, "fileId" uuid NOT NULL, "notes" text, "createdById" uuid NOT NULL, "createdAt" TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(), "removedAt" TIMESTAMP WITH TIME ZONE, "removedReason" text, CONSTRAINT "PK_d3af8a66242577047cde0fff53e" PRIMARY KEY ("id"))`);
        await queryRunner.query(`CREATE INDEX "IDX_e43620eb99fd58f30c28f5b36c" ON "balance_confirmations"  ("clientId", "asOfDate") `);
        await queryRunner.query(`ALTER TABLE "portal_invites" ADD CONSTRAINT "FK_4b5273b88421150281d998e253f" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "portal_views" ADD CONSTRAINT "FK_671be630d6cb18069378449abe2" FOREIGN KEY ("userId") REFERENCES "users"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "balance_confirmations" ADD CONSTRAINT "FK_044adadf9e42dce3774d99463e9" FOREIGN KEY ("clientId") REFERENCES "clients"("id") ON DELETE CASCADE ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "balance_confirmations" ADD CONSTRAINT "FK_5363e718265933a0a0239489543" FOREIGN KEY ("fileId") REFERENCES "files"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
        await queryRunner.query(`ALTER TABLE "balance_confirmations" ADD CONSTRAINT "FK_164bf63fa0454a07db7e36a11aa" FOREIGN KEY ("createdById") REFERENCES "users"("id") ON DELETE RESTRICT ON UPDATE NO ACTION`);
    }

    public async down(queryRunner: QueryRunner): Promise<void> {
        await queryRunner.query(`ALTER TABLE "balance_confirmations" DROP CONSTRAINT "FK_164bf63fa0454a07db7e36a11aa"`);
        await queryRunner.query(`ALTER TABLE "balance_confirmations" DROP CONSTRAINT "FK_5363e718265933a0a0239489543"`);
        await queryRunner.query(`ALTER TABLE "balance_confirmations" DROP CONSTRAINT "FK_044adadf9e42dce3774d99463e9"`);
        await queryRunner.query(`ALTER TABLE "portal_views" DROP CONSTRAINT "FK_671be630d6cb18069378449abe2"`);
        await queryRunner.query(`ALTER TABLE "portal_invites" DROP CONSTRAINT "FK_4b5273b88421150281d998e253f"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_e43620eb99fd58f30c28f5b36c"`);
        await queryRunner.query(`DROP TABLE "balance_confirmations"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_7ed857447e163a46de305271cc"`);
        await queryRunner.query(`DROP TABLE "portal_views"`);
        await queryRunner.query(`DROP INDEX "public"."IDX_a4cc683e9902c4ac974c6f7a5b"`);
        await queryRunner.query(`DROP TABLE "portal_invites"`);
    }

}
