import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import { Model, QueryFilter, Types } from 'mongoose';
import { AuditDto, AuditPageDto, AuditQueryDto } from './audit.dto';
import { AccountAuthorizationService } from '../accounts/account-authorization.module';

interface AuditRecord { _id: Types.ObjectId; actorId: Types.ObjectId; action: string; targetKind: string; targetId: Types.ObjectId; occurredAt: Date; correlationId: string; context: { reason: string } }
@Injectable()
export class AuditReader {
  constructor(@InjectModel('AuditRecord') private readonly records: Model<AuditRecord>, private readonly authorization: AccountAuthorizationService) {}
  /** GEN-07: recheck administrator authorization and return sanitized evidence. */
  async list(actorId: string, input: AuditQueryDto): Promise<AuditPageDto> {
    await this.authorization.requireAdministrator(actorId);
    const query: AuditQueryDto = plainToInstance(AuditQueryDto, input);
    if (validateSync(query, { whitelist: true, forbidNonWhitelisted: true }).length || (query.from !== undefined && query.to !== undefined && new Date(query.from) > new Date(query.to))) throw new BadRequestException('Invalid audit filters or date range');
    const filter: QueryFilter<AuditRecord> = {};
    if (query.actorId !== undefined) filter.actorId = new Types.ObjectId(query.actorId);
    if (query.action !== undefined) filter.action = query.action;
    if (query.targetKind !== undefined) filter.targetKind = query.targetKind;
    if (query.from !== undefined || query.to !== undefined) filter.occurredAt = { ...(query.from !== undefined ? { $gte: new Date(query.from) } : {}), ...(query.to !== undefined ? { $lte: new Date(query.to) } : {}) };
    const page: number = query.page ?? 1;
    const total: number = await this.records.countDocuments(filter).exec();
    const records: AuditRecord[] = page > Math.ceil(total / 10) ? [] : await this.records.find(filter).sort({ occurredAt: -1, _id: -1 }).skip((page - 1) * 10).limit(10).lean<AuditRecord[]>().exec();
    const items: AuditDto[] = records.map((record: AuditRecord): AuditDto => ({ id: record._id.toHexString(), actorId: record.actorId.toHexString(), action: record.action, targetKind: record.targetKind, targetId: record.targetId.toHexString(), reason: record.context.reason, occurredAt: record.occurredAt, correlationId: record.correlationId }));
    return { items, page, pageSize: 10, total };
  }
}
