import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Email user cukup unik di antara user yang BELUM dihapus.
 *
 * Sebelumnya constraint "uq_users_email" juga menghitung user yang sudah
 * di-soft-delete, sehingga membuat ulang user dengan email yang sama gagal
 * (duplicate key → 500). Diganti partial unique index WHERE deleted_at IS NULL.
 */
export class UsersEmailUniqueAmongActive1723144600000 implements MigrationInterface {
  public name = 'UsersEmailUniqueAmongActive1723144600000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `ALTER TABLE "users" DROP CONSTRAINT IF EXISTS "uq_users_email"`,
    );
    await queryRunner.query(`
      CREATE UNIQUE INDEX IF NOT EXISTS "uq_users_email_not_deleted"
        ON "users" ("email")
        WHERE "deleted_at" IS NULL
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    // Gagal kalau sudah ada email yang sama antara user terhapus dan user aktif;
    // hapus permanen baris yang terhapus dulu sebelum rollback.
    await queryRunner.query(
      `DROP INDEX IF EXISTS "uq_users_email_not_deleted"`,
    );
    await queryRunner.query(
      `ALTER TABLE "users" ADD CONSTRAINT "uq_users_email" UNIQUE ("email")`,
    );
  }
}
