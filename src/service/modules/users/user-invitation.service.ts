import { BadRequestException, Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectQueue } from '@nestjs/bullmq';
import { Queue } from 'bullmq';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes } from 'crypto';
import { User } from '../../../models/user.model';
import { UserInvitation } from '../../../models/user-invitation.model';
import { UserInvitationRepository } from '../../../repositories/modules/user-invitation.repository';
import { EmailTemplateRepository } from '../../../repositories/modules/email-template.repository';
import { AuditLogService } from '../audit-logs/audit-log.service';
import { AuditAction } from '../../../types/enums/audit-action.enum';
import {
  EMAIL_NOTIFICATION_JOB,
  EMAIL_NOTIFICATION_QUEUE,
  EmailNotificationJobPayload,
} from '../../../queues/jobs/email-notification.job';
import { escapeHtml, formatJakartaDateTime } from '../../../utils/email.util';

export const USER_INVITATION_TEMPLATE_SLUG = 'user-invitation';
export const INVALID_INVITATION_MESSAGE =
  'Invitation link is invalid or has expired';

const TOKEN_PATTERN = /^[a-f0-9]{64}$/i;

export interface InvitationInfo {
  fullName: string;
  email: string;
  expiresAt: Date;
}

export interface IssuedInvitation {
  expiresAt: Date;
}

export function hashInvitationToken(token: string): string {
  return createHash('sha256').update(token).digest('hex');
}

@Injectable()
export class UserInvitationService {
  private readonly logger = new Logger(UserInvitationService.name);

  constructor(
    private readonly invitationRepository: UserInvitationRepository,
    private readonly emailTemplateRepository: EmailTemplateRepository,
    private readonly configService: ConfigService,
    private readonly auditLogService: AuditLogService,
    @InjectQueue(EMAIL_NOTIFICATION_QUEUE)
    private readonly emailQueue: Queue,
  ) {}

  /**
   * Batalkan undangan lama yang belum dipakai, buat undangan baru,
   * lalu queue email berisi link set password.
   * Token plaintext hanya ada di link email — tidak disimpan & tidak di-log.
   */
  async issue(user: User): Promise<IssuedInvitation> {
    const token = randomBytes(32).toString('hex');
    const expiresHours =
      this.configService.get<number>('invitation.expiresHours') ?? 72;
    const expiresAt = new Date(Date.now() + expiresHours * 60 * 60 * 1000);

    await this.invitationRepository.invalidateUnusedByUserId(user.id);
    await this.invitationRepository.create({
      userId: user.id,
      tokenHash: hashInvitationToken(token),
      expiresAt,
    });

    await this.sendInvitationEmail(user, token, expiresAt);

    return { expiresAt };
  }

  async verify(token: string): Promise<InvitationInfo> {
    const invitation = await this.findUsableInvitation(token);
    return {
      fullName: invitation.user.fullName,
      email: invitation.user.email,
      expiresAt: invitation.expiresAt,
    };
  }

  async setPassword(
    token: string,
    password: string,
    ipAddress?: string,
    userAgent?: string,
  ): Promise<void> {
    const invitation = await this.findUsableInvitation(token);

    const saltRounds =
      this.configService.get<number>('bcrypt.saltRounds') ?? 12;
    const passwordHash = await bcrypt.hash(password, saltRounds);

    // Klaim undangan + set password dalam satu transaksi; gagal jika token
    // sudah dipakai request lain (race) atau kedaluwarsa di antara cek & klaim.
    const redeemed = await this.invitationRepository.redeem(
      invitation.id,
      invitation.userId,
      passwordHash,
    );
    if (!redeemed) {
      throw new BadRequestException(INVALID_INVITATION_MESSAGE);
    }

    await this.auditLogService.log({
      actorId: invitation.userId,
      action: AuditAction.USER_PASSWORD_SET,
      targetType: 'User',
      targetId: invitation.userId,
      ipAddress: ipAddress ?? null,
      userAgent: userAgent ?? null,
      metadata: { email: invitation.user.email, via: 'invitation' },
    });
  }

  private async findUsableInvitation(token: string): Promise<UserInvitation> {
    if (typeof token !== 'string' || !TOKEN_PATTERN.test(token)) {
      throw new BadRequestException(INVALID_INVITATION_MESSAGE);
    }

    const invitation = await this.invitationRepository.findByTokenHash(
      hashInvitationToken(token.toLowerCase()),
    );

    const user = invitation?.user;
    if (
      !invitation ||
      invitation.usedAt ||
      invitation.expiresAt.getTime() <= Date.now() ||
      !user ||
      user.deletedAt ||
      !user.isActive
    ) {
      throw new BadRequestException(INVALID_INVITATION_MESSAGE);
    }

    return invitation;
  }

  private buildSetupUrl(token: string): string {
    const baseUrl = (
      this.configService.get<string>('invitation.frontendUrl') ??
      'http://localhost:5173'
    ).replace(/\/+$/, '');
    return `${baseUrl}/set-password?token=${token}`;
  }

  private async sendInvitationEmail(
    user: User,
    token: string,
    expiresAt: Date,
  ): Promise<void> {
    const { subject, html } = await this.emailTemplateRepository.render(
      USER_INVITATION_TEMPLATE_SLUG,
      {
        fullName: escapeHtml(user.fullName),
        role: escapeHtml(user.role),
        setupUrl: escapeHtml(this.buildSetupUrl(token)),
        expiresAt: escapeHtml(formatJakartaDateTime(expiresAt)),
      },
    );

    // Tidak dicatat di tabel notifications: tidak ada tenant & konten email
    // memuat token rahasia yang tidak boleh terlihat admin lain.
    const payload: EmailNotificationJobPayload = {
      recipient: user.email,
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

    this.logger.log(`Invitation email queued for user ${user.id}`);
  }
}
