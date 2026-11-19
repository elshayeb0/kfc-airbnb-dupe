
import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';

import { sharedDefinitions } from './persistence/shared.schemas';
import { AccountAuditWriter } from './account-audit.writer';
import { AuditReader } from './audit.reader';
import { AccountAuthorizationModule } from '../accounts/account-authorization.module';
import { NotificationService } from './notification.service';
import { NotificationController } from './notification.controller';
import { AuditService } from './audit.service';

@Module({
  imports: [
    AccountAuthorizationModule,
    MongooseModule.forFeature(sharedDefinitions),
  ],
  controllers: [NotificationController],
  providers: [
    AccountAuditWriter,
    AuditReader,
    NotificationService,
    AuditService,
  ],
  exports: [
    AccountAuditWriter,
    AuditReader,
    NotificationService,
    AuditService,
  ],
})
export class SharedModule {}
