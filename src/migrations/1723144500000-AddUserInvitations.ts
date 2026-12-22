import { MigrationInterface, QueryRunner } from 'typeorm';

/**
 * Undangan user Console (set password via email):
 *   - users.password_set_at (NULL = undangan belum diselesaikan).
 *     User yang sudah ada dianggap sudah mengatur password.
 *   - Tabel user_invitations (hanya menyimpan hash SHA-256 token).
 *   - Template email `user-invitation` (seed melewati slug yang sudah ada,
 *     jadi DB existing perlu insert di sini). Isi template sengaja di-snapshot
 *     di migration ini (identik dengan src/seeds/email-template.seed.ts).
 */
const USER_INVITATION_SUBJECT = 'Undangan Agilix Console — atur password Anda';

const USER_INVITATION_TEMPLATE = `<!DOCTYPE html PUBLIC "-//W3C//DTD XHTML 1.0 Transitional//EN" "http://www.w3.org/TR/xhtml1/DTD/xhtml1-transitional.dtd">
<html xmlns="http://www.w3.org/1999/xhtml">
<head>
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <meta http-equiv="Content-Type" content="text/html; charset=UTF-8" />
  <title>Undangan Agilix Console</title>
  <style type="text/css">
    @import url("https://fonts.googleapis.com/css?family=Nunito+Sans:400,700&display=swap");
    body { width:100%!important; height:100%; margin:0; -webkit-text-size-adjust:none; background-color:#F2F4F6; font-family:"Nunito Sans",Helvetica,Arial,sans-serif; }
    a { color:#1A3A5C; }
    td { word-break:break-word; }
    h1 { margin-top:0; color:#1A3A5C; font-size:22px; font-weight:bold; }
    h2 { margin-top:0; color:#1A3A5C; font-size:16px; font-weight:bold; }
    p { margin:.4em 0 1.1875em; font-size:14px; line-height:1.625; color:#51545E; }
    .email-wrapper { width:100%; margin:0; padding:0; background-color:#F2F4F6; }
    .email-body_inner { width:570px; margin:0 auto; padding:0; background-color:#FFFFFF; border-radius:8px; overflow:hidden; }
    .email-footer { width:570px; margin:0 auto; padding:20px 0; text-align:center; }
    .email-footer p { color:#A8AAAF; font-size:12px; }
    .masthead { background-color:#1A3A5C; padding:30px 45px; text-align:center; }
    .masthead-title { color:#FFFFFF; font-size:24px; font-weight:bold; letter-spacing:2px; margin:0; }
    .masthead-subtitle { color:#A8C4E0; font-size:12px; margin:4px 0 0 0; }
    .content-cell { padding:45px; }
    .divider { border:none; border-top:1px solid #EAEAEC; margin:24px 0; }
    .badge { display:inline-block; background-color:#E8F0F8; color:#1A3A5C; font-size:12px; font-weight:bold; padding:4px 12px; border-radius:20px; }
    .footer-bar { background-color:#1A3A5C; height:6px; }
    @media only screen and (max-width:600px) { .email-body_inner,.email-footer { width:100%!important; } .content-cell { padding:24px!important; } }
  </style>
</head>
<body style="margin:0;padding:0;">
  <table class="email-wrapper" width="100%" cellpadding="0" cellspacing="0">
    <tr><td align="center" style="padding:40px 0;">
      <table class="email-body_inner" width="570" cellpadding="0" cellspacing="0">
        <tr><td class="masthead">
          <p class="masthead-title">AGILIX</p>
          <p class="masthead-subtitle">SaaS Monitoring Tenant POS</p>
        </td></tr>
        <tr><td class="content-cell">
          <h1>Halo, {{fullName}}!</h1>
          <p>Anda telah ditambahkan ke <strong>Agilix Console</strong> sebagai <span class="badge">{{role}}</span>.</p>
          <p>Untuk mulai menggunakan akun Anda, silakan atur password terlebih dahulu melalui tombol di bawah ini.</p>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0;">
            <tr><td align="center">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                <tr><td align="center" bgcolor="#1A3A5C" style="border-radius:6px;background-color:#1A3A5C;">
                  <a href="{{setupUrl}}" target="_blank" rel="noopener" style="display:inline-block;padding:12px 28px;font-family:'Nunito Sans',Helvetica,Arial,sans-serif;font-size:15px;font-weight:bold;color:#FFFFFF;text-decoration:none;border-radius:6px;border:1px solid #1A3A5C;">Atur Password</a>
                </td></tr>
              </table>
            </td></tr>
          </table>
          <p>Link berlaku sampai <strong>{{expiresAt}} WIB</strong> dan hanya dapat digunakan satu kali.</p>
          <p style="font-size:12px;color:#A8AAAF;">Jika tombol di atas tidak berfungsi, salin dan buka link berikut di browser Anda:<br /><a href="{{setupUrl}}" target="_blank" rel="noopener" style="color:#1A3A5C;word-break:break-all;">{{setupUrl}}</a></p>
          <hr class="divider" />
          <p>Jika Anda tidak merasa menunggu undangan ini, abaikan saja email ini — tidak ada perubahan apa pun pada akun Anda.</p>
          <p>Salam,<br /><strong>Tim Agilix</strong></p>
        </td></tr>
        <tr><td class="footer-bar"></td></tr>
      </table>
      <table class="email-footer" width="570" cellpadding="0" cellspacing="0">
        <tr><td>
          <p>Email ini dikirim secara otomatis oleh sistem Agilix. Mohon tidak membalas email ini.</p>
          <p>© 2026 Agilix. All rights reserved.</p>
        </td></tr>
      </table>
    </td></tr>
  </table>
</body>
</html>`;

