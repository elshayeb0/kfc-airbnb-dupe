import { Inject, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import type { Actor } from '../accounts/actor';
import { AccountsService } from '../accounts/accounts.service';
import type { PublicAuthorSummary } from '../accounts/contracts';
import { assertModerationAdministrator, ModerationTarget, TargetEvidence } from '../shared/moderation-target';
import { AuditService } from '../shared/audit.service';
import { MediaAttachmentReader } from '../shared/media-attachment.reader';
import type { AuditEntry, AuditWriter, MediaAttachmentRead } from '../shared/shared.contracts';
import { ModerationTargets } from './moderation-targets';
import { throwIfProblems } from './community-checks';
import type { ReasonActionDto, ReportQueryDto, ReportResolveDto } from './moderation.dto';
import {
  decideResolution, MAX_MODERATION_REASON_LENGTH, postEvidenceText,
  type ModerationTargetKind, type Resolution, type ResolutionDecision,
} from './moderation-rules';
import type { CommentRecord, PostRecord, ReportRecord } from './persistence/post.records';
import { PostsService } from './posts.service';
import type { AuthorView } from './post-view';
import { postPageSize } from './post-view';
import { toReportView, type ReportView } from './reports.service';

/** GEN-10: the contract's ModerationEvidence. Includes images the administrator can read through Shared media. */
export interface ModerationEvidenceView {
  readonly targetKind: ModerationTargetKind;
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
interface EvidenceContent extends TargetEvidence {
  readonly imageAssetIds: readonly Types.ObjectId[];
}

interface ModerationContext {
  readonly actor: Actor;
  readonly reason: string;
  readonly correlationId: string;
  readonly now: Date;
}

/** GEN-10: the same reason rules for every caller, not only HTTP. */
function normalizeReason(raw: string): string {
  const reason: string = raw.trim();
  if (reason.length === 0 || reason.length > MAX_MODERATION_REASON_LENGTH) {
    throwIfProblems([{ field: 'reason', code: 'length', message: `Give a reason of 1 to ${MAX_MODERATION_REASON_LENGTH} characters` }]);
  }
  return reason;
}

/**
 * GEN-09/10: administrative moderation through the content owner. Every change, its report resolutions and its audit record
 * commit in one transaction, so an audit failure leaves the content and the reports unchanged.
 */
@Injectable()
export class ModerationService {
  constructor(
    @InjectModel('Report') private readonly reports: Model<ReportRecord>,
    @InjectModel('Post') private readonly posts: Model<PostRecord>,
    @InjectModel('Comment') private readonly comments: Model<CommentRecord>,
    @InjectConnection() private readonly connection: Connection,
    private readonly accounts: AccountsService,
    @Inject(AuditService) private readonly audit: AuditWriter,
    private readonly media: MediaAttachmentReader,
    private readonly postsService: PostsService,
    private readonly targets: ModerationTargets,
  ) {}

  /**
   * GEN-09/10: the report queue, Open by default, oldest first, ten per page. An optional target (both targetKind and
   * targetId) narrows it to one item's reports, including reports on content that no longer exists.
   */
  async listReports(actor: Actor, query: ReportQueryDto): Promise<ReportPageView> {
    assertModerationAdministrator(actor);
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
   * through the owning domain and close every open report on it.
   */
  async resolveReport(actor: Actor, reportId: string, input: ReportResolveDto, correlationId: string): Promise<ReportView> {
    assertModerationAdministrator(actor);
    const context: ModerationContext = { actor, reason: normalizeReason(input.reason), correlationId, now: new Date() };
    const id: Types.ObjectId = new Types.ObjectId(reportId);
    await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<void> => {
      await this.accounts.guardAdministrator(actor.id, scope);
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
      const kind: ModerationTargetKind = report.targetKind;
      const applied: boolean = input.resolution === 'Hidden'
        ? await this.hideTarget(kind, report.targetId, context, scope)
        : await this.deleteTarget(kind, report.targetId, context, scope);
      if (!applied && !(await this.targetExists(actor, kind, report.targetId, scope))) {
        throw new ApiException(409, 'STATE_CONFLICT', 'The reported content no longer exists; dismiss the report instead');
      }
    });
    const resolved: ReportRecord | null = await this.reports.findById(id).lean<ReportRecord>().exec();
    if (resolved === null) throw new Error('A resolved report disappeared after its transaction committed');
    return toReportView(resolved);
  }

  /** GEN-10: hide content directly; hiding hidden content again writes no second audit record. */
  async hideContent(actor: Actor, kind: ModerationTargetKind, targetId: string, input: ReasonActionDto, correlationId: string): Promise<ModerationEvidenceView> {
    assertModerationAdministrator(actor);
    this.assertConfirmed(input);
    const context: ModerationContext = { actor, reason: normalizeReason(input.reason), correlationId, now: new Date() };
    const id: Types.ObjectId = new Types.ObjectId(targetId);
    await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<void> => {
      await this.accounts.guardAdministrator(actor.id, scope);
      await this.requireDirectTarget(actor, kind, id, scope);
      await this.hideTarget(kind, id, context, scope);
    });
    return this.evidence(actor, kind, targetId);
  }

  /** GEN-10: delete content directly through its owner; reports are kept and resolved. */
  async deleteContent(actor: Actor, kind: ModerationTargetKind, targetId: string, input: ReasonActionDto, correlationId: string): Promise<void> {
    assertModerationAdministrator(actor);
    this.assertConfirmed(input);
    const context: ModerationContext = { actor, reason: normalizeReason(input.reason), correlationId, now: new Date() };
    const id: Types.ObjectId = new Types.ObjectId(targetId);
    await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<void> => {
      await this.accounts.guardAdministrator(actor.id, scope);
      await this.requireDirectTarget(actor, kind, id, scope);
      if (!(await this.deleteTarget(kind, id, context, scope))) throw new ApiException(404, 'NOT_FOUND', `${kind} not found`);
    });
  }

  /** GEN-10: narrow evidence of one content item, including hidden content, for moderation only. */
  async evidence(actor: Actor, kind: ModerationTargetKind, targetId: string): Promise<ModerationEvidenceView> {
    assertModerationAdministrator(actor);
    const id: Types.ObjectId = new Types.ObjectId(targetId);
    const external: ModerationTarget | null = this.targets.externalTarget(kind);
    const content: EvidenceContent | null = external === null
      ? await this.readCommunityEvidence(kind, id)
      : await external.readModerationEvidence(actor, targetId, null).then((view: TargetEvidence | null): EvidenceContent | null =>
        view === null ? null : { ...view, imageAssetIds: [] });
    if (content === null) throw new ApiException(404, 'NOT_FOUND', `${kind} not found`);
    const reports: ReportRecord[] = await this.reports.find({ targetKind: kind, targetId: id }).sort({ createdAt: 1, _id: 1 }).lean<ReportRecord[]>().exec();
    if (content.requiresReport && reports.length === 0) throw new ApiException(404, 'NOT_FOUND', `${kind} not found`);
    const [author]: readonly PublicAuthorSummary[] = await this.accounts.readPublicAuthors([content.authorId]);
    if (author === undefined) throw new Error('Moderated content has an author that Accounts could not resolve');
    const media: readonly MediaAttachmentRead[] = await this.media.readOne('Post', { id, assetIds: content.imageAssetIds }, null);
    return {
      targetKind: kind, targetId: id.toHexString(),
      author: { id: author.publicProfileVisible ? author.accountId : null, name: author.displayName },
      plainText: content.plainText, media, moderationState: content.moderationState,
      reportIds: reports.map((report: ReportRecord): string => report._id.toHexString()),
    };
  }

  private async readCommunityEvidence(kind: ModerationTargetKind, id: Types.ObjectId): Promise<EvidenceContent | null> {
    if (kind === 'Post') {
      const post: PostRecord | null = await this.posts.findById(id).lean<PostRecord>().exec();
      return post === null ? null : {
        authorId: post.authorId.toHexString(), plainText: postEvidenceText(post.title, post.body), moderationState: post.moderationState,
        requiresReport: false, imageAssetIds: post.publicationStatus === 'Published' ? post.imageAssetIds : [],
      };
    }
    const comment: CommentRecord | null = await this.comments.findById(id).lean<CommentRecord>().exec();
    return comment === null ? null : {
      authorId: comment.authorId.toHexString(), plainText: comment.body, moderationState: comment.moderationState,
      requiresReport: false, imageAssetIds: [],
    };
  }

  private assertConfirmed(input: ReasonActionDto): void {
    if (input.confirmed !== true) throwIfProblems([{ field: 'confirmed', code: 'required', message: 'Explicit confirmation is required' }]);
  }

  /** GEN-10: direct actions have the same private-content boundary as the evidence route. */
  private async requireDirectTarget(actor: Actor, kind: ModerationTargetKind, id: Types.ObjectId, scope: TransactionScope): Promise<void> {
    const external: ModerationTarget | null = this.targets.externalTarget(kind);
    if (external === null) {
      if (!(await this.targetExists(actor, kind, id, scope))) throw new ApiException(404, 'NOT_FOUND', `${kind} not found`);
      return;
    }
    const content: TargetEvidence | null = await external.readModerationEvidence(actor, id.toHexString(), scope);
    if (content === null || (content.requiresReport && !(await this.reports.exists({ targetKind: kind, targetId: id })
      .session(transactionSession(this.connection, scope)).exec()))) {
      throw new ApiException(404, 'NOT_FOUND', `${kind} not found`);
    }
  }

  private async targetExists(actor: Actor, kind: ModerationTargetKind, id: Types.ObjectId, scope: TransactionScope): Promise<boolean> {
    const external: ModerationTarget | null = this.targets.externalTarget(kind);
    if (external !== null) return (await external.readModerationEvidence(actor, id.toHexString(), scope)) !== null;
    const session = transactionSession(this.connection, scope);
    const found = kind === 'Post' ? await this.posts.exists({ _id: id }).session(session).exec() : await this.comments.exists({ _id: id }).session(session).exec();
    return found !== null;
  }

  /** Hides visible content, audits it and closes its open reports; false when nothing was visible to hide. */
  private async hideTarget(kind: ModerationTargetKind, id: Types.ObjectId, context: ModerationContext, scope: TransactionScope): Promise<boolean> {
    const external: ModerationTarget | null = this.targets.externalTarget(kind);
    const hidden: boolean = external === null
      ? await this.hideCommunityTarget(kind, id, scope)
      : await external.hideForModeration(context.actor, id.toHexString(), scope);
    if (!hidden) {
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

  private async hideCommunityTarget(kind: ModerationTargetKind, id: Types.ObjectId, scope: TransactionScope): Promise<boolean> {
    const session = transactionSession(this.connection, scope);
    const result = kind === 'Post'
      ? await this.posts.updateOne({ _id: id, moderationState: 'Visible' }, { $set: { moderationState: 'Hidden' }, $inc: { revision: 1 } }).session(session).exec()
      : await this.comments.updateOne({ _id: id, moderationState: 'Visible' }, { $set: { moderationState: 'Hidden' } }).session(session).exec();
    return result.modifiedCount === 1;
  }

  /** Deletes content through the owning deletion, audits it and closes its open reports; false when it did not exist. */
  private async deleteTarget(kind: ModerationTargetKind, id: Types.ObjectId, context: ModerationContext, scope: TransactionScope): Promise<boolean> {
    const external: ModerationTarget | null = this.targets.externalTarget(kind);
    if (external !== null) {
      const deleted: boolean = await external.deleteForModeration(context.actor, id.toHexString(), context.now, scope);
      if (!deleted) return false;
    } else if (!(await this.deleteCommunityTarget(kind, id, scope))) return false;
    await this.record('ContentDeleted', kind, id, context, scope);
    await this.closeReports({ targetKind: kind, targetId: id, status: 'Open' }, 'Deleted', context, scope);
    return true;
  }

  private async deleteCommunityTarget(kind: ModerationTargetKind, id: Types.ObjectId, scope: TransactionScope): Promise<boolean> {
    return kind === 'Post'
      ? await this.postsService.deleteWithInteractions({ _id: id }, scope)
      : (await this.comments.deleteOne({ _id: id }).session(transactionSession(this.connection, scope)).exec()).deletedCount === 1;
  }

  /** Returns how many reports were newly resolved. */
  private async closeReports(filter: Record<string, unknown>, resolution: Resolution, context: ModerationContext, scope: TransactionScope): Promise<number> {
    const result = await this.reports.updateMany(filter, {
      $set: { status: 'Resolved', resolution, resolvedBy: new Types.ObjectId(context.actor.id), resolvedAt: context.now },
    }, { runValidators: true }).session(transactionSession(this.connection, scope)).exec();
    return result.modifiedCount;
  }

  private async record(action: Extract<AuditEntry['action'], 'ContentHidden' | 'ContentDeleted' | 'ReportDismissed'>, targetKind: ModerationTargetKind | 'Report', targetId: Types.ObjectId, context: ModerationContext, scope: TransactionScope): Promise<void> {
    await this.audit.append({
      actorId: context.actor.id, action, targetKind, targetId: targetId.toHexString(), occurredAt: context.now, correlationId: context.correlationId, reason: context.reason,
    }, scope);
  }
}
