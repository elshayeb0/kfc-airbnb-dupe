import { Inject, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import type { Actor } from '../accounts/actor';
import { AccountsService } from '../accounts/accounts.service';
import type { AccountReadOperations, PublicAuthorSummary } from '../accounts/contracts';
import { commentCreationFingerprint, decideCommentCreation, type CommentCreationDecision, type CommentCreationInput } from './comment-creation-rules';
import type { CommentInputDto, ConfirmCommentDeletionDto } from './comment.dto';
import { assertRegisteredUser, isDuplicateKey, normalizeIdempotencyKey, throwIfProblems } from './community-checks';
import type { CommentCreationRecordRecord, CommentRecord } from './persistence/post.records';
import type { PostPageQueryDto } from './post.dto';
import { PostAccess } from './post-access';
import { creationRecordExpiry } from './post-creation-rules';
import { MAX_COMMENT_LENGTH, normalizeRequiredText, type FieldProblem, type NormalizedText } from './post-rules';
import { postPageSize, toCommentView, type AuthorView, type CommentPageView, type CommentView } from './post-view';

/** BLG-05/07: trimmed, non-empty plain text of at most 500 characters, for every caller, not only HTTP. */
function normalizeCommentBody(raw: string): string {
  const body: NormalizedText = normalizeRequiredText('body', raw);
  const problems: FieldProblem[] = [];
  if (body.problem !== null) problems.push(body.problem);
  if (body.value.length > MAX_COMMENT_LENGTH) {
    problems.push({ field: 'body', code: 'maxLength', message: `body must be at most ${MAX_COMMENT_LENGTH} characters` });
  }
  throwIfProblems(problems);
  return body.value;
}

/** GEN-05: a page is a positive safe integer for every caller, not only HTTP. */
function assertPage(page: number): void {
  if (!Number.isSafeInteger(page) || page < 1) throwIfProblems([{ field: 'page', code: 'min', message: 'page must be a positive integer' }]);
}

@Injectable()
export class CommentsService {
  constructor(
    @InjectModel('Comment') private readonly comments: Model<CommentRecord>,
    @InjectModel('CommentCreationRecord') private readonly creationRecords: Model<CommentCreationRecordRecord>,
    @InjectConnection() private readonly connection: Connection,
    @Inject(AccountsService) private readonly accounts: Pick<AccountReadOperations, 'readPublicAuthors'>,
    private readonly postAccess: PostAccess,
  ) {}

  /**
   * BLG-05: comment once per author and Idempotency-Key on a currently public post.
   * The same key and input return the same comment, changed input or another post is 409, and a deleted comment is 410.
   * A concurrent identical request can lose the unique-index race; it then reruns once and returns the winner's comment.
   */
  async create(actor: Actor, postId: string, idempotencyKey: string, input: CommentInputDto): Promise<CommentView> {
    assertRegisteredUser(actor);
    const key: string = normalizeIdempotencyKey(idempotencyKey);
    const body: string = normalizeCommentBody(input.body);
    const id: Types.ObjectId = new Types.ObjectId(postId);
    const normalized: CommentCreationInput = { postId: id.toHexString(), body };
    let commentId: Types.ObjectId;
    try {
      commentId = await this.createOnce(actor, key, normalized);
    } catch (error: unknown) {
      if (!isDuplicateKey(error)) throw error;
      commentId = await this.createOnce(actor, key, normalized);
    }
    const record: CommentRecord | null = await this.comments.findOne({ _id: commentId, authorId: new Types.ObjectId(actor.id) }).lean<CommentRecord>().exec();
    if (record === null) throw new ApiException(410, 'GONE', 'The comment created with this Idempotency-Key was deleted');
    return toCommentView(record, { id: actor.id, name: actor.name });
  }

  private createOnce(actor: Actor, key: string, input: CommentCreationInput): Promise<Types.ObjectId> {
    const authorId: Types.ObjectId = new Types.ObjectId(actor.id);
    const fingerprint: string = commentCreationFingerprint(input);
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<Types.ObjectId> => {
      // BLG-05: guarded in this transaction, so a concurrent delete, hide or author deactivation cannot leave an orphan comment.
      await this.postAccess.guardPublicPost(new Types.ObjectId(input.postId), scope);
      const session = transactionSession(this.connection, scope);
      const now: Date = new Date();
      const record: CommentCreationRecordRecord | null = await this.creationRecords.findOne({ authorId, idempotencyKey: key }).session(session).lean<CommentCreationRecordRecord>().exec();
      const exists: boolean = record === null ? false
        : (await this.comments.exists({ _id: record.commentId, authorId }).session(session).exec()) !== null;
      const decision: CommentCreationDecision = decideCommentCreation(
        record === null ? null : { fingerprint: record.fingerprint, expiresAt: record.expiresAt, commentId: record.commentId.toHexString() },
        fingerprint, exists, now,
      );
      if (decision.kind === 'Conflict') throw new ApiException(409, 'STATE_CONFLICT', 'This Idempotency-Key was already used with a different comment');
      if (decision.kind === 'Gone') throw new ApiException(410, 'GONE', 'The comment created with this Idempotency-Key was deleted');
      if (decision.kind === 'ReturnExisting') return new Types.ObjectId(decision.commentId);
      // 'Create': a record that is still stored here has expired, so it is replaced.
      if (record !== null) await this.creationRecords.deleteOne({ _id: record._id }).session(session).exec();
      const created = await new this.comments({
        postId: new Types.ObjectId(input.postId), authorId, body: input.body, moderationState: 'Visible',
      }).save({ session });
      await new this.creationRecords({ authorId, idempotencyKey: key, fingerprint, commentId: created._id, expiresAt: creationRecordExpiry(now) }).save({ session });
      return created._id;
    });
  }

  /**
   * BLG-05, GEN-05: one page of a post's visible comments, oldest first. The reader must be allowed to open the post,
   * exactly as for GET /api/posts/:id; hidden comments are filtered before the total and the page.
   */
  async listForPost(viewer: Actor | null, postId: string, query: PostPageQueryDto): Promise<CommentPageView> {
    const id: Types.ObjectId = new Types.ObjectId(postId);
    await this.postAccess.requireReadablePost(id, viewer);
    return this.visiblePage(id, query.page ?? 1);
  }

  /** BLG-02/05: visible comments of a post, oldest first; deactivated commenters show as "Deleted user". */
  async visiblePage(postId: Types.ObjectId, page: number): Promise<CommentPageView> {
    assertPage(page);
    const [records, total] = await Promise.all([
      this.comments.find({ postId, moderationState: 'Visible' }).sort({ createdAt: 1, _id: 1 }).skip((page - 1) * postPageSize).limit(postPageSize).lean<CommentRecord[]>().exec(),
      this.comments.countDocuments({ postId, moderationState: 'Visible' }).exec(),
    ]);
    const authors: ReadonlyMap<string, AuthorView> = await this.commentAuthors(records);
    const items: CommentView[] = [];
    for (const record of records) {
      const author: AuthorView | undefined = authors.get(record.authorId.toHexString());
      if (author === undefined) throw new Error('A visible comment has an author that Accounts could not resolve');
      items.push(toCommentView(record, author));
    }
    return { items, page, pageSize: postPageSize, total };
  }

  /**
   * BLG-07: the author's own comment, including a hidden one, whatever the state of its post.
   * Only the comment itself is returned; the post is never read, so nothing about it is disclosed.
   * Another user's comment and a missing comment are the same 404.
   */
  async readOwn(actor: Actor, commentId: string): Promise<CommentView> {
    assertRegisteredUser(actor);
    return toCommentView(await this.requireOwnComment(actor, new Types.ObjectId(commentId)), { id: actor.id, name: actor.name });
  }

  /**
   * BLG-07: edit the own comment's text with the creation rules, whatever the state of its post.
   * Moderation state is never changed, so a hidden comment stays hidden; the same text writes nothing.
   * The write only applies if the stored text is still the one read, so a concurrent edit is 409 instead of being overwritten.
   */
  async updateOwn(actor: Actor, commentId: string, input: CommentInputDto): Promise<CommentView> {
    assertRegisteredUser(actor);
    const body: string = normalizeCommentBody(input.body);
    const id: Types.ObjectId = new Types.ObjectId(commentId);
    const authorId: Types.ObjectId = new Types.ObjectId(actor.id);
    const author: AuthorView = { id: actor.id, name: actor.name };
    const current: CommentRecord = await this.requireOwnComment(actor, id);
    if (current.body === body) return toCommentView(current, author);
    const updated: CommentRecord | null = await this.comments.findOneAndUpdate(
      { _id: id, authorId, body: current.body },
      { $set: { body } },
      { returnDocument: 'after', runValidators: true },
    ).lean<CommentRecord>().exec();
    if (updated !== null) return toCommentView(updated, author);
    if ((await this.comments.exists({ _id: id, authorId }).exec()) === null) throw new ApiException(404, 'NOT_FOUND', 'Comment not found');
    throw new ApiException(409, 'STATE_CONFLICT', 'The comment changed while it was being edited; retry the edit');
  }

  /**
   * BLG-07: delete the own comment after explicit confirmation, whatever the state of its post.
   * Reports keep their target identity as moderation evidence, and the creation record is kept so a retry of the
   * original request answers 410. Visible counts are computed on read, so they drop immediately.
   */
  async removeOwn(actor: Actor, commentId: string, confirmation: ConfirmCommentDeletionDto): Promise<void> {
    assertRegisteredUser(actor);
    if (confirmation.confirmed !== true) {
      throwIfProblems([{ field: 'confirmed', code: 'required', message: 'Explicit confirmation is required to delete a comment' }]);
    }
    const deleted = await this.comments.deleteOne({ _id: new Types.ObjectId(commentId), authorId: new Types.ObjectId(actor.id) }).exec();
    if (deleted.deletedCount !== 1) throw new ApiException(404, 'NOT_FOUND', 'Comment not found');
  }

  private async requireOwnComment(actor: Actor, commentId: Types.ObjectId): Promise<CommentRecord> {
    const record: CommentRecord | null = await this.comments.findOne({ _id: commentId, authorId: new Types.ObjectId(actor.id) }).lean<CommentRecord>().exec();
    if (record === null) throw new ApiException(404, 'NOT_FOUND', 'Comment not found');
    return record;
  }

  private async commentAuthors(records: readonly CommentRecord[]): Promise<ReadonlyMap<string, AuthorView>> {
    const byId: Map<string, AuthorView> = new Map<string, AuthorView>();
    const ids: string[] = [...new Set(records.map((record: CommentRecord): string => record.authorId.toHexString()))];
    if (ids.length === 0) return byId;
    const authors: readonly PublicAuthorSummary[] = await this.accounts.readPublicAuthors(ids);
    for (const author of authors) byId.set(author.accountId, { id: author.publicProfileVisible ? author.accountId : null, name: author.displayName });
    return byId;
  }
}
