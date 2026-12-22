import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Sisipkan placeholder {{posSetupSection}} ke template email `welcome`
 * (link "Atur Password Saji" dari POS). Diperlukan karena seed melewati
 * slug yang sudah ada di DB.
 */
export class AddPosSetupToWelcomeTemplate1723144400000 implements MigrationInterface {
  public name = 'AddPosSetupToWelcomeTemplate1723144400000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "email_templates"
      SET "template" = replace(
            "template",
            '<p>Jika Anda memiliki pertanyaan',
            '{{posSetupSection}}<p>Jika Anda memiliki pertanyaan'
          ),
          "updated_at" = now()
      WHERE "slug" = 'welcome'
        AND strpos("template", '{{posSetupSection}}') = 0
        AND strpos("template", '<p>Jika Anda memiliki pertanyaan') > 0
    `);
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      UPDATE "email_templates"
      SET "template" = replace("template", '{{posSetupSection}}', ''),
          "updated_at" = now()
      WHERE "slug" = 'welcome'
        AND strpos("template", '{{posSetupSection}}') > 0
    `);
  }
}
