import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, Types } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import type { Actor } from '../accounts/actor';
import { AccountsService } from '../accounts/accounts.service';
import type { AccountReadOperations, PublicAuthorSummary } from '../accounts/contracts';
import type { CommentRecord, CreationRecordRecord, LikeRecord, PostRecord } from './persistence/post.records';
import type { CreatePostDto } from './post.dto';
import { creationRecordExpiry, decidePostCreation, postCreationFingerprint, type CreationDecision, type PostCreationInput } from './post-creation-rules';
import { normalizeRequiredText, normalizeTags, type FieldProblem, type NormalizedTags, type NormalizedText } from './post-rules';
import { postPageSize, toCommentView, toPostSummaryView, type AuthorView, type CommentPageView, type CommentView, type PostView } from './post-view';

/** BLG-01: only an active registered traveller authors posts; an administrator role grants nothing here. */
function assertRegisteredUser(actor: Actor): void {
  if (actor.role !== 'RegisteredUser' || actor.status !== 'Active' || actor.mustChangePassword) {
    throw new ApiException(403, 'ROLE_FORBIDDEN', 'Only a registered traveller can author posts');
  }
}

/** BLG-01: the contract allows an Idempotency-Key of 1 to 128 characters after trimming. */
function normalizeIdempotencyKey(value: string): string {
  const key: string = value.trim();
  if (key.length < 1 || key.length > 128) {
    throw new BadRequestException({ message: 'Request validation failed', fieldErrors: [{ field: 'Idempotency-Key', code: 'length', message: 'Idempotency-Key must be 1 to 128 characters' }] });
  }
  return key;
}

function isDuplicateKey(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}

/** BLG-01/08: plain-text title and body and normalized tags; every caller gets the same field errors. */
function normalizeCreateInput(input: CreatePostDto): PostCreationInput {
  const title: NormalizedText = normalizeRequiredText('title', input.title);
  const body: NormalizedText = normalizeRequiredText('body', input.body);
  const tags: NormalizedTags = normalizeTags(input.tags);
  const problems: FieldProblem[] = [];
  if (title.problem !== null) problems.push(title.problem);
  if (body.problem !== null) problems.push(body.problem);
  problems.push(...tags.problems);
  if (problems.length > 0) throw new BadRequestException({ message: 'Request validation failed', fieldErrors: problems });
  return { title: title.value, body: body.value, tags: tags.tags, publicationStatus: input.publicationStatus };
}

@Injectable()
export class PostsService {
  constructor(
    @InjectModel('Post') private readonly posts: Model<PostRecord>,
    @InjectModel('Comment') private readonly comments: Model<CommentRecord>,
    @InjectModel('Like') private readonly likes: Model<LikeRecord>,
    @InjectModel('PostCreationRecord') private readonly creationRecords: Model<CreationRecordRecord>,
    @InjectConnection() private readonly connection: Connection,
    @Inject(AccountsService) private readonly accounts: Pick<AccountReadOperations, 'readPublicAuthors'>,
  ) {}

  /**
   * BLG-01: create a post exactly once per author and Idempotency-Key.
   * A concurrent identical request can lose the unique-index race; it then reruns once and returns the winner's post.
   * The response is always the post's current representation, never a stored copy.
   */
  async create(actor: Actor, idempotencyKey: string, input: CreatePostDto): Promise<PostView> {
    assertRegisteredUser(actor);
    const key: string = normalizeIdempotencyKey(idempotencyKey);
    const normalized: PostCreationInput = normalizeCreateInput(input);
    let postId: Types.ObjectId;
    try {
      postId = await this.createOnce(actor, key, normalized);
    } catch (error: unknown) {
      if (!isDuplicateKey(error)) throw error;
      postId = await this.createOnce(actor, key, normalized);
    }
    return this.readOwnPost(actor, postId);
  }

