import { Module } from '@nestjs/common';
import { TypeOrmModule } from '@nestjs/typeorm';
import { BullModule } from '@nestjs/bullmq';
import { User } from '../../models/user.model';
import { UserInvitation } from '../../models/user-invitation.model';
import { EmailTemplate } from '../../models/email-template.model';
import { UserRepository } from '../../repositories/modules/user.repository';
import { UserInvitationRepository } from '../../repositories/modules/user-invitation.repository';
import { EmailTemplateRepository } from '../../repositories/modules/email-template.repository';
import { UserService } from '../../service/modules/users/user.service';
import { UserInvitationService } from '../../service/modules/users/user-invitation.service';
import { UserController } from '../../controllers/modules/users/user.controller';
import { AuditLogModule } from './audit-log.module';
import { EMAIL_NOTIFICATION_QUEUE } from '../../queues/jobs/email-notification.job';

@Module({
  imports: [
    TypeOrmModule.forFeature([User, UserInvitation, EmailTemplate]),
    BullModule.registerQueue({ name: EMAIL_NOTIFICATION_QUEUE }),
    AuditLogModule,
  ],
  controllers: [UserController],
  providers: [
    UserRepository,
    UserInvitationRepository,
    EmailTemplateRepository,
    UserService,
    UserInvitationService,
  ],
  exports: [UserRepository, UserService, UserInvitationService],
})
export class UserModule {}
