import {
  BadGatewayException,
  BadRequestException,
  InternalServerErrorException,
  NotFoundException,
} from '@nestjs/common';
import { Test, TestingModule } from '@nestjs/testing';
import { getQueueToken } from '@nestjs/bullmq';
import { TenantService } from '../../src/service/modules/tenants/tenant.service';
import { TenantRepository } from '../../src/repositories/modules/tenant.repository';
import { AuditLogService } from '../../src/service/modules/audit-logs/audit-log.service';
import { EventPublisherService } from '../../src/events/event-publisher.service';
import { NotificationService } from '../../src/service/modules/notifications/notification.service';
import { EmailTemplateRepository } from '../../src/repositories/modules/email-template.repository';
import { WebhookDispatcherService } from '../../src/service/modules/webhook-dispatcher.service';
import { EMAIL_NOTIFICATION_QUEUE } from '../../src/queues/jobs/email-notification.job';
import { TenantStatus } from '../../src/types/enums/tenant-status.enum';
import { PlanType } from '../../src/types/enums/plan-type.enum';
import { AuditAction } from '../../src/types/enums/audit-action.enum';
import {
  TEST_TENANT_ID,
  TEST_USER_ID,
  FUTURE_EXPIRY_DATE,
  PAST_EXPIRY_DATE,
  TEST_BUSINESS_NAME,
} from '../config/constants';
import {
  buildTenant,
  buildPaginatedResult,
  mockTenantRepository,
  mockAuditLogService,
  mockEventPublisherService,
  mockNotificationService,
  mockEmailTemplateRepository,
  mockWebhookDispatcherService,
  mockEmailQueue,
} from '../config/functionUnitTest';