  private createOnce(actor: Actor, key: string, input: PostCreationInput): Promise<Types.ObjectId> {
    const authorId: Types.ObjectId = new Types.ObjectId(actor.id);
    const fingerprint: string = postCreationFingerprint(input);
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<Types.ObjectId> => {
      const session = transactionSession(this.connection, scope);
      const now: Date = new Date();
      const record: CreationRecordRecord | null = await this.creationRecords.findOne({ authorId, idempotencyKey: key }).session(session).lean<CreationRecordRecord>().exec();
      const current: PostRecord | null = record === null ? null
        : await this.posts.findOne({ _id: record.postId, authorId }).session(session).lean<PostRecord>().exec();
      const decision: CreationDecision = decidePostCreation(
        record === null ? null : { fingerprint: record.fingerprint, expiresAt: record.expiresAt, postId: record.postId.toHexString() },
        fingerprint, current !== null, now,
      );
      if (decision.kind === 'Conflict') throw new ApiException(409, 'STATE_CONFLICT', 'This Idempotency-Key was already used with different post details');
      if (decision.kind === 'Gone') throw new ApiException(410, 'GONE', 'The post created with this Idempotency-Key was deleted');
      if (decision.kind === 'ReturnExisting') return new Types.ObjectId(decision.postId);
      // 'Create': a record that is still stored here has expired, so it is replaced.
      if (record !== null) await this.creationRecords.deleteOne({ _id: record._id }).session(session).exec();
      const created = await new this.posts({
        authorId, title: input.title, body: input.body, publicationStatus: input.publicationStatus, moderationState: 'Visible',
        publishedAt: input.publicationStatus === 'Published' ? now : null, tags: [...input.tags], imageAssetIds: [], revision: 0,
      }).save({ session });
      await new this.creationRecords({ authorId, idempotencyKey: key, fingerprint, postId: created._id, expiresAt: creationRecordExpiry(now) }).save({ session });
      return created._id;
    });
  }

  /** BLG-01: the author's own view of a post, including drafts and hidden posts; post images arrive with SHR-MEDIA. */
  private async readOwnPost(actor: Actor, postId: Types.ObjectId): Promise<PostView> {
    const authorId: Types.ObjectId = new Types.ObjectId(actor.id);
    const record: PostRecord | null = await this.posts.findOne({ _id: postId, authorId }).lean<PostRecord>().exec();
    if (record === null) throw new ApiException(410, 'GONE', 'The post created with this Idempotency-Key was deleted');
    const [likeCount, commentCount, liked, comments] = await Promise.all([
      this.likes.countDocuments({ postId }).exec(),
      this.comments.countDocuments({ postId, moderationState: 'Visible' }).exec(),
      this.likes.exists({ postId, userId: authorId }).exec(),
      this.firstCommentPage(postId),
    ]);
    const author: AuthorView = { id: actor.id, name: actor.name };
    return { summary: toPostSummaryView(record, author, likeCount, commentCount), body: record.body, images: [], comments, likedByMe: liked !== null };
  }

  /** BLG-02: the first chronological page of visible comments; deactivated authors show as "Deleted user". */
  private async firstCommentPage(postId: Types.ObjectId): Promise<CommentPageView> {
    const [records, total] = await Promise.all([
      this.comments.find({ postId, moderationState: 'Visible' }).sort({ createdAt: 1, _id: 1 }).limit(postPageSize).lean<CommentRecord[]>().exec(),
      this.comments.countDocuments({ postId, moderationState: 'Visible' }).exec(),
    ]);
    const authors: ReadonlyMap<string, AuthorView> = await this.commentAuthors(records);
    const items: CommentView[] = [];
    for (const record of records) {
      const author: AuthorView | undefined = authors.get(record.authorId.toHexString());
      if (author === undefined) throw new Error('A visible comment has an author that Accounts could not resolve');
      items.push(toCommentView(record, author));
    }
    return { items, page: 1, pageSize: postPageSize, total };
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