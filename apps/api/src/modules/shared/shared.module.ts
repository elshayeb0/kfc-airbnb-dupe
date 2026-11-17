import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { sharedDefinitions } from './persistence/shared.schemas';
import { AccountAuditWriter } from './account-audit.writer';
import { AuditReader } from './audit.reader';
import { AccountAuthorizationModule } from '../accounts/account-authorization.module';

@Module({ imports: [AccountAuthorizationModule, MongooseModule.forFeature(sharedDefinitions)], providers: [AccountAuditWriter, AuditReader], exports: [AccountAuditWriter, AuditReader] })
export class SharedModule {}
