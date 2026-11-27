import { MediaAttachmentReader } from '../shared/media-attachment.reader';
import { BadRequestException, Inject, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { Connection, Model, PipelineStage, QueryFilter, Types } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import type { Actor } from '../accounts/actor';
import { AccountsService } from '../accounts/accounts.service';
import type { AccountReadOperations, PublicAuthorSummary } from '../accounts/contracts';
import { PUBLIC_AUTHOR_ITINERARIES, type PublicAuthorItineraries } from '../itineraries/public-author-itineraries';
import { findAuthorsPublicItinerary, type AttachedItineraryView } from './attached-itinerary';
import { assertRegisteredUser, isDuplicateKey, normalizeIdempotencyKey, throwIfProblems } from './community-checks';
import { CommentsService } from './comments.service';
import { PostAccess, type ReadablePost } from './post-access';
import type { CommentRecord, CreationRecordRecord, LikeRecord, PostRecord } from './persistence/post.records';
import type { ConfirmPostDeletionDto, CreatePostDto, PostFeedQueryDto, PostPageQueryDto, UpdatePostDto } from './post.dto';
import { decidePostEdit, type PostEditChanges, type PostEditInput } from './post-edit-rules';
import { creationRecordExpiry, decidePostCreation, postCreationFingerprint, type CreationDecision, type PostCreationInput } from './post-creation-rules';
import {
  escapeLiteralPattern, normalizeKeyword, normalizeRequiredText, normalizeTagFilter, normalizeTags,
  type FieldProblem, type NormalizedKeyword, type NormalizedTagFilter, type NormalizedTags, type NormalizedText,
} from './post-rules';
import {
  postPageSize, toPostSummaryView,
  type AuthorView, type PostPageView, type PostSummaryView, type PostView,
} from './post-view';

interface FeedFilter {
  readonly keyword: string | null;
  readonly tag: string | null;
}

/** A feed post with its current visible interaction counts. */
interface RankedPostRecord extends PostRecord {
  likeCount: number;
  commentCount: number;
}

interface PostPageResult {
  total: { count: number }[];
  items: RankedPostRecord[];
}

/** BLG-02/03/09: add current likeCount and visible commentCount to each post; likes have no hidden state. */
function interactionCountStages(likesCollection: string, commentsCollection: string): PipelineStage.FacetPipelineStage[] {
  return [
    { $lookup: { from: likesCollection, localField: '_id', foreignField: 'postId', pipeline: [{ $count: 'count' }], as: 'likeTotals' } },
    { $lookup: { from: commentsCollection, localField: '_id', foreignField: 'postId', pipeline: [{ $match: { moderationState: 'Visible' } }, { $count: 'count' }], as: 'commentTotals' } },
    { $addFields: { likeCount: { $ifNull: [{ $first: '$likeTotals.count' }, 0] }, commentCount: { $ifNull: [{ $first: '$commentTotals.count' }, 0] } } },
    { $project: { likeTotals: 0, commentTotals: 0 } },
  ];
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
  throwIfProblems(problems);
  return { title: title.value, body: body.value, tags: tags.tags, publicationStatus: input.publicationStatus };
}

/** BLG-04/08: the supplied fields follow exactly the creation rules; an edit must change at least one field. */
function normalizeEditInput(input: UpdatePostDto): PostEditInput {
  const title: NormalizedText | null = input.title === undefined ? null : normalizeRequiredText('title', input.title);
  const body: NormalizedText | null = input.body === undefined ? null : normalizeRequiredText('body', input.body);
  const tags: NormalizedTags | null = input.tags === undefined ? null : normalizeTags(input.tags);
  const problems: FieldProblem[] = [];
  if (title !== null && title.problem !== null) problems.push(title.problem);
  if (body !== null && body.problem !== null) problems.push(body.problem);
  if (tags !== null) problems.push(...tags.problems);
  throwIfProblems(problems);
  const edit: PostEditInput = {
    ...(title === null ? {} : { title: title.value }),
    ...(body === null ? {} : { body: body.value }),
    ...(tags === null ? {} : { tags: tags.tags }),
    ...(input.publicationStatus === undefined ? {} : { publicationStatus: input.publicationStatus }),
  };
  if (Object.keys(edit).length === 0) {
    throwIfProblems([{ field: 'body', code: 'minProperties', message: 'Supply at least one of title, body, tags or publicationStatus' }]);
  }
  return edit;
}

/** BLG-02/09: keyword and tag are normalized here, so every caller gets the same field errors. */
function normalizeFeedQuery(query: PostFeedQueryDto): FeedFilter {
  const keyword: NormalizedKeyword = normalizeKeyword(query.keyword);
  const tag: NormalizedTagFilter = normalizeTagFilter(query.tag);
  const problems: FieldProblem[] = [];
  if (keyword.problem !== null) problems.push(keyword.problem);
  if (tag.problem !== null) problems.push(tag.problem);
  if (problems.length > 0) throw new BadRequestException({ message: 'Request validation failed', fieldErrors: problems });
  return { keyword: keyword.keyword, tag: tag.tag };
}

/** BLG-09: a literal case-insensitive substring of the title or any tag, or a post by a matching author. */
function keywordCondition(keyword: string, matchingAuthorIds: readonly string[]): QueryFilter<PostRecord> {
  const pattern: { $regex: string; $options: string } = { $regex: escapeLiteralPattern(keyword), $options: 'i' };
  return { $or: [{ title: pattern }, { tags: pattern }, { authorId: { $in: matchingAuthorIds.map((id: string): Types.ObjectId => new Types.ObjectId(id)) } }] };
}

@Injectable()
export class PostsService {
  constructor(
    private readonly media: MediaAttachmentReader,
    @InjectModel('Post') private readonly posts: Model<PostRecord>,
    @InjectModel('Comment') private readonly comments: Model<CommentRecord>,
    @InjectModel('Like') private readonly likes: Model<LikeRecord>,
    @InjectModel('PostCreationRecord') private readonly creationRecords: Model<CreationRecordRecord>,
    @InjectConnection() private readonly connection: Connection,
    @Inject(AccountsService) private readonly accounts: Pick<AccountReadOperations, 'readPublicAuthors' | 'findPublicAuthorIdsByName'>,
    private readonly postAccess: PostAccess,
    private readonly commentsService: CommentsService,
    @Inject(PUBLIC_AUTHOR_ITINERARIES) private readonly itineraries: PublicAuthorItineraries,
  ) {}

  /**
   * BLG-02/09: the public feed for guests and registered users.
   * Only Published and Visible posts of authors who are not deactivated count; filters apply before paging and the total.
   * Order: visible likes plus visible comments descending, then newest first publication, then highest ID.
   */
  async listPublished(query: PostFeedQueryDto): Promise<PostPageView> {
    return this.publicFeed(normalizeFeedQuery(query), query.page ?? 1);
  }

  /** BLG-08: the clickable tag page; same visibility and ranking as the public feed, and the tag must not be blank. */
  async listByTag(rawTag: string, query: PostPageQueryDto): Promise<PostPageView> {
    const tag: NormalizedTagFilter = normalizeTagFilter(rawTag);
    if (tag.problem !== null) throw new BadRequestException({ message: 'Request validation failed', fieldErrors: [tag.problem] });
    if (tag.tag === null) {
      throw new BadRequestException({ message: 'Request validation failed', fieldErrors: [{ field: 'tag', code: 'empty', message: 'A tag must not be empty' }] });
    }
    return this.publicFeed({ keyword: null, tag: tag.tag }, query.page ?? 1);
  }

  /** BLG-02/08/09: public posts matching the filter, ranked and paged. */
  private async publicFeed(filter: FeedFilter, page: number): Promise<PostPageView> {
    const authors: ReadonlyMap<string, AuthorView> = await this.eligiblePublishedAuthors();
    const eligibleIds: Types.ObjectId[] = [...authors.keys()].map((id: string): Types.ObjectId => new Types.ObjectId(id));
    const conditions: QueryFilter<PostRecord>[] = [{ publicationStatus: 'Published', moderationState: 'Visible', authorId: { $in: eligibleIds } }];
    if (filter.tag !== null) conditions.push({ tags: filter.tag });
    if (filter.keyword !== null) conditions.push(keywordCondition(filter.keyword, await this.accounts.findPublicAuthorIdsByName(filter.keyword)));
    const result: PostPageResult = await this.postPage({ $and: conditions }, [
      ...this.countStages(),
      { $addFields: { score: { $add: ['$likeCount', '$commentCount'] } } },
      { $sort: { score: -1, publishedAt: -1, _id: -1 } },
      { $skip: (page - 1) * postPageSize },
      { $limit: postPageSize },
      { $project: { score: 0 } },
    ]);
    const items: PostSummaryView[] = result.items.map((record: RankedPostRecord): PostSummaryView => {
      const author: AuthorView | undefined = authors.get(record.authorId.toHexString());
      if (author === undefined) throw new Error('A feed post has an author outside the eligible author set');
      return toPostSummaryView(record, author, record.likeCount, record.commentCount);
    });
    return { items, page, pageSize: postPageSize, total: result.total[0]?.count ?? 0 };
  }

  /**
   * BLG-12: the posts part of the public author page. Only Published and Visible posts are listed, newest first
   * publication then highest ID (a proposal awaiting Ziad's confirmation), ten per page with visible counts.
   * A deactivated or unknown author has no public page and is 404; a suspended author keeps their public posts.
   */
  async listPublicByAuthor(authorId: string, page: number): Promise<PostPageView> {
    if (!Number.isSafeInteger(page) || page < 1) {
      throw new BadRequestException({ message: 'Request validation failed', fieldErrors: [{ field: 'page', code: 'min', message: 'page must be a positive integer' }] });
    }
    const account: PublicAuthorSummary = await this.readListedAuthor(authorId);
    const author: AuthorView = { id: account.accountId, name: account.displayName };
    const result: PostPageResult = await this.postPage(
      { authorId: new Types.ObjectId(authorId), publicationStatus: 'Published', moderationState: 'Visible' },
      [
        { $sort: { publishedAt: -1, _id: -1 } },
        { $skip: (page - 1) * postPageSize },
        { $limit: postPageSize },
        ...this.countStages(),
      ],
    );
    const items: PostSummaryView[] = result.items.map((record: RankedPostRecord): PostSummaryView => toPostSummaryView(record, author, record.likeCount, record.commentCount));
    return { items, page, pageSize: postPageSize, total: result.total[0]?.count ?? 0 };
  }

  /**
   * BLG-12: an author with a public page. Unknown and deactivated authors are the same NOT_FOUND, so the page does not
   * reveal whether an ID belongs to a deactivated account; Accounts reports unknown IDs as AUTHOR_NOT_FOUND.
   */
  private async readListedAuthor(authorId: string): Promise<PublicAuthorSummary> {
    let authors: readonly PublicAuthorSummary[];
    try {
      authors = await this.accounts.readPublicAuthors([authorId]);
    } catch (error: unknown) {
      if (error instanceof ApiException && error.getStatus() === 404) throw new ApiException(404, 'NOT_FOUND', 'Author not found');
      throw error;
    }
    const [account] = authors;
    if (account === undefined || !account.publicProfileVisible) throw new ApiException(404, 'NOT_FOUND', 'Author not found');
    return account;
  }

  /**
   * BLG-03: the author's own Draft, Published and Hidden posts, newest update first, with visible interaction counts.
   * The author always comes from the session, so another user's posts can never be listed here.
   */
  async listOwn(actor: Actor, query: PostPageQueryDto): Promise<PostPageView> {
    assertRegisteredUser(actor);
    const page: number = query.page ?? 1;
    const result: PostPageResult = await this.postPage({ authorId: new Types.ObjectId(actor.id) }, [
      { $sort: { updatedAt: -1, _id: -1 } },
      { $skip: (page - 1) * postPageSize },
      { $limit: postPageSize },
      ...this.countStages(),
    ]);
    const author: AuthorView = { id: actor.id, name: actor.name };
    const items: PostSummaryView[] = result.items.map((record: RankedPostRecord): PostSummaryView => toPostSummaryView(record, author, record.likeCount, record.commentCount));
    return { items, page, pageSize: postPageSize, total: result.total[0]?.count ?? 0 };
  }

  private countStages(): PipelineStage.FacetPipelineStage[] {
    return interactionCountStages(this.likes.collection.name, this.comments.collection.name);
  }

  /** Counts every post matching the filter and runs the item stages, which must sort, page and count, in one aggregation. */
  private async postPage(match: QueryFilter<PostRecord>, itemStages: PipelineStage.FacetPipelineStage[]): Promise<PostPageResult> {
    const [result] = await this.posts.aggregate<PostPageResult>([
      { $match: match },
      { $facet: { total: [{ $count: 'count' }], items: itemStages } },
    ]).exec();
    if (result === undefined) throw new Error('The post page aggregation returned no facet result');
    return result;
  }

  /** BLG-02, ACC-16: authors of currently public posts whose accounts are not deactivated; suspended authors stay. */
  private async eligiblePublishedAuthors(): Promise<ReadonlyMap<string, AuthorView>> {
    const ids: Types.ObjectId[] = await this.posts.distinct('authorId', { publicationStatus: 'Published', moderationState: 'Visible' }).exec();
    if (ids.length === 0) return new Map<string, AuthorView>();
    const authors: readonly PublicAuthorSummary[] = await this.accounts.readPublicAuthors(ids.map((id: Types.ObjectId): string => id.toHexString()));
    return new Map<string, AuthorView>(authors
      .filter((author: PublicAuthorSummary): boolean => author.publicProfileVisible)
      .map((author: PublicAuthorSummary): [string, AuthorView] => [author.accountId, { id: author.accountId, name: author.displayName }]));
  }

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

  /**
   * BLG-04/08: edit the author's own post; another user's or a missing post is concealed as 404.
   * Only changed fields are written. The revision guard only covers a change committed between this request's own read
   * and write (409); it does not detect a form loaded earlier in another tab, which would need a client revision contract.
   * Unpublishing keeps likes, comments and the first publishedAt; republishing never resets it; moderation state is never changed.
   */
  async update(actor: Actor, postId: string, input: UpdatePostDto): Promise<PostView> {
    assertRegisteredUser(actor);
    const edit: PostEditInput = normalizeEditInput(input);
    const id: Types.ObjectId = new Types.ObjectId(postId);
    const authorId: Types.ObjectId = new Types.ObjectId(actor.id);
    const record: PostRecord = await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<PostRecord> => {
      const session = transactionSession(this.connection, scope);
      const current: PostRecord | null = await this.posts.findOne({ _id: id, authorId }).session(session).lean<PostRecord>().exec();
      if (current === null) throw new ApiException(404, 'NOT_FOUND', 'Post not found');
      const changes: PostEditChanges = decidePostEdit(current, edit, new Date());
      if (Object.keys(changes).length === 0) return current;
      const updated: PostRecord | null = await this.posts.findOneAndUpdate(
        { _id: id, authorId, revision: current.revision },
        { $set: changes, $inc: { revision: 1 } },
        { session, returnDocument: 'after', runValidators: true },
      ).lean<PostRecord>().exec();
      if (updated === null) throw new ApiException(409, 'STATE_CONFLICT', 'The post changed while it was being edited; retry the edit');
      return updated;
    });
    return this.postView(record, { id: actor.id, name: actor.name }, actor.id);
  }

  /**
   * BLG-13 (bonus, proposed design): attach one of the author's own currently Public, Visible itineraries to their own
   * post, or detach it with null. Another user's or a missing post is 404; an itinerary that is not currently one of the
   * author's public itineraries is 404 without saying why, so a private itinerary is never revealed. Repeating the current
   * state changes nothing. Only the reference is stored; every read re-checks that the itinerary is still public.
   */
  async attachItinerary(actor: Actor, postId: string, itineraryId: string | null): Promise<PostView> {
    assertRegisteredUser(actor);
    const id: Types.ObjectId = new Types.ObjectId(postId);
    const authorId: Types.ObjectId = new Types.ObjectId(actor.id);
    const current: PostRecord | null = await this.posts.findOne({ _id: id, authorId }).lean<PostRecord>().exec();
    if (current === null) throw new ApiException(404, 'NOT_FOUND', 'Post not found');
    if (itineraryId !== null && (await findAuthorsPublicItinerary(this.itineraries, actor.id, itineraryId.toLowerCase())) === null) {
      throw new ApiException(404, 'NOT_FOUND', 'Itinerary not found among your public itineraries');
    }
    const target: Types.ObjectId | null = itineraryId === null ? null : new Types.ObjectId(itineraryId);
    const unchanged: boolean = target === null ? current.attachedItineraryId === undefined : current.attachedItineraryId?.equals(target) === true;
    if (unchanged) return this.postView(current, { id: actor.id, name: actor.name }, actor.id);
    // The revision read above guards the write, so a concurrent edit or attachment answers 409 instead of being overwritten.
    const change = target === null ? { $unset: { attachedItineraryId: 1 as const } } : { $set: { attachedItineraryId: target } };
    const updated: PostRecord | null = await this.posts.findOneAndUpdate(
      { _id: id, authorId, revision: current.revision },
      { ...change, $inc: { revision: 1 } },
      { returnDocument: 'after', runValidators: true },
    ).lean<PostRecord>().exec();
    if (updated === null) throw new ApiException(409, 'STATE_CONFLICT', 'The post changed while the itinerary was being attached; retry');
    return this.postView(updated, { id: actor.id, name: actor.name }, actor.id);
  }

  /**
   * BLG-04: delete the author's own post with its likes and comments, all or nothing, after explicit confirmation.
   * Another user's or a missing post is concealed as 404. Reports keep their target identities as moderation evidence,
   * and the creation record is kept so a retry of the original create answers 410. Post images arrive with SHR-MEDIA.
   */
  async remove(actor: Actor, postId: string, confirmation: ConfirmPostDeletionDto): Promise<void> {
    assertRegisteredUser(actor);
    if (confirmation.confirmed !== true) {
      throwIfProblems([{ field: 'confirmed', code: 'required', message: 'Explicit confirmation is required to delete a post' }]);
    }
    const id: Types.ObjectId = new Types.ObjectId(postId);
    const authorId: Types.ObjectId = new Types.ObjectId(actor.id);
    await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<void> => {
      if (!(await this.deleteWithInteractions({ _id: id, authorId }, scope))) throw new ApiException(404, 'NOT_FOUND', 'Post not found');
    });
  }

  /**
   * BLG-04, GEN-10: delete one post matching the filter with its likes and comments inside the caller's transaction.
   * Shared by author deletion and administrative moderation; reports and creation records are kept. False when nothing matched.
   */
  async deleteWithInteractions(filter: { readonly _id: Types.ObjectId; readonly authorId?: Types.ObjectId }, scope: TransactionScope): Promise<boolean> {
    const session = transactionSession(this.connection, scope);
    const deleted = await this.posts.deleteOne(filter).session(session).exec();
    if (deleted.deletedCount !== 1) return false;
    await this.likes.deleteMany({ postId: filter._id }).session(session).exec();
    await this.comments.deleteMany({ postId: filter._id }).session(session).exec();
    return true;
  }

  /** BLG-01: the post just created by this request; a concurrent delete makes the key's post gone. */
  private async readOwnPost(actor: Actor, postId: Types.ObjectId): Promise<PostView> {
    const record: PostRecord | null = await this.posts.findOne({ _id: postId, authorId: new Types.ObjectId(actor.id) }).lean<PostRecord>().exec();
    if (record === null) throw new ApiException(410, 'GONE', 'The post created with this Idempotency-Key was deleted');
    return this.postView(record, { id: actor.id, name: actor.name }, actor.id);
  }

  /**
   * BLG-02: open one post for a guest or signed-in reader. Drafts, hidden posts and deactivated authors' posts are
   * concealed as 404 unless canReadPost grants the author or an administrator access.
   */
  async read(viewer: Actor | null, postId: string): Promise<PostView> {
    const post: ReadablePost = await this.postAccess.requireReadablePost(new Types.ObjectId(postId), viewer);
    return this.postView(post.record, post.author, viewer === null ? null : viewer.id);
  }

  /** BLG-01/02/04: the full post with visible counts and the first comment page and current images. */
  private async postView(record: PostRecord, author: AuthorView, viewerId: string | null): Promise<PostView> {
    const postId: Types.ObjectId = record._id;
    const [likeCount, commentCount, liked, comments, images, itinerary] = await Promise.all([
      this.likes.countDocuments({ postId }).exec(),
      this.comments.countDocuments({ postId, moderationState: 'Visible' }).exec(),
      viewerId === null ? Promise.resolve(null) : this.likes.exists({ postId, userId: new Types.ObjectId(viewerId) }).exec(),
      this.commentsService.visiblePage(postId, 1),
      this.media.readOne('Post', { id: postId, assetIds: record.imageAssetIds }, null),
      this.attachedItinerary(record),
    ]);
    return { summary: toPostSummaryView(record, author, likeCount, commentCount), body: record.body, images, comments, likedByMe: liked !== null, itinerary };
  }

  /** BLG-13: the attachment as currently public, re-checked on every read so source visibility changes apply at once. */
  private attachedItinerary(record: PostRecord): Promise<AttachedItineraryView | null> {
    if (record.attachedItineraryId === undefined) return Promise.resolve(null);
    return findAuthorsPublicItinerary(this.itineraries, record.authorId.toHexString(), record.attachedItineraryId.toHexString());
  }
}