describe('TenantService', () => {
  let service: TenantService;
  let repository: ReturnType<typeof mockTenantRepository>;
  let auditLogService: ReturnType<typeof mockAuditLogService>;
  let eventPublisher: ReturnType<typeof mockEventPublisherService>;
  let webhookDispatcher: ReturnType<typeof mockWebhookDispatcherService>;
  let emailTemplateRepository: ReturnType<typeof mockEmailTemplateRepository>;
  let emailQueue: ReturnType<typeof mockEmailQueue>;

  beforeEach(async () => {
    const module: TestingModule = await Test.createTestingModule({
      providers: [
        TenantService,
        { provide: TenantRepository, useFactory: mockTenantRepository },
        { provide: AuditLogService, useFactory: mockAuditLogService },
        {
          provide: EventPublisherService,
          useFactory: mockEventPublisherService,
        },
        { provide: NotificationService, useFactory: mockNotificationService },
        {
          provide: EmailTemplateRepository,
          useFactory: mockEmailTemplateRepository,
        },
        {
          provide: WebhookDispatcherService,
          useFactory: mockWebhookDispatcherService,
        },
        {
          provide: getQueueToken(EMAIL_NOTIFICATION_QUEUE),
          useFactory: mockEmailQueue,
        },
      ],
    }).compile();

    service = module.get<TenantService>(TenantService);
    repository = module.get(TenantRepository);
    auditLogService = module.get(AuditLogService);
    eventPublisher = module.get(EventPublisherService);
    webhookDispatcher = module.get(WebhookDispatcherService);
    emailTemplateRepository = module.get(EmailTemplateRepository);
    emailQueue = module.get(getQueueToken(EMAIL_NOTIFICATION_QUEUE));
  });

  afterEach(() => jest.clearAllMocks());

  describe('findAll', () => {
    it('harus mengembalikan paginated result dari repository', async () => {
      const paginated = buildPaginatedResult([buildTenant()]);
      repository.findAll.mockResolvedValue(paginated);

      const result = await service.findAll({ page: 1, limit: 10 });

      expect(repository.findAll).toHaveBeenCalledWith(
        expect.objectContaining({ page: 1, limit: 10 }),
      );
      expect(result).toEqual(paginated);
    });
  });

  describe('findById', () => {
    it('harus mengembalikan tenant jika ditemukan', async () => {
      const tenant = buildTenant();
      repository.findById.mockResolvedValue(tenant);

      const result = await service.findById(TEST_TENANT_ID);

      expect(result).toEqual(tenant);
    });

    it('harus throw NotFoundException jika tenant tidak ada', async () => {
      repository.findById.mockResolvedValue(null);

      await expect(service.findById('nonexistent-id')).rejects.toThrow(
        NotFoundException,
      );
    });
  });

  describe('create', () => {
    const createDto = {
      businessName: TEST_BUSINESS_NAME,
      ownerName: 'John Doe',
      ownerEmail: 'owner@example.com',
      planType: PlanType.MONTHLY,
      outletCount: 3,
      expiryDate: FUTURE_EXPIRY_DATE.toISOString().split('T')[0],
    };

    it('harus membuat tenant dan memanggil AuditLogService', async () => {
      const tenant = buildTenant();
      repository.create.mockResolvedValue(tenant);
      auditLogService.log.mockResolvedValue(undefined);

      const result = await service.create(createDto, TEST_USER_ID);

      expect(repository.create).toHaveBeenCalledWith(
        expect.objectContaining({
          businessName: createDto.businessName,
          status: TenantStatus.ACTIVE,
          createdBy: TEST_USER_ID,
        }),
      );
      expect(auditLogService.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: AuditAction.TENANT_CREATED }),
      );
      expect(result).toEqual(tenant);
    });

    it('harus menunggu webhook tenant.created dan menyertakan link setup password Saji di email', async () => {
      const tenant = buildTenant();
      repository.create.mockResolvedValue(tenant);
      const setupUrl =
        'https://pos.example.com/auth/set-password?token=abc&x=1"<b>';
      webhookDispatcher.dispatchAndRead.mockResolvedValue({
        ownerSetupUrl: setupUrl,
        expiresAt: '2026-12-25T07:30:00.000Z',
      });

      const result = await service.create(createDto, TEST_USER_ID);

      expect(webhookDispatcher.dispatchAndRead).toHaveBeenCalledWith(
        expect.any(Object),
        'tenant.created',
        expect.objectContaining({ tenantId: tenant.id }),
      );
      expect(webhookDispatcher.dispatch).not.toHaveBeenCalledWith(
        expect.anything(),
        'tenant.created',
        expect.anything(),
      );

      const [slug, vars] = emailTemplateRepository.render.mock.calls[0] as [
        string,
        Record<string, string>,
      ];
      expect(slug).toBe('welcome');
      const section = vars.posSetupSection;
      expect(section).toContain('Atur Password Saji');
      expect(section).toContain(
        'https://pos.example.com/auth/set-password?token=abc&amp;x=1&quot;&lt;b&gt;',
      );
      expect(section).not.toContain(setupUrl);
      expect(section).toContain('25 Desember 2026 pukul 14.30 WIB');
      expect(emailQueue.add).toHaveBeenCalled();
      expect(result).toEqual(tenant);
    });

    it('harus mengabaikan ownerSetupUrl yang bukan http(s)', async () => {
      repository.create.mockResolvedValue(buildTenant());
      webhookDispatcher.dispatchAndRead.mockResolvedValue({
        ownerSetupUrl: 'javascript:alert(1)',
        expiresAt: 'bukan-tanggal',
      });

      await service.create(createDto, TEST_USER_ID);

      const vars = (
        emailTemplateRepository.render.mock.calls[0] as [
          string,
          Record<string, string>,
        ]
      )[1];
      expect(vars.posSetupSection).toBe('');
    });

    it('harus tetap membuat tenant tanpa link setup jika webhook gagal (null)', async () => {
      const tenant = buildTenant();
      repository.create.mockResolvedValue(tenant);
      webhookDispatcher.dispatchAndRead.mockResolvedValue(null);

      const result = await service.create(createDto, TEST_USER_ID);

      const vars = (
        emailTemplateRepository.render.mock.calls[0] as [
          string,
          Record<string, string>,
        ]
      )[1];
      expect(vars.posSetupSection).toBe('');
      expect(emailQueue.add).toHaveBeenCalled();
      expect(result).toEqual(tenant);
    });

    it('harus throw BadRequestException jika expiryDate sudah lewat', async () => {
      await expect(
        service.create(
          {
            ...createDto,
            expiryDate: PAST_EXPIRY_DATE.toISOString().split('T')[0],
          },
          TEST_USER_ID,
        ),
      ).rejects.toThrow(BadRequestException);

      expect(repository.create).not.toHaveBeenCalled();
    });
  });

  describe('update', () => {
    it('harus mengupdate tenant dan memanggil AuditLogService', async () => {
      const tenant = buildTenant();
      const updated = buildTenant({ businessName: 'Updated Store' });
      repository.findById.mockResolvedValue(tenant);
      repository.update.mockResolvedValue(updated);
      auditLogService.log.mockResolvedValue(undefined);

      const result = await service.update(
        TEST_TENANT_ID,
        { businessName: 'Updated Store' },
        TEST_USER_ID,
      );

      expect(auditLogService.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: AuditAction.TENANT_UPDATED }),
      );
      expect(result.businessName).toBe('Updated Store');
    });

    it('harus throw NotFoundException jika tenant tidak ada', async () => {
      repository.findById.mockResolvedValue(null);

      await expect(
        service.update('nonexistent-id', {}, TEST_USER_ID),
      ).rejects.toThrow(NotFoundException);
      expect(repository.update).not.toHaveBeenCalled();
    });
  });

  describe('lock', () => {
    it('harus mengunci tenant, memanggil AuditLogService, dan mempublish SSE event', async () => {
      const tenant = buildTenant({ status: TenantStatus.ACTIVE });
      const locked = buildTenant({ status: TenantStatus.LOCKED });
      repository.findById.mockResolvedValue(tenant);
      repository.update.mockResolvedValue(locked);
      auditLogService.log.mockResolvedValue(undefined);

      const result = await service.lock(TEST_TENANT_ID, TEST_USER_ID);

      expect(repository.update).toHaveBeenCalledWith(TEST_TENANT_ID, {
        status: TenantStatus.LOCKED,
      });
      expect(auditLogService.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: AuditAction.TENANT_LOCKED }),
      );
      expect(eventPublisher.publishTenantLocked).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: TEST_TENANT_ID,
          lockedBy: TEST_USER_ID,
        }),
      );
      expect(result.status).toBe(TenantStatus.LOCKED);
    });

    it('harus throw BadRequestException jika tenant sudah terkunci', async () => {
      repository.findById.mockResolvedValue(
        buildTenant({ status: TenantStatus.LOCKED }),
      );

      await expect(service.lock(TEST_TENANT_ID, TEST_USER_ID)).rejects.toThrow(
        BadRequestException,
      );
      expect(repository.update).not.toHaveBeenCalled();
    });

    it('harus throw NotFoundException jika tenant tidak ada', async () => {
      repository.findById.mockResolvedValue(null);

      await expect(
        service.lock('nonexistent-id', TEST_USER_ID),
      ).rejects.toThrow(NotFoundException);
    });
  });

  describe('unlock', () => {
    it('harus membuka kunci tenant, memanggil AuditLogService, dan mempublish SSE event', async () => {
      const tenant = buildTenant({ status: TenantStatus.LOCKED });
      const unlocked = buildTenant({ status: TenantStatus.ACTIVE });
      repository.findById.mockResolvedValue(tenant);
      repository.update.mockResolvedValue(unlocked);
      auditLogService.log.mockResolvedValue(undefined);

      const result = await service.unlock(TEST_TENANT_ID, TEST_USER_ID);

      expect(repository.update).toHaveBeenCalledWith(TEST_TENANT_ID, {
        status: TenantStatus.ACTIVE,
      });
      expect(auditLogService.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: AuditAction.TENANT_UNLOCKED }),
      );
      expect(eventPublisher.publishTenantUnlocked).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: TEST_TENANT_ID,
          unlockedBy: TEST_USER_ID,
        }),
      );
      expect(result.status).toBe(TenantStatus.ACTIVE);
    });

    it('harus throw BadRequestException jika tenant tidak sedang terkunci', async () => {
      repository.findById.mockResolvedValue(
        buildTenant({ status: TenantStatus.ACTIVE }),
      );

      await expect(
        service.unlock(TEST_TENANT_ID, TEST_USER_ID),
      ).rejects.toThrow(BadRequestException);
      expect(repository.update).not.toHaveBeenCalled();
    });
  });

  describe('remove', () => {
    it('harus softDelete tenant dan memanggil AuditLogService', async () => {
      repository.findById.mockResolvedValue(buildTenant());
      repository.softDelete.mockResolvedValue(undefined);
      auditLogService.log.mockResolvedValue(undefined);

      await service.remove(TEST_TENANT_ID, TEST_USER_ID);

      expect(repository.softDelete).toHaveBeenCalledWith(TEST_TENANT_ID);
      expect(auditLogService.log).toHaveBeenCalledWith(
        expect.objectContaining({ action: AuditAction.TENANT_DELETED }),
      );
    });

    it('harus throw NotFoundException dan tidak memanggil softDelete jika tenant tidak ada', async () => {
      repository.findById.mockResolvedValue(null);

      await expect(
        service.remove('nonexistent-id', TEST_USER_ID),
      ).rejects.toThrow(NotFoundException);
      expect(repository.softDelete).not.toHaveBeenCalled();
    });
  });

  describe('resendPosSetup', () => {
    const configured = () =>
      buildTenant({
        erpWebhookUrl: 'https://kopi.agilix.id/api/v1/webhooks/console',
        erpWebhookKey: 'pos-key',
      });
    const setupUrl =
      'https://kopi.agilix.id/auth/set-password?token=abc&x=1"<b>';

    it('harus meminta link baru ke POS, mengirim email ke owner, dan mencatat audit log', async () => {
      const tenant = configured();
      repository.findById.mockResolvedValue(tenant);
      webhookDispatcher.dispatchWithResult.mockResolvedValue({
        ok: true,
        statusCode: 200,
        data: {
          ownerSetupUrl: setupUrl,
          expiresAt: '2026-12-25T07:30:00.000Z',
        },
      });

      const result = await service.resendPosSetup(TEST_TENANT_ID, TEST_USER_ID);

      expect(result).toEqual({
        expiresAt: new Date('2026-12-25T07:30:00.000Z'),
      });
      expect(webhookDispatcher.dispatchWithResult).toHaveBeenCalledWith(
        { url: tenant.erpWebhookUrl, apiKey: 'pos-key' },
        'tenant.owner_setup.resend',
        { tenantId: tenant.id },
      );
      const [slug, vars] = emailTemplateRepository.render.mock.calls[0] as [
        string,
        Record<string, string>,
      ];
      expect(slug).toBe('pos-owner-setup');
      expect(vars.setupUrl).toBe(
        'https://kopi.agilix.id/auth/set-password?token=abc&amp;x=1&quot;&lt;b&gt;',
      );
      expect(vars.expiresAt).toBe('25 Desember 2026 pukul 14.30');
      expect(vars.ownerName).toBe(tenant.ownerName);
      expect(emailQueue.add).toHaveBeenCalledWith(
        expect.any(String),
        expect.objectContaining({ recipient: tenant.ownerEmail }),
        expect.objectContaining({ removeOnComplete: true, removeOnFail: true }),
      );
      expect(auditLogService.log).toHaveBeenCalledWith(
        expect.objectContaining({
          actorId: TEST_USER_ID,
          tenantId: tenant.id,
          action: AuditAction.TENANT_POS_SETUP_RESENT,
          targetType: 'Tenant',
          targetId: tenant.id,
        }),
      );
      // Link rahasia tidak boleh masuk audit log.
      expect(JSON.stringify(auditLogService.log.mock.calls)).not.toContain(
        'token=',
      );
    });

    it('harus throw NotFoundException jika tenant tidak ada', async () => {
      repository.findById.mockResolvedValue(null);

      await expect(
        service.resendPosSetup(TEST_TENANT_ID, TEST_USER_ID),
      ).rejects.toThrow(NotFoundException);
      expect(webhookDispatcher.dispatchWithResult).not.toHaveBeenCalled();
    });

    it('harus throw BadRequestException jika webhook tenant belum dikonfigurasi', async () => {
      repository.findById.mockResolvedValue(
        buildTenant({ erpWebhookUrl: null }),
      );

      await expect(
        service.resendPosSetup(TEST_TENANT_ID, TEST_USER_ID),
      ).rejects.toThrow(BadRequestException);
      expect(webhookDispatcher.dispatchWithResult).not.toHaveBeenCalled();
    });

    it('harus throw BadRequestException jika tenant terkunci', async () => {
      repository.findById.mockResolvedValue(
        buildTenant({
          status: TenantStatus.LOCKED,
          erpWebhookUrl: 'https://x',
          erpWebhookKey: 'k',
        }),
      );

      await expect(
        service.resendPosSetup(TEST_TENANT_ID, TEST_USER_ID),
      ).rejects.toThrow(BadRequestException);
      expect(webhookDispatcher.dispatchWithResult).not.toHaveBeenCalled();
    });

    it('harus throw BadRequestException jika owner sudah mengatur password Saji', async () => {
      repository.findById.mockResolvedValue(configured());
      webhookDispatcher.dispatchWithResult.mockResolvedValue({
        ok: false,
        reason: 'HTTP_ERROR',
        statusCode: 409,
        errorCode: 'OWNER_PASSWORD_ALREADY_SET',
      });

      await expect(
        service.resendPosSetup(TEST_TENANT_ID, TEST_USER_ID),
      ).rejects.toThrow(
        new BadRequestException('Owner sudah mengatur password Saji'),
      );
      expect(emailQueue.add).not.toHaveBeenCalled();
      expect(auditLogService.log).not.toHaveBeenCalled();
    });

    it.each([
      [{ ok: false, reason: 'NETWORK_ERROR' }],
      [{ ok: false, reason: 'HTTP_ERROR', statusCode: 500 }],
      [{ ok: false, reason: 'INVALID_RESPONSE', statusCode: 200 }],
      [{ ok: true, statusCode: 200, data: null }],
      [
        {
          ok: true,
          statusCode: 200,
          data: {
            ownerSetupUrl: 'javascript:alert(1)',
            expiresAt: '2026-12-25',
          },
        },
      ],
      [
        {
          ok: true,
          statusCode: 200,
          data: { ownerSetupUrl: 'https://x/y', expiresAt: 'bukan-tanggal' },
        },
      ],
    ])(
      'harus throw BadGatewayException jika POS gagal / respons tidak valid (%j)',
      async (dispatchResult) => {
        repository.findById.mockResolvedValue(configured());
        webhookDispatcher.dispatchWithResult.mockResolvedValue(dispatchResult);

        await expect(
          service.resendPosSetup(TEST_TENANT_ID, TEST_USER_ID),
        ).rejects.toThrow(BadGatewayException);
        expect(emailQueue.add).not.toHaveBeenCalled();
        expect(auditLogService.log).not.toHaveBeenCalled();
      },
    );

    it('harus throw InternalServerErrorException jika email gagal di-queue', async () => {
      repository.findById.mockResolvedValue(configured());
      webhookDispatcher.dispatchWithResult.mockResolvedValue({
        ok: true,
        statusCode: 200,
        data: {
          ownerSetupUrl: setupUrl,
          expiresAt: '2026-12-25T07:30:00.000Z',
        },
      });
      emailQueue.add.mockRejectedValueOnce(new Error('redis down'));

      await expect(
        service.resendPosSetup(TEST_TENANT_ID, TEST_USER_ID),
      ).rejects.toThrow(InternalServerErrorException);
      expect(auditLogService.log).not.toHaveBeenCalled();
    });
  });
});
