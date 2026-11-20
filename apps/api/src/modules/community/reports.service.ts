import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import type { Actor } from '../accounts/actor';
import type { ModerationTarget } from '../shared/moderation-target';
import { ModerationTargets } from './moderation-targets';
import { assertRegisteredUser, isDuplicateKey, normalizeIdempotencyKey, throwIfProblems } from './community-checks';
import type { CommentRecord, ReportCreationRecordRecord, ReportRecord } from './persistence/post.records';
import { PostAccess } from './post-access';
import { creationRecordExpiry } from './post-creation-rules';
import { MAX_REPORT_REASON_LENGTH, normalizeRequiredText, type FieldProblem, type NormalizedText } from './post-rules';
import type { ReportInputDto } from './report.dto';
import {
  decideReportCreation, reportCreationFingerprint, reportTargetKinds,
  type ReportCreationDecision, type ReportCreationInput, type ReportTargetKind,
} from './report-creation-rules';

/** GEN-09: the contract's Report; the resolving administrator is internal moderation evidence and is not returned. */
export interface ReportView {
  readonly id: string;
  readonly reporterId: string;
  readonly targetKind: ReportTargetKind;
  readonly targetId: string;
  readonly reason: string;
  readonly status: 'Open' | 'Resolved';
  readonly resolution: 'Dismissed' | 'Hidden' | 'Deleted' | null;
  readonly createdAt: string;
  readonly resolvedAt: string | null;
}

/** GEN-09/10: the contract Report; shared by reporting and moderation. */
export function toReportView(record: ReportRecord): ReportView {
  return {
    id: record._id.toHexString(), reporterId: record.reporterId.toHexString(), targetKind: record.targetKind,
    targetId: record.targetId.toHexString(), reason: record.reason, status: record.status, resolution: record.resolution,
    createdAt: record.createdAt.toISOString(), resolvedAt: record.resolvedAt === null ? null : record.resolvedAt.toISOString(),
  };
}

/** GEN-09: every caller gets the same field errors, not only HTTP. */
function normalizeReportInput(input: ReportInputDto): ReportCreationInput {
  const problems: FieldProblem[] = [];
  if (!(reportTargetKinds as readonly string[]).includes(input.targetKind)) {
    problems.push({ field: 'targetKind', code: 'enum', message: `targetKind must be one of ${reportTargetKinds.join(', ')}` });
  }
  if (!Types.ObjectId.isValid(input.targetId)) problems.push({ field: 'targetId', code: 'format', message: 'targetId must be an application ID' });
  const reason: NormalizedText = normalizeRequiredText('reason', input.reason);
  if (reason.problem !== null) problems.push(reason.problem);
  if (reason.value.length > MAX_REPORT_REASON_LENGTH) {
    problems.push({ field: 'reason', code: 'maxLength', message: `reason must be at most ${MAX_REPORT_REASON_LENGTH} characters` });
  }
  throwIfProblems(problems);
  return { targetKind: input.targetKind, targetId: new Types.ObjectId(input.targetId).toHexString(), reason: reason.value };
}

@Injectable()
export class ReportsService {
  constructor(
    @InjectModel('Report') private readonly reports: Model<ReportRecord>,
    @InjectModel('ReportCreationRecord') private readonly creationRecords: Model<ReportCreationRecordRecord>,
    @InjectModel('Comment') private readonly comments: Model<CommentRecord>,
    @InjectConnection() private readonly connection: Connection,
    private readonly postAccess: PostAccess,
    private readonly targets: ModerationTargets,
  ) {}

