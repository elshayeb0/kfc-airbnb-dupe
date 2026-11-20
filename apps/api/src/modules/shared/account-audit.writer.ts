import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { TransactionScope, transactionSession } from '../../database/transaction';
import { AccountAuditEntry, AuditEntry, AuditWriter, ModerationAuditEntry } from './shared.contracts';

interface AuditRecordFields {
  actorId: Types.ObjectId;
  targetId: Types.ObjectId;
  targetKind: 'User' | ModerationAuditEntry['targetKind'];
  action: AuditEntry['action'];
  occurredAt: Date;
  correlationId: string;
  context: { reason: string };
}

const moderationActions: readonly ModerationAuditEntry['action'][] = ['ContentHidden', 'ContentDeleted', 'ReportDismissed'];
const moderationTargets: readonly ModerationAuditEntry['targetKind'][] = ['Post', 'Comment', 'Report'];

function isModerationEntry(entry: AuditEntry): entry is ModerationAuditEntry {
  return 'targetKind' in entry;
}

function validCorrelation(correlationId: string): boolean {
  return correlationId.trim().length > 0 && correlationId.length <= 250;
}

/**
 * GEN-07/10: the single Shared audit writer behind the AuditWriter contract. Account entries keep their original
 * validation and stored shape; moderation entries record the administrator's reason. It only appends.
 */
@Injectable()
export class AccountAuditWriter implements AuditWriter {
  constructor(@InjectModel('AuditRecord') private readonly records: Model<AuditRecordFields>, @InjectConnection() private readonly connection: Connection) {}

  /** GEN-07/10: append one sanitized entry inside the caller's transaction; it rolls back with the audited change. */
  async append(entry: AuditEntry, scope: TransactionScope): Promise<void> {
    const fields: AuditRecordFields = isModerationEntry(entry) ? this.moderationFields(entry) : this.accountFields(entry);
    const record = new this.records({ ...fields, createdAt: entry.occurredAt });
    await record.validate();
    await this.records.collection.insertOne(record.toObject(), { session: transactionSession(this.connection, scope) });
  }

  /** GEN-07: account actions exactly as before; the reason is the action itself. */
  private accountFields(entry: AccountAuditEntry): AuditRecordFields {
    if (!Types.ObjectId.isValid(entry.actorId) || !Types.ObjectId.isValid(entry.targetId) || !['AccountCreated', 'TemporaryPasswordIssued'].includes(entry.action) || !Number.isFinite(entry.occurredAt.getTime()) || !validCorrelation(entry.correlationId)) throw new BadRequestException('Invalid account audit identity, action, timestamp, or correlation ID');
    return { actorId: new Types.ObjectId(entry.actorId), targetId: new Types.ObjectId(entry.targetId), targetKind: 'User', action: entry.action, occurredAt: entry.occurredAt, correlationId: entry.correlationId, context: { reason: entry.action } };
  }

  /** GEN-10: moderation actions on posts, comments and reports, with the administrator's trimmed reason. */
  private moderationFields(entry: ModerationAuditEntry): AuditRecordFields {
    const reason: string = entry.reason.trim();
    if (!Types.ObjectId.isValid(entry.actorId) || !Types.ObjectId.isValid(entry.targetId) || !moderationActions.includes(entry.action) || !moderationTargets.includes(entry.targetKind) || !Number.isFinite(entry.occurredAt.getTime()) || !validCorrelation(entry.correlationId) || reason.length === 0 || reason.length > 250) throw new BadRequestException('Invalid moderation audit identity, action, target, timestamp, correlation ID or reason');
    return { actorId: new Types.ObjectId(entry.actorId), targetId: new Types.ObjectId(entry.targetId), targetKind: entry.targetKind, action: entry.action, occurredAt: entry.occurredAt, correlationId: entry.correlationId, context: { reason } };
  }
}
