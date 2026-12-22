import {
  BadGatewayException,
  BadRequestException,
  Injectable,
  InternalServerErrorException,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import { Tenant } from '../../../models/tenant.model';
import { TenantRepository } from '../../../repositories/modules/tenant.repository';
import { PaginatedResult } from '../../../types/response.types';
import { CreateTenantDto } from '../../../dto/tenant/create-tenant.dto';
import { UpdateTenantDto } from '../../../dto/tenant/update-tenant.dto';
import { ListTenantsQueryDto } from '../../../dto/tenant/list-tenants-query.dto';
import { AuditLogService } from '../audit-logs/audit-log.service';
import { EventPublisherService } from '../../../events/event-publisher.service';
import { NotificationService } from '../notifications/notification.service';
import { EmailTemplateRepository } from '../../../repositories/modules/email-template.repository';
import { AuditAction } from '../../../types/enums/audit-action.enum';
import { TenantStatus } from '../../../types/enums/tenant-status.enum';
import { NotificationStatus } from '../../../types/enums/notification-status.enum';
import { NotificationType } from '../../../types/enums/notification-type.enum';
import {
  EMAIL_NOTIFICATION_QUEUE,
  EMAIL_NOTIFICATION_JOB,
  EmailNotificationJobPayload,
} from '../../../queues/jobs/email-notification.job';
import {
  WebhookDispatchResult,
  WebhookDispatcherService,
} from '../webhook-dispatcher.service';
import { escapeHtml, formatJakartaDateTime } from '../../../utils/email.util';

interface PosOwnerSetup {
  url: string;
  expiresAt?: Date;
}

export const POS_OWNER_SETUP_TEMPLATE_SLUG = 'pos-owner-setup';
export const POS_OWNER_PASSWORD_ALREADY_SET_MESSAGE =
  'Owner sudah mengatur password Saji';

export interface ResentPosSetup {
  expiresAt: Date;
}

@Injectable()
export class TenantService {
  private readonly logger = new Logger(TenantService.name);

  constructor(
    private readonly tenantRepository: TenantRepository,
    private readonly auditLogService: AuditLogService,
    private readonly eventPublisher: EventPublisherService,
    private readonly notificationService: NotificationService,
    private readonly emailTemplateRepository: EmailTemplateRepository,
    private readonly webhookDispatcher: WebhookDispatcherService,
    @InjectQueue(EMAIL_NOTIFICATION_QUEUE)
    private readonly emailQueue: Queue,
  ) {}

  async findAll(query: ListTenantsQueryDto): Promise<PaginatedResult<Tenant>> {
    return this.tenantRepository.findAll({
      page: query.page ?? 1,
      limit: query.limit ?? 10,
      search: query.search,
      status: query.status,
      planType: query.planType,
    });
  }

  async findById(id: string): Promise<Tenant> {
    const tenant = await this.tenantRepository.findById(id);
    if (!tenant) {
      throw new NotFoundException(`Tenant with id "${id}" not found`);
    }
    return tenant;
  }

  async create(dto: CreateTenantDto, actorId: string): Promise<Tenant> {
    const expiryDate = new Date(dto.expiryDate);
    if (expiryDate <= new Date()) {
      throw new BadRequestException('expiryDate must be a future date');
    }

    const tenant = await this.tenantRepository.create({
      businessName: dto.businessName,
      ownerName: dto.ownerName,
      ownerEmail: dto.ownerEmail,
      ownerPhone: dto.ownerPhone ?? null,
      planType: dto.planType,
      outletCount: dto.outletCount,
      status: TenantStatus.ACTIVE,
      expiryDate,
      notes: dto.notes ?? null,
      erpWebhookUrl: dto.erpWebhookUrl ?? null,
      erpWebhookKey: dto.erpWebhookKey ?? null,
      createdBy: actorId,
    });

    await this.auditLogService.log({
      actorId,
      tenantId: tenant.id,
      action: AuditAction.TENANT_CREATED,
      targetType: 'Tenant',
      targetId: tenant.id,
      metadata: {
        businessName: tenant.businessName,
        planType: tenant.planType,
      },
    });

    this.eventPublisher.publishTenantCreated({
      tenantId: tenant.id,
      businessName: tenant.businessName,
      status: tenant.status,
    });

    // Ditunggu (bukan fire-and-forget) karena POS mengembalikan link setup
    // password owner yang perlu disertakan di email selamat datang.
    // dispatchAndRead tidak pernah throw — kegagalan menghasilkan null.
    const webhookResponse = await this.webhookDispatcher.dispatchAndRead(
      { url: tenant.erpWebhookUrl ?? '', apiKey: tenant.erpWebhookKey ?? '' },
      'tenant.created',
      {
        tenantId: tenant.id,
        businessName: tenant.businessName,
        ownerName: tenant.ownerName,
        ownerEmail: tenant.ownerEmail,
        ownerPhone: tenant.ownerPhone,
        planType: tenant.planType,
        outletCount: tenant.outletCount,
        expiryDate: tenant.expiryDate,
      },
    );

    await this.sendWelcomeEmail(
      tenant,
      this.extractPosOwnerSetup(webhookResponse),
    );

    return tenant;
  }

  /**
   * Kirim ulang link setup password owner Saji: minta POS menerbitkan link
   * baru (link lama dibatalkan oleh POS) lalu email link tersebut ke owner.
   */
  async resendPosSetup(id: string, actorId: string): Promise<ResentPosSetup> {
    const tenant = await this.findById(id);

    if (tenant.status === TenantStatus.LOCKED) {
      throw new BadRequestException(
        'Tenant sedang terkunci. Buka kunci tenant terlebih dahulu.',
      );
    }
    if (!tenant.erpWebhookUrl || !tenant.erpWebhookKey) {
      throw new BadRequestException(
        'Tenant belum memiliki konfigurasi webhook Saji (URL / API key)',
      );
    }

    const result = await this.webhookDispatcher.dispatchWithResult(
      { url: tenant.erpWebhookUrl, apiKey: tenant.erpWebhookKey },
      'tenant.owner_setup.resend',
      { tenantId: tenant.id },
    );
    if (!result.ok) {
      this.throwPosSetupError(tenant.id, result);
    }

    const setup = this.extractPosOwnerSetup(result.data);
    if (!setup?.expiresAt) {
      this.logger.warn(
        `POS returned no valid owner setup link for tenant ${tenant.id}`,
      );
      throw new BadGatewayException(
        'Respons Saji tidak valid: link setup tidak diterima',
      );
    }
    const expiresAt = setup.expiresAt;

    try {
      await this.sendPosOwnerSetupEmail(tenant, setup.url, expiresAt);
    } catch (error) {
      const reason = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `Failed to queue POS owner setup email for tenant ${tenant.id}: ${reason}`,
      );
      throw new InternalServerErrorException(
        'Link setup Saji sudah dibuat ulang, tetapi email gagal dikirim. Silakan coba lagi.',
      );
    }

    await this.auditLogService.log({
      actorId,
      tenantId: tenant.id,
      action: AuditAction.TENANT_POS_SETUP_RESENT,
      targetType: 'Tenant',
      targetId: tenant.id,
      metadata: {
        ownerEmail: tenant.ownerEmail,
        expiresAt: expiresAt.toISOString(),
      },
    });

    return { expiresAt };
  }

  private throwPosSetupError(
    tenantId: string,
    result: Extract<WebhookDispatchResult, { ok: false }>,
  ): never {
    if (result.reason === 'HTTP_ERROR') {
      switch (result.errorCode) {
        case 'OWNER_PASSWORD_ALREADY_SET':
          throw new BadRequestException(POS_OWNER_PASSWORD_ALREADY_SET_MESSAGE);
        case 'OWNER_NOT_FOUND':
          throw new BadRequestException('Akun owner tidak ditemukan di Saji');
        case 'TENANT_NOT_FOUND':
          throw new BadRequestException('Tenant belum terdaftar di Saji');
        case 'UNSUPPORTED_EVENT':
          throw new BadGatewayException(
            'Versi Saji tenant ini belum mendukung kirim ulang link setup',
          );
        case 'INVALID_API_KEY':
          throw new BadGatewayException(
            'API key webhook Saji tenant ini ditolak',
          );
      }
    }
    this.logger.warn(
      `Resend POS setup for tenant ${tenantId} failed: ${result.reason}${
        result.statusCode ? ` (HTTP ${result.statusCode})` : ''
      }`,
    );
    throw new BadGatewayException(
      'Gagal menghubungi Saji. Silakan coba lagi nanti.',
    );
  }

  private async sendPosOwnerSetupEmail(
    tenant: Tenant,
    setupUrl: string,
    expiresAt: Date,
  ): Promise<void> {
    const { subject, html } = await this.emailTemplateRepository.render(
      POS_OWNER_SETUP_TEMPLATE_SLUG,
      {
        ownerName: escapeHtml(tenant.ownerName),
        businessName: escapeHtml(tenant.businessName),
        setupUrl: escapeHtml(setupUrl),
        expiresAt: escapeHtml(formatJakartaDateTime(expiresAt)),
      },
    );

    // Tidak dicatat di tabel notifications: konten email memuat token
    // rahasia yang tidak boleh terlihat admin lain (sama seperti undangan user).
    const payload: EmailNotificationJobPayload = {
      tenantId: tenant.id,
      recipient: tenant.ownerEmail,
      subject,
      content: html,
    };

    await this.emailQueue.add(EMAIL_NOTIFICATION_JOB, payload, {
      attempts: 3,
      backoff: { type: 'exponential', delay: 5000 },
      // Jangan simpan job (berisi token) di Redis setelah selesai/gagal.
      removeOnComplete: true,
      removeOnFail: true,
    });

    this.logger.log(`POS owner setup email queued for tenant ${tenant.id}`);
  }

  /**
   * Ambil link setup password owner dari respons webhook POS `tenant.created`.
   * URL hanya diterima jika http(s); expiresAt hanya jika tanggal valid.
   */
  private extractPosOwnerSetup(
    response: Record<string, unknown> | null,
  ): PosOwnerSetup | undefined {
    if (!response) return undefined;

    const rawUrl = response.ownerSetupUrl;
    if (typeof rawUrl !== 'string' || !/^https?:\/\//i.test(rawUrl.trim())) {
      return undefined;
    }

    let expiresAt: Date | undefined;
    const rawExpiresAt = response.expiresAt;
    if (typeof rawExpiresAt === 'string' || typeof rawExpiresAt === 'number') {
      const parsed = new Date(rawExpiresAt);
      if (!Number.isNaN(parsed.getTime())) expiresAt = parsed;
    }

    return { url: rawUrl.trim(), expiresAt };
  }

  private buildPosSetupSection(setup?: PosOwnerSetup): string {
    if (!setup) return '';

    const safeUrl = escapeHtml(setup.url);
    const expiryText = setup.expiresAt
      ? ` Link ini berlaku sampai <strong>${escapeHtml(
          formatJakartaDateTime(setup.expiresAt),
        )} WIB</strong>.`
      : '';

    return `<h2>Akses Aplikasi Kasir (Saji)</h2>
          <p>Sebelum mulai menggunakan aplikasi kasir <strong>Saji</strong>, silakan atur password akun pemilik Anda terlebih dahulu melalui tombol di bawah ini.${expiryText}</p>
          <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin:24px 0;">
            <tr><td align="center">
              <table role="presentation" cellpadding="0" cellspacing="0" border="0">
                <tr><td align="center" bgcolor="#1A3A5C" style="border-radius:6px;background-color:#1A3A5C;">
                  <a href="${safeUrl}" target="_blank" rel="noopener" style="display:inline-block;padding:12px 28px;font-family:'Nunito Sans',Helvetica,Arial,sans-serif;font-size:15px;font-weight:bold;color:#FFFFFF;text-decoration:none;border-radius:6px;border:1px solid #1A3A5C;">Atur Password Saji</a>
                </td></tr>
              </table>
            </td></tr>
          </table>
          <p style="font-size:12px;color:#A8AAAF;">Jika tombol di atas tidak berfungsi, salin dan buka link berikut di browser Anda:<br /><a href="${safeUrl}" target="_blank" rel="noopener" style="color:#1A3A5C;word-break:break-all;">${safeUrl}</a></p>
          <hr class="divider" />
          `;
  }

  private async sendWelcomeEmail(
    tenant: Tenant,
    setup?: PosOwnerSetup,
  ): Promise<void> {
    try {
      const posSetupSection = this.buildPosSetupSection(setup);
      if (!posSetupSection) {
        this.logger.warn(
          `Welcome email for tenant ${tenant.id} sent without POS setup link`,
        );
      }

      const expiryDate = new Date(tenant.expiryDate).toLocaleDateString(
        'id-ID',
        { day: 'numeric', month: 'long', year: 'numeric' },
      );

      const { subject, html } = await this.emailTemplateRepository.render(
        'welcome',
        {
          ownerName: tenant.ownerName,
          businessName: tenant.businessName,
          planType: tenant.planType,
          outletCount: String(tenant.outletCount),
          expiryDate,
          posSetupSection,
        },
      );

      const notification = await this.notificationService.create({
        tenantId: tenant.id,
        type: NotificationType.WELCOME_EMAIL,
        recipient: tenant.ownerEmail,
        subject,
        content: html,
        status: NotificationStatus.PENDING,
      });

      const payload: EmailNotificationJobPayload = {
        notificationId: notification.id,
        tenantId: tenant.id,
        recipient: tenant.ownerEmail,
        subject,
        content: html,
      };

      await this.emailQueue.add(EMAIL_NOTIFICATION_JOB, payload, {
        attempts: 3,
        backoff: { type: 'exponential', delay: 5000 },
      });

      this.logger.log(
        `Welcome email queued for tenant ${tenant.id} → ${tenant.ownerEmail}`,
      );
    } catch (error) {
      // Jangan gagalkan proses create tenant hanya karena email gagal di-queue.
      // Error di-log untuk observability.
      const reason = error instanceof Error ? error.message : 'Unknown error';
      this.logger.error(
        `Failed to queue welcome email for tenant ${tenant.id}: ${reason}`,
      );
    }
  }

  async update(
    id: string,
    dto: UpdateTenantDto,
    actorId: string,
  ): Promise<Tenant> {
    await this.findById(id);

    const updateData: Partial<Tenant> = {};
    if (dto.businessName !== undefined)
      updateData.businessName = dto.businessName;
    if (dto.ownerName !== undefined) updateData.ownerName = dto.ownerName;
    if (dto.ownerEmail !== undefined) updateData.ownerEmail = dto.ownerEmail;
    if (dto.ownerPhone !== undefined) updateData.ownerPhone = dto.ownerPhone;
    if (dto.planType !== undefined) updateData.planType = dto.planType;
    if (dto.outletCount !== undefined) updateData.outletCount = dto.outletCount;
    if (dto.notes !== undefined) updateData.notes = dto.notes;
    if (dto.expiryDate !== undefined)
      updateData.expiryDate = new Date(dto.expiryDate);
    if (dto.erpWebhookUrl !== undefined)
      updateData.erpWebhookUrl = dto.erpWebhookUrl;
    if (dto.erpWebhookKey !== undefined)
      updateData.erpWebhookKey = dto.erpWebhookKey;

    const updated = await this.tenantRepository.update(id, updateData);

    await this.auditLogService.log({
      actorId,
      tenantId: id,
      action: AuditAction.TENANT_UPDATED,
      targetType: 'Tenant',
      targetId: id,
      metadata: { ...dto },
    });

    this.eventPublisher.publishTenantUpdated({
      tenantId: id,
      businessName: updated.businessName,
    });

    void this.webhookDispatcher.dispatch(
      { url: updated.erpWebhookUrl ?? '', apiKey: updated.erpWebhookKey ?? '' },
      'tenant.updated',
      {
        tenantId: id,
        businessName: updated.businessName,
        ownerName: updated.ownerName,
        ownerEmail: updated.ownerEmail,
        ownerPhone: updated.ownerPhone,
        planType: updated.planType,
        outletCount: updated.outletCount,
        expiryDate: updated.expiryDate,
      },
    );

    return updated;
  }

  async lock(id: string, actorId: string): Promise<Tenant> {
    const tenant = await this.findById(id);

    if (tenant.status === TenantStatus.LOCKED) {
      throw new BadRequestException('Tenant is already locked');
    }

    const updated = await this.tenantRepository.update(id, {
      status: TenantStatus.LOCKED,
    });

    await this.auditLogService.log({
      actorId,
      tenantId: id,
      action: AuditAction.TENANT_LOCKED,
      targetType: 'Tenant',
      targetId: id,
    });

    this.eventPublisher.publishTenantLocked({
      tenantId: id,
      businessName: tenant.businessName,
      status: TenantStatus.LOCKED,
      lockedBy: actorId,
    });

    void this.webhookDispatcher.dispatch(
      { url: tenant.erpWebhookUrl ?? '', apiKey: tenant.erpWebhookKey ?? '' },
      'tenant.locked',
      {
        tenantId: id,
        status: TenantStatus.LOCKED,
        lockedBy: actorId,
      },
    );

    return updated;
  }

  async unlock(id: string, actorId: string): Promise<Tenant> {
    const tenant = await this.findById(id);

    if (tenant.status !== TenantStatus.LOCKED) {
      throw new BadRequestException('Tenant is not locked');
    }

    const updated = await this.tenantRepository.update(id, {
      status: TenantStatus.ACTIVE,
    });

    await this.auditLogService.log({
      actorId,
      tenantId: id,
      action: AuditAction.TENANT_UNLOCKED,
      targetType: 'Tenant',
      targetId: id,
    });

    this.eventPublisher.publishTenantUnlocked({
      tenantId: id,
      businessName: tenant.businessName,
      status: TenantStatus.ACTIVE,
      unlockedBy: actorId,
    });

    void this.webhookDispatcher.dispatch(
      { url: tenant.erpWebhookUrl ?? '', apiKey: tenant.erpWebhookKey ?? '' },
      'tenant.unlocked',
      {
        tenantId: id,
        status: TenantStatus.ACTIVE,
        unlockedBy: actorId,
      },
    );

    return updated;
  }

  async remove(id: string, actorId: string): Promise<void> {
    const tenant = await this.findById(id);
    await this.tenantRepository.softDelete(id);

    await this.auditLogService.log({
      actorId,
      tenantId: id,
      action: AuditAction.TENANT_DELETED,
      targetType: 'Tenant',
      targetId: id,
    });

    void this.webhookDispatcher.dispatch(
      { url: tenant.erpWebhookUrl ?? '', apiKey: tenant.erpWebhookKey ?? '' },
      'tenant.deleted',
      {
        tenantId: id,
        deletedBy: actorId,
      },
    );
  }
}