  /**
   * GEN-09: report content the reporter can currently see, at most once per reporter and item.
   * The same Idempotency-Key and input return the same report; changed input, or the same item under a new key, is 409.
   */
  async create(actor: Actor, idempotencyKey: string, input: ReportInputDto): Promise<ReportView> {
    assertRegisteredUser(actor);
    const key: string = normalizeIdempotencyKey(idempotencyKey);
    const normalized: ReportCreationInput = normalizeReportInput(input);
    const external: ModerationTarget | null = this.targets.externalTarget(normalized.targetKind);
    if (external === null) await this.requireVisibleTarget(actor, normalized.targetKind, new Types.ObjectId(normalized.targetId));
    let reportId: Types.ObjectId;
    try {
      reportId = await this.createOnce(actor, key, normalized, external);
    } catch (error: unknown) {
      if (!isDuplicateKey(error)) throw error;
      // A concurrent request won a unique index; rerunning decides between the same report and "already reported".
      reportId = await this.createOnce(actor, key, normalized, external);
    }
    const record: ReportRecord | null = await this.reports.findById(reportId).lean<ReportRecord>().exec();
    if (record === null) throw new ApiException(410, 'GONE', 'The report created with this Idempotency-Key no longer exists');
    return toReportView(record);
  }

  /** GEN-09: a missing item and one the reporter may not see are the same 404; a comment's post is never disclosed. */
  private async requireVisibleTarget(actor: Actor, targetKind: ReportTargetKind, targetId: Types.ObjectId): Promise<void> {
    if (targetKind === 'Post') {
      await this.postAccess.requireReadablePost(targetId, actor);
      return;
    }
    const comment: CommentRecord | null = await this.comments.findOne({ _id: targetId, moderationState: 'Visible' }).lean<CommentRecord>().exec();
    if (comment === null) throw new ApiException(404, 'NOT_FOUND', 'Comment not found');
    try {
      await this.postAccess.requireReadablePost(comment.postId, actor);
    } catch (error: unknown) {
      if (error instanceof ApiException && error.getStatus() === 404) throw new ApiException(404, 'NOT_FOUND', 'Comment not found');
      throw error;
    }
  }

  private createOnce(actor: Actor, key: string, input: ReportCreationInput, external: ModerationTarget | null): Promise<Types.ObjectId> {
    const reporterId: Types.ObjectId = new Types.ObjectId(actor.id);
    const targetId: Types.ObjectId = new Types.ObjectId(input.targetId);
    const fingerprint: string = reportCreationFingerprint(input);
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<Types.ObjectId> => {
      const session = transactionSession(this.connection, scope);
      if (external !== null) await external.requireReportable(actor, input.targetId, scope);
      const now: Date = new Date();
      const record: ReportCreationRecordRecord | null = await this.creationRecords.findOne({ reporterId, idempotencyKey: key }).session(session).lean<ReportCreationRecordRecord>().exec();
      const exists: boolean = record === null ? false : (await this.reports.exists({ _id: record.reportId, reporterId }).session(session).exec()) !== null;
      const decision: ReportCreationDecision = decideReportCreation(
        record === null ? null : { fingerprint: record.fingerprint, expiresAt: record.expiresAt, reportId: record.reportId.toHexString() },
        fingerprint, exists, now,
      );
      if (decision.kind === 'Conflict') throw new ApiException(409, 'STATE_CONFLICT', 'This Idempotency-Key was already used with a different report');
      if (decision.kind === 'Gone') throw new ApiException(410, 'GONE', 'The report created with this Idempotency-Key no longer exists');
      if (decision.kind === 'ReturnExisting') return new Types.ObjectId(decision.reportId);
      if ((await this.reports.exists({ reporterId, targetKind: input.targetKind, targetId }).session(session).exec()) !== null) {
        throw new ApiException(409, 'STATE_CONFLICT', 'You have already reported this item');
      }
      // 'Create': a record that is still stored here has expired, so it is replaced.
      if (record !== null) await this.creationRecords.deleteOne({ _id: record._id }).session(session).exec();
      const created = await new this.reports({
        reporterId, targetKind: input.targetKind, targetId, reason: input.reason, status: 'Open', resolution: null, resolvedBy: null, resolvedAt: null,
      }).save({ session });
      await new this.creationRecords({ reporterId, idempotencyKey: key, fingerprint, reportId: created._id, expiresAt: creationRecordExpiry(now) }).save({ session });
      return created._id;
    });
  }
}
