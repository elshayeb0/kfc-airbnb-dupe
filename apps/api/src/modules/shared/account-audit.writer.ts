import { BadRequestException, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { TransactionScope, transactionSession } from '../../database/transaction';
import { AccountAuditEntry, AccountAuditOperations } from './shared.contracts';

interface AccountAuditRecord {
  actorId: Types.ObjectId;
  targetId: Types.ObjectId;
  targetKind: 'User';
  action: AccountAuditEntry['action'];
  occurredAt: Date;
  correlationId: string;
  context: { reason: string };
}

@Injectable()
export class AccountAuditWriter implements AccountAuditOperations {
  constructor(@InjectModel('AuditRecord') private readonly records: Model<AccountAuditRecord>, @InjectConnection() private readonly connection: Connection) {}

  /** GEN-07: append only safe account action metadata; rollback with the source mutation. */
  async append(entry: AccountAuditEntry, scope: TransactionScope): Promise<void> {
    if (!Types.ObjectId.isValid(entry.actorId) || !Types.ObjectId.isValid(entry.targetId) || !['AccountCreated', 'TemporaryPasswordIssued'].includes(entry.action) || !Number.isFinite(entry.occurredAt.getTime()) || !entry.correlationId.trim() || entry.correlationId.length > 250) throw new BadRequestException('Invalid account audit identity, action, timestamp, or correlation ID');
    const record = new this.records({ actorId: new Types.ObjectId(entry.actorId), targetId: new Types.ObjectId(entry.targetId), targetKind: 'User', action: entry.action, occurredAt: entry.occurredAt, correlationId: entry.correlationId, context: { reason: entry.action }, createdAt: entry.occurredAt });
    await record.validate();
    await this.records.collection.insertOne(record.toObject(), { session: transactionSession(this.connection, scope) });
  }
}
