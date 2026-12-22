import { BadRequestException } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Test, TestingModule } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import * as bcrypt from 'bcrypt';
import { createHash } from 'crypto';
import {
  INVALID_INVITATION_MESSAGE,
  USER_INVITATION_TEMPLATE_SLUG,
  UserInvitationService,
} from '../../src/service/modules/users/user-invitation.service';
import { UserInvitationRepository } from '../../src/repositories/modules/user-invitation.repository';
import { EmailTemplateRepository } from '../../src/repositories/modules/email-template.repository';
import { AuditLogService } from '../../src/service/modules/audit-logs/audit-log.service';
import {
  EMAIL_NOTIFICATION_JOB,
  EMAIL_NOTIFICATION_QUEUE,
  EmailNotificationJobPayload,
} from '../../src/queues/jobs/email-notification.job';
import { UserInvitation } from '../../src/models/user-invitation.model';
import { User } from '../../src/models/user.model';
import { AuditAction } from '../../src/types/enums/audit-action.enum';
import { TEST_PASSWORD_PLAIN, TEST_USER_ID } from '../config/constants';
import {
  buildUser,
  mockAuditLogService,
  mockConfigService,
  mockEmailQueue,
  mockEmailTemplateRepository,
  mockUserInvitationRepository,
} from '../config/functionUnitTest';

const TEST_INVITATION_ID = 'c4c4c4c4-9999-4000-8000-c4c4c4c4c4c4';
const VALID_TOKEN = 'a'.repeat(64);

const sha256 = (value: string) =>
  createHash('sha256').update(value).digest('hex');

function buildInvitation(
  overrides: Partial<UserInvitation> = {},
): UserInvitation {
  const invitation = new UserInvitation();
  invitation.id = TEST_INVITATION_ID;
  invitation.userId = TEST_USER_ID;
  invitation.tokenHash = sha256(VALID_TOKEN);
  invitation.expiresAt = new Date(Date.now() + 60 * 60 * 1000);
  invitation.usedAt = null;
  invitation.createdAt = new Date();
  invitation.user = buildUser({ passwordSetAt: null });
  return Object.assign(invitation, overrides);
}

