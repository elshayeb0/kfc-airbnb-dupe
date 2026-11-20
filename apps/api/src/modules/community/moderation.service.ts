import { Inject, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import type { Actor } from '../accounts/actor';
import { AccountsService } from '../accounts/accounts.service';
import type { AccountReadOperations, PublicAuthorSummary } from '../accounts/contracts';
import { AuditService } from '../shared/audit.service';
import { MediaAttachmentReader } from '../shared/media-attachment.reader';
import type { AuditEntry, AuditWriter, MediaAttachmentRead } from '../shared/shared.contracts';
import { throwIfProblems } from './community-checks';
import type { ReasonActionDto, ReportQueryDto, ReportResolveDto } from './moderation.dto';
import {
  decideResolution, isCommunityTarget, MAX_MODERATION_REASON_LENGTH, postEvidenceText,
  type CommunityTargetKind, type ModerationTargetKind, type Resolution, type ResolutionDecision,
} from './moderation-rules';
import type { CommentRecord, PostRecord, ReportRecord } from './persistence/post.records';
import { PostsService } from './posts.service';
import type { AuthorView } from './post-view';
import { postPageSize } from './post-view';
import { toReportView, type ReportView } from './reports.service';

/** GEN-10: the contract's ModerationEvidence. Includes images the administrator can read through Shared media. */
export interface ModerationEvidenceView {
  readonly targetKind: CommunityTargetKind;
  readonly targetId: string;
  readonly author: AuthorView;
  readonly plainText: string;
  readonly media: readonly MediaAttachmentRead[];
  readonly moderationState: 'Visible' | 'Hidden';
  readonly reportIds: readonly string[];
}

export interface ReportPageView {
  readonly items: readonly ReportView[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
}

/** The facts every audited moderation change records. */
interface ModerationContext {
  readonly actor: Actor;
  readonly reason: string;
  readonly correlationId: string;
  readonly now: Date;
}

/** GEN-10: an administrator acting as themselves, never a temporary-password or inactive session. */
function assertAdministrator(actor: Actor): void {
  if (actor.role !== 'Administrator' || actor.status !== 'Active' || actor.mustChangePassword) {
    throw new ApiException(403, 'ROLE_FORBIDDEN', 'Only an administrator can moderate content');
  }
}

/** GEN-10: the same reason rules for every caller, not only HTTP. */
function normalizeReason(raw: string): string {
  const reason: string = raw.trim();
  if (reason.length === 0 || reason.length > MAX_MODERATION_REASON_LENGTH) {
    throwIfProblems([{ field: 'reason', code: 'length', message: `Give a reason of 1 to ${MAX_MODERATION_REASON_LENGTH} characters` }]);
  }
  return reason;
}

function requireCommunityTarget(kind: ModerationTargetKind): CommunityTargetKind {
  if (!isCommunityTarget(kind)) throw new ApiException(409, 'STATE_CONFLICT', `${kind} moderation is not available yet`);
  return kind;
}

/**
 * GEN-09/10: administrative moderation of Community content. Every change, its report resolutions and its audit record
 * commit in one transaction, so an audit failure leaves the content and the reports unchanged.
 */
@Injectable()
export class ModerationService {
  constructor(
    @InjectModel('Report') private readonly reports: Model<ReportRecord>,
    @InjectModel('Post') private readonly posts: Model<PostRecord>,
    @InjectModel('Comment') private readonly comments: Model<CommentRecord>,
    @InjectConnection() private readonly connection: Connection,
    @Inject(AccountsService) private readonly accounts: Pick<AccountReadOperations, 'readPublicAuthors'>,
    @Inject(AuditService) private readonly audit: AuditWriter,
    private readonly media: MediaAttachmentReader,
    private readonly postsService: PostsService,
  ) {}

  /**
   * GEN-09/10: the report queue, Open by default, oldest first, ten per page. An optional target (both targetKind and
   * targetId) narrows it to one item's reports, including reports on content that no longer exists.
   */
  async listReports(actor: Actor, query: ReportQueryDto): Promise<ReportPageView> {
    assertAdministrator(actor);
    const page: number = query.page ?? 1;
    if ((query.targetKind === undefined) !== (query.targetId === undefined)) {
      throwIfProblems([{ field: query.targetKind === undefined ? 'targetKind' : 'targetId', code: 'required', message: 'Give both targetKind and targetId, or neither' }]);
    }
    const filter = {
      status: query.status ?? 'Open',
      ...(query.targetKind === undefined || query.targetId === undefined ? {} : { targetKind: query.targetKind, targetId: new Types.ObjectId(query.targetId) }),
    };
    const [records, total] = await Promise.all([
      this.reports.find(filter).sort({ createdAt: 1, _id: 1 }).skip((page - 1) * postPageSize).limit(postPageSize).lean<ReportRecord[]>().exec(),
      this.reports.countDocuments(filter).exec(),
    ]);
    return { items: records.map(toReportView), page, pageSize: postPageSize, total };
  }

  /**
   * GEN-10: resolve a report once. Dismissed closes only this report; Hidden and Deleted act on the reported content
   * through Community's own operations and close every open report on it.
   */
  async resolveReport(actor: Actor, reportId: string, input: ReportResolveDto, correlationId: string): Promise<ReportView> {
    assertAdministrator(actor);
    const context: ModerationContext = { actor, reason: normalizeReason(input.reason), correlationId, now: new Date() };
    const id: Types.ObjectId = new Types.ObjectId(reportId);
    await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<void> => {
      const session = transactionSession(this.connection, scope);
      const report: ReportRecord | null = await this.reports.findById(id).session(session).lean<ReportRecord>().exec();
      if (report === null) throw new ApiException(404, 'NOT_FOUND', 'Report not found');
      const decision: ResolutionDecision = decideResolution(report, input.resolution);
      if (decision === 'Conflict') throw new ApiException(409, 'STATE_CONFLICT', `This report is already resolved as ${report.resolution}`);
      if (decision === 'AlreadyApplied') return;
      if (input.resolution === 'Dismissed') {
        await this.closeReports({ _id: id, status: 'Open' }, 'Dismissed', context, scope);
        await this.record('ReportDismissed', 'Report', id, context, scope);
        return;
      }
      const kind: CommunityTargetKind = requireCommunityTarget(report.targetKind);
      const applied: boolean = input.resolution === 'Hidden'
        ? await this.hideTarget(kind, report.targetId, context, scope)
        : await this.deleteTarget(kind, report.targetId, context, scope);
      if (!applied && !(await this.targetExists(kind, report.targetId, scope))) {
        throw new ApiException(409, 'STATE_CONFLICT', 'The reported content no longer exists; dismiss the report instead');
      }
    });
    const resolved: ReportRecord | null = await this.reports.findById(id).lean<ReportRecord>().exec();
    if (resolved === null) throw new Error('A resolved report disappeared after its transaction committed');
    return toReportView(resolved);
  }

  /** GEN-10: hide a post or comment directly; hiding hidden content again writes no second audit record. */
  async hideContent(actor: Actor, kind: ModerationTargetKind, targetId: string, input: ReasonActionDto, correlationId: string): Promise<ModerationEvidenceView> {
    assertAdministrator(actor);
    this.assertConfirmed(input);
    const target: CommunityTargetKind = requireCommunityTarget(kind);
    const context: ModerationContext = { actor, reason: normalizeReason(input.reason), correlationId, now: new Date() };
    const id: Types.ObjectId = new Types.ObjectId(targetId);
    await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<void> => {
      if (!(await this.targetExists(target, id, scope))) throw new ApiException(404, 'NOT_FOUND', `${target} not found`);
      await this.hideTarget(target, id, context, scope);
    });
    return this.evidence(actor, target, targetId);
  }

  /** GEN-10: delete a post (with its likes and comments) or a comment directly; reports are kept and resolved. */
  async deleteContent(actor: Actor, kind: ModerationTargetKind, targetId: string, input: ReasonActionDto, correlationId: string): Promise<void> {
    assertAdministrator(actor);
    this.assertConfirmed(input);
    const target: CommunityTargetKind = requireCommunityTarget(kind);
    const context: ModerationContext = { actor, reason: normalizeReason(input.reason), correlationId, now: new Date() };
    const id: Types.ObjectId = new Types.ObjectId(targetId);
    await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<void> => {
      if (!(await this.deleteTarget(target, id, context, scope))) throw new ApiException(404, 'NOT_FOUND', `${target} not found`);
    });
  }

  /** GEN-10: narrow evidence of one post or comment, including hidden content, for moderation only. */
  async evidence(actor: Actor, kind: ModerationTargetKind, targetId: string): Promise<ModerationEvidenceView> {
    assertAdministrator(actor);
    const target: CommunityTargetKind = requireCommunityTarget(kind);
    const id: Types.ObjectId = new Types.ObjectId(targetId);
    const content: { readonly authorId: Types.ObjectId; readonly plainText: string; readonly moderationState: 'Visible' | 'Hidden'; readonly imageAssetIds: readonly Types.ObjectId[] } | null = target === 'Post'
      ? await this.posts.findById(id).lean<PostRecord>().exec().then((post: PostRecord | null) => post === null ? null : { authorId: post.authorId, plainText: postEvidenceText(post.title, post.body), moderationState: post.moderationState, imageAssetIds: post.publicationStatus === 'Published' ? post.imageAssetIds : [] })
      : await this.comments.findById(id).lean<CommentRecord>().exec().then((comment: CommentRecord | null) => comment === null ? null : { authorId: comment.authorId, plainText: comment.body, moderationState: comment.moderationState, imageAssetIds: [] });
    if (content === null) throw new ApiException(404, 'NOT_FOUND', `${target} not found`);
    const [author]: readonly PublicAuthorSummary[] = await this.accounts.readPublicAuthors([content.authorId.toHexString()]);
    if (author === undefined) throw new Error('Moderated content has an author that Accounts could not resolve');
    const [reports, media] = await Promise.all([
      this.reports.find({ targetKind: target, targetId: id }).sort({ createdAt: 1, _id: 1 }).lean<ReportRecord[]>().exec(),
      this.media.readOne('Post', { id, assetIds: content.imageAssetIds }, null),
    ]);
    return {
      targetKind: target, targetId: id.toHexString(),
      author: { id: author.publicProfileVisible ? author.accountId : null, name: author.displayName },
      plainText: content.plainText, media, moderationState: content.moderationState,
      reportIds: reports.map((report: ReportRecord): string => report._id.toHexString()),
    };
  }

  private assertConfirmed(input: ReasonActionDto): void {
    if (input.confirmed !== true) throwIfProblems([{ field: 'confirmed', code: 'required', message: 'Explicit confirmation is required' }]);
  }

  private async targetExists(kind: CommunityTargetKind, id: Types.ObjectId, scope: TransactionScope): Promise<boolean> {
    const session = transactionSession(this.connection, scope);
    const found = kind === 'Post' ? await this.posts.exists({ _id: id }).session(session).exec() : await this.comments.exists({ _id: id }).session(session).exec();
    return found !== null;
  }

  /** Hides visible content, audits it and closes its open reports; false when nothing was visible to hide. */
  private async hideTarget(kind: CommunityTargetKind, id: Types.ObjectId, context: ModerationContext, scope: TransactionScope): Promise<boolean> {
    const session = transactionSession(this.connection, scope);
    const updated = kind === 'Post'
      ? await this.posts.updateOne({ _id: id, moderationState: 'Visible' }, { $set: { moderationState: 'Hidden' }, $inc: { revision: 1 } }).session(session).exec()
      : await this.comments.updateOne({ _id: id, moderationState: 'Visible' }, { $set: { moderationState: 'Hidden' } }).session(session).exec();
    if (updated.modifiedCount !== 1) {
      // Already hidden: resolving newly opened reports is still a moderation change, so it is audited in this transaction;
      // a pure retry resolves nothing and writes nothing.
      const resolved: number = await this.closeReports({ targetKind: kind, targetId: id, status: 'Open' }, 'Hidden', context, scope);
      if (resolved > 0) await this.record('ContentHidden', kind, id, context, scope);
      return false;
    }
    await this.record('ContentHidden', kind, id, context, scope);
    await this.closeReports({ targetKind: kind, targetId: id, status: 'Open' }, 'Hidden', context, scope);
    return true;
  }

  /** Deletes content through the owning deletion, audits it and closes its open reports; false when it did not exist. */
  private async deleteTarget(kind: CommunityTargetKind, id: Types.ObjectId, context: ModerationContext, scope: TransactionScope): Promise<boolean> {
    const deleted: boolean = kind === 'Post'
      ? await this.postsService.deleteWithInteractions({ _id: id }, scope)
      : (await this.comments.deleteOne({ _id: id }).session(transactionSession(this.connection, scope)).exec()).deletedCount === 1;
    if (!deleted) return false;
    await this.record('ContentDeleted', kind, id, context, scope);
    await this.closeReports({ targetKind: kind, targetId: id, status: 'Open' }, 'Deleted', context, scope);
    return true;
  }

  /** Returns how many reports were newly resolved. */
  private async closeReports(filter: Record<string, unknown>, resolution: Resolution, context: ModerationContext, scope: TransactionScope): Promise<number> {
    const result = await this.reports.updateMany(filter, {
      $set: { status: 'Resolved', resolution, resolvedBy: new Types.ObjectId(context.actor.id), resolvedAt: context.now },
    }, { runValidators: true }).session(transactionSession(this.connection, scope)).exec();
    return result.modifiedCount;
  }

  private async record(action: Extract<AuditEntry['action'], 'ContentHidden' | 'ContentDeleted' | 'ReportDismissed'>, targetKind: CommunityTargetKind | 'Report', targetId: Types.ObjectId, context: ModerationContext, scope: TransactionScope): Promise<void> {
    await this.audit.append({
      actorId: context.actor.id, action, targetKind, targetId: targetId.toHexString(), occurredAt: context.now, correlationId: context.correlationId, reason: context.reason,
    }, scope);
  }
}
