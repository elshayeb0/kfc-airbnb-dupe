import { Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import { AuditService } from './audit.service';
import { sharedDefinitions } from './persistence/shared.schemas';

/** GEN-10/12: AuditService is the only exported capability so far; other domains depend on the AuditWriter contract. */
@Module({ imports: [MongooseModule.forFeature(sharedDefinitions)], providers: [AuditService], exports: [AuditService] })
export class SharedModule {}
