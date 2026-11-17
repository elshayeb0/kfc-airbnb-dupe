import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { sharedDefinitions } from './persistence/shared.schemas';
import { AccountAuditWriter } from './account-audit.writer';

@Module({ imports: [MongooseModule.forFeature(sharedDefinitions)], providers: [AccountAuditWriter], exports: [AccountAuditWriter] })
export class SharedModule {}
