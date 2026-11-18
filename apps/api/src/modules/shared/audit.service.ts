import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { TransactionScope, transactionSession } from '../../database/transaction';
import type { AuditEntry, AuditWriter } from './shared.contracts';

/** Stored shape of an audit record; never updated or deleted by any operation. */
interface AuditRecordRecord {
  _id: Types.ObjectId;
  actorId: Types.ObjectId;
  action: AuditEntry['action'];
  targetKind: AuditEntry['targetKind'];
  targetId: Types.ObjectId;
  occurredAt: Date;
  correlationId: string;
  context: { reason: string };
  createdAt: Date;
}

/** GEN-10/12: the only way other domains record administrative facts; Shared owns the collection and its validation. */
@Injectable()
export class AuditService implements AuditWriter {
  constructor(
    @InjectModel('AuditRecord') private readonly records: Model<AuditRecordRecord>,
    @InjectConnection() private readonly connection: Connection,
  ) {}

  /** Requires the caller's active transaction: if the audit cannot be written, the caller's change rolls back too. */
  async append(entry: AuditEntry, scope: TransactionScope): Promise<string> {
    const session = transactionSession(this.connection, scope);
    const created = await new this.records({
      actorId: new Types.ObjectId(entry.actorId), action: entry.action, targetKind: entry.targetKind, targetId: new Types.ObjectId(entry.targetId),
      occurredAt: entry.occurredAt, correlationId: entry.correlationId, context: { reason: entry.reason },
    }).save({ session });
    return created._id.toHexString();
  }
}
