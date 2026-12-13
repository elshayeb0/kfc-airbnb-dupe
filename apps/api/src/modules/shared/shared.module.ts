import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { sharedDefinitions } from './persistence/shared.schemas';
import { AccountAuditWriter } from './account-audit.writer';
import { AuditReader } from './audit.reader';
import { AccountAuthorizationModule } from '../accounts/account-authorization.module';
import { NotificationService } from './notification.service';
import { MediaAttachmentReader } from './media-attachment.reader';
import { ActivityImageCloner } from './activity-image-cloner';
import { AuditService } from './audit.service';
import { EmailOutboxWriter } from './email-outbox.writer';

/**
 * GEN-01/07: transaction-scoped notification and audit writers plus the audit reader. No controllers here:
 * AccountsModule imports this module, so routes that need the Accounts guards are composed in NotificationModule
 * and MediaModule instead, which keeps Shared and Accounts free of a module cycle.
 */
@Module({
  imports: [AccountAuthorizationModule, MongooseModule.forFeature(sharedDefinitions)],
  providers: [AccountAuditWriter, AuditReader, NotificationService, AuditService, MediaAttachmentReader, ActivityImageCloner, EmailOutboxWriter],
  exports: [AccountAuditWriter, AuditReader, NotificationService, AuditService, MediaAttachmentReader, ActivityImageCloner, EmailOutboxWriter],
})
export class SharedModule {}