export class AddUserInvitations1723144500000 implements MigrationInterface {
  public name = 'AddUserInvitations1723144500000';

  public async up(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(`
      ALTER TABLE "users" ADD COLUMN "password_set_at" TIMESTAMPTZ DEFAULT NULL
    `);
    await queryRunner.query(`
      UPDATE "users" SET "password_set_at" = "created_at" WHERE "password_set_at" IS NULL
    `);

    await queryRunner.query(`
      CREATE TABLE "user_invitations" (
        "id"          UUID          NOT NULL DEFAULT gen_random_uuid(),
        "user_id"     UUID          NOT NULL,
        "token_hash"  VARCHAR(64)   NOT NULL,
        "expires_at"  TIMESTAMPTZ   NOT NULL,
        "used_at"     TIMESTAMPTZ           DEFAULT NULL,
        "created_at"  TIMESTAMPTZ   NOT NULL DEFAULT NOW(),

        CONSTRAINT "pk_user_invitations" PRIMARY KEY ("id"),
        CONSTRAINT "uq_user_invitations_token_hash" UNIQUE ("token_hash"),
        CONSTRAINT "fk_user_invitations_user_id"
          FOREIGN KEY ("user_id") REFERENCES "users"("id") ON DELETE CASCADE
      )
    `);
    await queryRunner.query(
      `CREATE INDEX "idx_user_invitations_user_id" ON "user_invitations" ("user_id")`,
    );

    await queryRunner.query(
      `INSERT INTO "email_templates" ("slug", "subject", "template")
       VALUES ($1, $2, $3)
       ON CONFLICT ("slug") DO NOTHING`,
      ['user-invitation', USER_INVITATION_SUBJECT, USER_INVITATION_TEMPLATE],
    );
  }

  public async down(queryRunner: QueryRunner): Promise<void> {
    await queryRunner.query(
      `DELETE FROM "email_templates" WHERE "slug" = 'user-invitation'`,
    );
    await queryRunner.query(
      `DROP INDEX IF EXISTS "idx_user_invitations_user_id"`,
    );
    await queryRunner.query(`DROP TABLE IF EXISTS "user_invitations"`);
    await queryRunner.query(
      `ALTER TABLE "users" DROP COLUMN IF EXISTS "password_set_at"`,
    );
  }
}