describe('UserInvitationService', () => {
  let service: UserInvitationService;
  let repository: ReturnType<typeof mockUserInvitationRepository>;
  let emailTemplateRepository: ReturnType<typeof mockEmailTemplateRepository>;
  let emailQueue: ReturnType<typeof mockEmailQueue>;
  let auditLogService: ReturnType<typeof mockAuditLogService>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        UserInvitationService,
        {
          provide: UserInvitationRepository,
          useFactory: mockUserInvitationRepository,
        },
        {
          provide: EmailTemplateRepository,
          useFactory: mockEmailTemplateRepository,
        },
        {
          provide: ConfigService,
          useFactory: () =>
            mockConfigService({
              'invitation.frontendUrl': 'https://console.example.com/',
              'invitation.expiresHours': 72,
            }),
        },
        { provide: AuditLogService, useFactory: mockAuditLogService },
        {
          provide: getQueueToken(EMAIL_NOTIFICATION_QUEUE),
          useFactory: mockEmailQueue,
        },
      ],
    }).compile();

    service = module.get(UserInvitationService);
    repository = module.get(UserInvitationRepository);
    emailTemplateRepository = module.get(EmailTemplateRepository);
    emailQueue = module.get(getQueueToken(EMAIL_NOTIFICATION_QUEUE));
    auditLogService = module.get(AuditLogService);
  });

  afterEach(() => jest.clearAllMocks());

  // -------------------------------------------------------------------------
  // issue
  // -------------------------------------------------------------------------

  describe('issue', () => {
    it('harus menyimpan hash token (bukan plaintext) dan queue email berisi link yang cocok', async () => {
      const user = buildUser({ fullName: 'Budi <b>$&', passwordSetAt: null });
      repository.create.mockImplementation((data: Partial<UserInvitation>) =>
        Promise.resolve(buildInvitation(data)),
      );

      const before = Date.now();
      const result = await service.issue(user);

      // Undangan lama dibatalkan sebelum membuat yang baru
      expect(repository.invalidateUnusedByUserId).toHaveBeenCalledWith(user.id);
      expect(
        repository.invalidateUnusedByUserId.mock.invocationCallOrder[0],
      ).toBeLessThan(repository.create.mock.invocationCallOrder[0]);

      const [created] = repository.create.mock.calls[0] as [
        { userId: string; tokenHash: string; expiresAt: Date },
      ];
      expect(created.userId).toBe(user.id);
      expect(created.tokenHash).toMatch(/^[a-f0-9]{64}$/);

      // expiresAt ≈ now + 72 jam
      const expectedMs = before + 72 * 3600 * 1000;
      expect(created.expiresAt.getTime()).toBeGreaterThanOrEqual(expectedMs);
      expect(created.expiresAt.getTime()).toBeLessThan(expectedMs + 5000);
      expect(result).toEqual({ expiresAt: created.expiresAt });

      // Link email memakai token plaintext yang hash-nya = tokenHash tersimpan
      const [slug, vars] = emailTemplateRepository.render.mock.calls[0] as [
        string,
        Record<string, string>,
      ];
      expect(slug).toBe(USER_INVITATION_TEMPLATE_SLUG);
      const match =
        /^https:\/\/console\.example\.com\/set-password\?token=([a-f0-9]{64})$/.exec(
          vars.setupUrl,
        );
      expect(match).not.toBeNull();
      const plainToken = match![1];
      expect(plainToken).not.toBe(created.tokenHash);
      expect(sha256(plainToken)).toBe(created.tokenHash);

      // Nilai di-escape (termasuk `$`)
      expect(vars.fullName).toBe('Budi &lt;b&gt;&#36;&amp;');
      expect(vars.role).toBe(user.role);
      expect(vars.expiresAt).toContain('pukul');

      const [jobName, payload, opts] = emailQueue.add.mock.calls[0] as [
        string,
        EmailNotificationJobPayload,
        Record<string, unknown>,
      ];
      expect(jobName).toBe(EMAIL_NOTIFICATION_JOB);
      expect(payload.recipient).toBe(user.email);
      expect(payload.notificationId).toBeUndefined();
      expect(opts).toEqual(
        expect.objectContaining({ removeOnComplete: true, removeOnFail: true }),
      );
    });

    it('harus menghasilkan token berbeda setiap kali', async () => {
      repository.create.mockResolvedValue(buildInvitation());
      const user = buildUser({ passwordSetAt: null });

      await service.issue(user);
      await service.issue(user);

      const hashes = repository.create.mock.calls.map(
        (c: [{ tokenHash: string }]) => c[0].tokenHash,
      );
      expect(hashes[0]).not.toBe(hashes[1]);
    });
  });

  // -------------------------------------------------------------------------
  // verify
  // -------------------------------------------------------------------------

  describe('verify', () => {
    it('harus mengembalikan fullName, email, expiresAt untuk token valid', async () => {
      const invitation = buildInvitation();
      repository.findByTokenHash.mockResolvedValue(invitation);

      const result = await service.verify(VALID_TOKEN);

      expect(repository.findByTokenHash).toHaveBeenCalledWith(
        sha256(VALID_TOKEN),
      );
      expect(result).toEqual({
        fullName: invitation.user.fullName,
        email: invitation.user.email,
        expiresAt: invitation.expiresAt,
      });
    });

    const invalidCases: Array<[string, () => UserInvitation | null]> = [
      ['token tidak dikenal', () => null],
      [
        'undangan kedaluwarsa',
        () => buildInvitation({ expiresAt: new Date(Date.now() - 1000) }),
      ],
      ['undangan sudah dipakai', () => buildInvitation({ usedAt: new Date() })],
      [
        'user sudah dihapus',
        () =>
          buildInvitation({
            user: buildUser({ deletedAt: new Date(), passwordSetAt: null }),
          }),
      ],
      [
        'user nonaktif',
        () =>
          buildInvitation({
            user: buildUser({ isActive: false, passwordSetAt: null }),
          }),
      ],
    ];

    it.each(invalidCases)(
      'harus throw 400 jika %s',
      async (_label, factory) => {
        repository.findByTokenHash.mockResolvedValue(factory());

        await expect(service.verify(VALID_TOKEN)).rejects.toThrow(
          new BadRequestException(INVALID_INVITATION_MESSAGE),
        );
      },
    );

    it('harus throw 400 tanpa query DB jika format token salah', async () => {
      await expect(service.verify('bukan-token')).rejects.toThrow(
        new BadRequestException(INVALID_INVITATION_MESSAGE),
      );
      await expect(
        service.verify(undefined as unknown as string),
      ).rejects.toThrow(BadRequestException);
      expect(repository.findByTokenHash).not.toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // setPassword
  // -------------------------------------------------------------------------

  describe('setPassword', () => {
    /**
     * Fake repository stateful: redeem() meniru semantik transaksi SQL
     * (klaim hanya jika used_at NULL & belum kedaluwarsa).
     */
    function useStatefulRepository(invitation: UserInvitation, user: User) {
      repository.findByTokenHash.mockImplementation((hash: string) =>
        Promise.resolve(hash === invitation.tokenHash ? invitation : null),
      );
      repository.redeem.mockImplementation(
        (invitationId: string, userId: string, passwordHash: string) => {
          if (
            invitationId !== invitation.id ||
            userId !== user.id ||
            invitation.usedAt ||
            invitation.expiresAt.getTime() <= Date.now()
          ) {
            return Promise.resolve(false);
          }
          invitation.usedAt = new Date();
          user.passwordHash = passwordHash;
          user.passwordSetAt = new Date();
          return Promise.resolve(true);
        },
      );
    }

    it('happy path: set hash password, passwordSetAt, usedAt, audit log; lalu tolak reuse', async () => {
      const user = buildUser({ passwordSetAt: null });
      const invitation = buildInvitation({ user });
      useStatefulRepository(invitation, user);

      await service.setPassword(
        VALID_TOKEN,
        TEST_PASSWORD_PLAIN,
        '127.0.0.1',
        'jest',
      );

      expect(invitation.usedAt).toBeInstanceOf(Date);
      expect(user.passwordSetAt).toBeInstanceOf(Date);
      expect(user.passwordHash).not.toBe(TEST_PASSWORD_PLAIN);
      await expect(
        bcrypt.compare(TEST_PASSWORD_PLAIN, user.passwordHash),
      ).resolves.toBe(true);

      expect(auditLogService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: TEST_USER_ID,
          action: AuditAction.USER_PASSWORD_SET,
          targetId: TEST_USER_ID,
          ipAddress: '127.0.0.1',
          userAgent: 'jest',
        }),
      );

      // Token yang sama tidak bisa dipakai lagi
      await expect(
        service.setPassword(VALID_TOKEN, 'AnotherPass@123'),
      ).rejects.toThrow(new BadRequestException(INVALID_INVITATION_MESSAGE));
      expect(repository.redeem).toHaveBeenCalledTimes(1);
    });

    it('harus throw 400 jika redeem gagal (race / sudah dipakai di request lain)', async () => {
      repository.findByTokenHash.mockResolvedValue(buildInvitation());
      repository.redeem.mockResolvedValue(false);

      await expect(
        service.setPassword(VALID_TOKEN, TEST_PASSWORD_PLAIN),
      ).rejects.toThrow(new BadRequestException(INVALID_INVITATION_MESSAGE));
      expect(auditLogService.log).not.toHaveBeenCalled();
    });

    it('harus throw 400 dan tidak redeem jika undangan kedaluwarsa', async () => {
      repository.findByTokenHash.mockResolvedValue(
        buildInvitation({ expiresAt: new Date(Date.now() - 1000) }),
      );

      await expect(
        service.setPassword(VALID_TOKEN, TEST_PASSWORD_PLAIN),
      ).rejects.toThrow(BadRequestException);
      expect(repository.redeem).not.toHaveBeenCalled();
    });
  });
});
