import { BadRequestException } from '@nestjs/common';
import { Connection, Model, Types } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import { RequiredNotification } from '../shared/shared.contracts';
import { SessionRecord } from './persistence/session.schema';
import { UserRecord } from './persistence/user.schema';

export interface ModeratorStatusAction {
  readonly actorId: string;
  readonly targetId: string;
  readonly confirmed: true;
  readonly reason: string;
  readonly correlationId: string;
}
export interface ModeratorStatusResult {
  readonly accountId: string;
  readonly status: 'Active' | 'Suspended';
  readonly revision: number;
}
interface ModeratorStatusAudit {
  readonly actorId: string;
  readonly targetId: string;
  readonly action: 'AccountSuspended' | 'AccountReactivated';
  readonly occurredAt: Date;
  readonly correlationId: string;
  readonly context: { readonly reason: string; readonly previousStatus: 'Active' | 'Suspended'; readonly nextStatus: 'Active' | 'Suspended'; readonly sourceRevision: number };
}
/** Required shared-domain writers must join the provided account transaction. */
interface ModeratorStatusEffects {
  appendAudit(entry: ModeratorStatusAudit, scope: TransactionScope): Promise<void>;
  appendNotification(entry: RequiredNotification, scope: TransactionScope): Promise<void>;
}
interface ModeratorLifecycleDependencies {
  readonly connection: Connection;
  readonly users: Model<UserRecord>;
  readonly sessions: Model<SessionRecord>;
  readonly effects: ModeratorStatusEffects;
}
type ModeratorStatus = 'Active' | 'Suspended';

function validateAction(input: ModeratorStatusAction): void {
  if (!Types.ObjectId.isValid(input.actorId) || !Types.ObjectId.isValid(input.targetId) || input.confirmed !== true || typeof input.reason !== 'string' || !input.reason.trim() || input.reason.trim().length > 250 || typeof input.correlationId !== 'string' || !input.correlationId.trim() || input.correlationId.length > 250) {
    throw new BadRequestException('Moderator status requires valid identities, confirmation, a reason up to 250 characters and a correlation ID');
  }
}

async function transitionModerator(dependencies: ModeratorLifecycleDependencies, input: ModeratorStatusAction, previousStatus: ModeratorStatus, nextStatus: ModeratorStatus, action: ModeratorStatusAudit['action']): Promise<ModeratorStatusResult> {
  validateAction(input);
  return runDatabaseTransaction(dependencies.connection, async (scope: TransactionScope): Promise<ModeratorStatusResult> => {
    const session = transactionSession(dependencies.connection, scope);
    const admin = await dependencies.users.updateOne({ _id: input.actorId, role: 'Administrator', status: 'Active', mustChangePassword: false }, { $inc: { revision: 1 } }, { session, timestamps: false }).exec();
    if (admin.matchedCount !== 1) throw new ApiException(403, 'ROLE_FORBIDDEN', 'Moderator status changes require an active administrator');
    const current = await dependencies.users.findOne({ _id: input.targetId, role: { $in: ['AirlineModerator', 'HotelModerator'] } }).session(session).lean<UserRecord>().exec();
    if (!current) throw new ApiException(404, 'ACCOUNT_NOT_FOUND', 'Moderator account not found');
    if (current.status === nextStatus) return { accountId: current._id.toHexString(), status: nextStatus, revision: current.revision };
    if (current.status !== previousStatus) throw new ApiException(409, 'STATE_CONFLICT', 'Moderator status cannot be changed from its current state');
    const now: Date = new Date();
    const updated = await dependencies.users.findOneAndUpdate({ _id: current._id, role: current.role, status: previousStatus, revision: current.revision }, { $set: { status: nextStatus, eligibilityChangedAt: now }, $inc: { revision: 1, eligibilityEpoch: 1 } }, { session, returnDocument: 'after', runValidators: true }).lean<UserRecord>().exec();
    if (!updated) throw new ApiException(409, 'STATE_CONFLICT', 'Moderator account changed during the status transition');
    if (nextStatus === 'Suspended') await dependencies.sessions.updateMany({ userId: current._id, revokedAt: null }, { $set: { revokedAt: now }, $inc: { revision: 1 } }, { session }).exec();
    const targetId: string = current._id.toHexString(); const reason: string = input.reason.trim();
    await dependencies.effects.appendAudit({ actorId: input.actorId, targetId, action, occurredAt: now, correlationId: input.correlationId, context: { reason, previousStatus, nextStatus, sourceRevision: updated.revision } }, scope);
    await dependencies.effects.appendNotification({ recipientId: targetId, sourceEventId: `account-status:${targetId}:${updated.revision}`, subjectKind: 'User', subjectId: targetId, message: { kind: 'AccountStatusChange', status: nextStatus, reason } }, scope);
    return { accountId: targetId, status: nextStatus, revision: updated.revision };
  });
}

/** ACC-15: suspend a moderator without changing the assigned provider. */
export function suspendModerator(dependencies: ModeratorLifecycleDependencies, input: ModeratorStatusAction): Promise<ModeratorStatusResult> {
  return transitionModerator(dependencies, input, 'Active', 'Suspended', 'AccountSuspended');
}
/** ACC-15: reactivate a suspended moderator without reviving revoked sessions. */
export function reactivateModerator(dependencies: ModeratorLifecycleDependencies, input: ModeratorStatusAction): Promise<ModeratorStatusResult> {
  return transitionModerator(dependencies, input, 'Suspended', 'Active', 'AccountReactivated');
}
