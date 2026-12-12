import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, QueryFilter, Types } from 'mongoose';
import { TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import { AccountsService } from '../accounts/accounts.service';
import { Actor, assertHotelScope } from '../accounts/actor';
import { PublicAuthorSummary } from '../accounts/contracts';
import { assertModerationAdministrator, ModerationTarget, TargetEvidence } from '../shared/moderation-target';
import { authorView } from './hotel-booking.presenter';
import { HotelRequestKeys, requestFingerprint } from './hotel-idempotency';
import type { ReviewPage, ReviewReplyView, ReviewView } from './hotel-bookings.dto';
import { HotelBookingRecord, HotelRecord, isDuplicateKeyError, parseObjectId, ReviewRecord, ReviewReplyRecord } from './hotel-records';
import { effectiveStatus } from './reservation-rules';

/** HTL-26: a moderator's reply request; `body` is the submitted text, normalized by the operation. */
export interface ReplyRequest {
  readonly body: string;
  readonly requestKey: string;
}



/** HTL-23: input for a new review or an edit; `body` is optional plain text up to 1000 characters. */
export interface ReviewContent {
  readonly rating: number;
  readonly body: string | null;
}
export interface ReviewChange {
  readonly rating: number | null;
  readonly body: string | null;
}

const PAGE_SIZE = 10 as const;
export const REVIEW_MODERATION_TARGET: unique symbol = Symbol('REVIEW_MODERATION_TARGET');

/** HTL-23: only an active registered traveller writes reviews. */
function assertTraveller(actor: Actor): void {
  if (actor.role !== 'RegisteredUser' || actor.status !== 'Active' || actor.mustChangePassword) {
    throw new ApiException(403, 'ROLE_FORBIDDEN', 'Only registered travellers can review their stays');
  }
}

/** HTL-23: rating is a whole 1-5 and the text at most 1000 characters, whoever calls. */
function assertReviewContent(rating: number | null, body: string | null): void {
  if (rating !== null && (!Number.isInteger(rating) || rating < 1 || rating > 5)) throw new ApiException(400, 'REVIEW_RATING_INVALID', 'Rating must be a whole number from 1 to 5');
  if (body !== null && body.length > 1000) throw new ApiException(400, 'REVIEW_BODY_TOO_LONG', 'A review can be at most 1000 characters');
}

/** HTL-26: only the reply text and its timestamps are public; the moderator and request data stay private. */
function toReplyView(reply: ReviewReplyRecord | null | undefined): ReviewReplyView | null {
  if (reply === null || reply === undefined) return null;
  return { body: reply.body, createdAt: reply.createdAt.toISOString(), updatedAt: reply.updatedAt.toISOString() };
}

function toReviewView(review: ReviewRecord, authors: ReadonlyMap<string, PublicAuthorSummary>): ReviewView {
  return {
    id: review._id.toString(), hotelId: review.hotelId.toString(), bookingId: review.hotelBookingId.toString(),
    author: authorView(review.authorId.toString(), authors), rating: review.rating,
    ...(review.body === undefined ? {} : { body: review.body }),
    reply: toReplyView(review.reply),
    createdAt: review.createdAt.toISOString(), updatedAt: review.updatedAt.toISOString(),
  };
}

/**
 * HTL-26: an active hotel moderator who finished the temporary-password flow. Mirrors the guard responses for
 * callers that do not pass through HTTP (PASSWORD_CHANGE_REQUIRED, then ROLE_FORBIDDEN).
 */
function assertHotelModerator(actor: Actor): void {
  if (actor.mustChangePassword) throw new ApiException(403, 'PASSWORD_CHANGE_REQUIRED', 'Change the temporary password before using this operation');
  if (actor.role !== 'HotelModerator' || actor.status !== 'Active') throw new ApiException(403, 'ROLE_FORBIDDEN', 'This operation requires an authorized role');
}

/** HTL-26 normalization: trim surrounding whitespace; the trimmed text must be 1-1000 characters. */
function normalizeReplyBody(body: string): string {
  const trimmed: string = body.trim();
  if (trimmed.length < 1 || trimmed.length > 1000) throw new ApiException(400, 'HTTP_400', 'A reply must be 1-1000 characters after trimming');
  return trimmed;
}

/** HTL-23/26: hidden and tombstoned reviews are concealed exactly like missing ones. */
function isPubliclyVisible(review: ReviewRecord | null): review is ReviewRecord {
  return review !== null && review.deletedAt === null && review.moderationState === 'Visible';
}

/**
 * Hotel reviews (HTL-23/24). Each reservation has one lifetime review identity: the unique hotelBookingId index
 * keeps a deleted review as a tombstone, so a deleted review can never be recreated. Public lists and the
 * hotel rating use visible, non-deleted reviews only.
 */
@Injectable()
export class HotelReviewsService implements ModerationTarget {
  constructor(
    @InjectModel('Review') private readonly reviews: Model<ReviewRecord>,
    @InjectModel('HotelBooking') private readonly bookings: Model<HotelBookingRecord>,
    @InjectModel('Hotel') private readonly hotels: Model<HotelRecord>,
    @InjectConnection() private readonly connection: Connection,
    private readonly accounts: AccountsService,
    private readonly requestKeys: HotelRequestKeys,
  ) {}

  /**
   * HTL-23: the owner of a completed stay creates its one review. A repeat of the same request returns the
   * existing review (safe retry); any other second attempt, or one after deletion, is a conflict.
   */
  async createReview(actor: Actor, bookingId: string, content: ReviewContent, requestKey: string, now: Date): Promise<ReviewView> {
    assertTraveller(actor);
    assertReviewContent(content.rating, content.body);
    const booking: HotelBookingRecord | null = await this.bookings.findById(parseObjectId(bookingId, 'HOTEL_BOOKING_NOT_FOUND', 'Reservation not found')).lean<HotelBookingRecord>().exec();
    if (booking === null || booking.ownerId.toString() !== actor.id) throw new ApiException(404, 'HOTEL_BOOKING_NOT_FOUND', 'Reservation not found');
    if (effectiveStatus(booking, now) !== 'Completed') throw new ApiException(409, 'REVIEW_STAY_NOT_COMPLETED', 'Only a completed stay can be reviewed');
    const canonical = { bookingId: booking._id.toString(), rating: content.rating, body: content.body };
    try {
      return await this.requestKeys.run(
        { actorId: actor.id, operation: 'CreateReview', requestKey, requestFingerprint: requestFingerprint('CreateReview', canonical) },
        async (session: ClientSession): Promise<Types.ObjectId> => {
          const [created] = await this.reviews.create([{
            hotelBookingId: booking._id, hotelId: booking.hotelId, authorId: booking.ownerId, rating: content.rating,
            ...(content.body === null ? {} : { body: content.body }), moderationState: 'Visible', deletedAt: null,
          }], { session });
          return (created as unknown as { _id: Types.ObjectId })._id;
        },
        async (reviewId: Types.ObjectId): Promise<ReviewView> => this.presentLiveReview(reviewId),
      );
    } catch (error: unknown) {
      if (!isDuplicateKeyError(error)) throw error;
      throw await this.lifetimeIdentityTaken(booking._id);
    }
  }

  /** HTL-23: the author edits rating and/or text; hidden reviews stay hidden after an edit. */
  async updateReview(actor: Actor, reviewId: string, change: ReviewChange): Promise<ReviewView> {
    assertTraveller(actor);
    if (change.rating === null && change.body === null) throw new ApiException(400, 'REVIEW_PATCH_EMPTY', 'Supply a rating or a review text to change');
    assertReviewContent(change.rating, change.body);
    const updated: ReviewRecord | null = await this.reviews.findOneAndUpdate(
      { _id: parseObjectId(reviewId, 'REVIEW_NOT_FOUND', 'Review not found'), authorId: new Types.ObjectId(actor.id), deletedAt: null },
      { $set: { ...(change.rating === null ? {} : { rating: change.rating }), ...(change.body === null ? {} : { body: change.body }) } },
      { returnDocument: 'after' },
    ).lean<ReviewRecord>().exec();
    if (updated === null) throw new ApiException(404, 'REVIEW_NOT_FOUND', 'Review not found');
    return this.present(updated);
  }

  /** HTL-23: the author deletes their review; the record stays as a tombstone. Repeating the delete changes nothing. */
  async deleteReview(actor: Actor, reviewId: string, now: Date): Promise<void> {
    assertTraveller(actor);
    const filter = { _id: parseObjectId(reviewId, 'REVIEW_NOT_FOUND', 'Review not found'), authorId: new Types.ObjectId(actor.id) };
    const review: ReviewRecord | null = await this.reviews.findOne(filter).lean<ReviewRecord>().exec();
    if (review === null) throw new ApiException(404, 'REVIEW_NOT_FOUND', 'Review not found');
    if (review.deletedAt !== null) return;
    await this.tombstoneReview(filter, now, null);
  }

  /** GEN-09: only a current review author or a viewer of a public hotel review can report it. */
  async requireReportable(actor: Actor, targetId: string, scope: TransactionScope): Promise<void> {
    assertTraveller(actor);
    const session: ClientSession = transactionSession(this.connection, scope);
    const review: ReviewRecord | null = await this.reviews.findOneAndUpdate(
      { _id: targetId, deletedAt: null, $or: [{ authorId: actor.id }, { moderationState: 'Visible' }] },
      { $inc: { __v: 1 } }, { session, timestamps: false },
    ).lean<ReviewRecord>().exec();
    if (review === null || (!review.authorId.equals(actor.id)
      && !(await this.hotels.exists({ _id: review.hotelId, status: 'Active' }).session(session).exec()))) {
      throw new ApiException(404, 'NOT_FOUND', 'Review not found');
    }
  }

  /** GEN-10: expose only review text and its moderation state for the administrator's evidence. */
  async readModerationEvidence(actor: Actor, targetId: string, scope: TransactionScope | null): Promise<TargetEvidence | null> {
    assertModerationAdministrator(actor);
    const review: ReviewRecord | null = await this.reviews.findOne({ _id: targetId, deletedAt: null })
      .session(scope === null ? null : transactionSession(this.connection, scope)).lean<ReviewRecord>().exec();
    return review === null ? null : {
      authorId: review.authorId.toHexString(), plainText: review.body ?? '',
      moderationState: review.moderationState, requiresReport: false,
    };
  }

  /** GEN-10: hiding a review excludes it from the public hotel rating and review list. */
  async hideForModeration(actor: Actor, targetId: string, scope: TransactionScope): Promise<boolean> {
    assertModerationAdministrator(actor);
    const result = await this.reviews.updateOne(
      { _id: targetId, deletedAt: null, moderationState: 'Visible' }, { $set: { moderationState: 'Hidden' } },
      { session: transactionSession(this.connection, scope) },
    ).exec();
    return result.modifiedCount === 1;
  }

  /** GEN-10/HTL-23: moderation deletion keeps the existing lifetime review tombstone. */
  deleteForModeration(actor: Actor, targetId: string, now: Date, scope: TransactionScope): Promise<boolean> {
    assertModerationAdministrator(actor);
    return this.tombstoneReview({ _id: targetId }, now, transactionSession(this.connection, scope));
  }

  private async tombstoneReview(filter: QueryFilter<ReviewRecord>, now: Date, session: ClientSession | null): Promise<boolean> {
    const result = await this.reviews.updateOne({ ...filter, deletedAt: null }, { $set: { deletedAt: now } }).session(session).exec();
    return result.modifiedCount === 1;
  }

  /**
   * HTL-26: the moderator assigned to the review's hotel writes the hotel's one reply to a visible review.
   * Hidden, deleted and missing reviews are concealed (404) and nothing is stored. Idempotency follows the
   * catalog through the hotel-owned hotelRequestKeys record (operation ReplyToReview): its unique actor/operation/key
   * index commits in the same transaction as the reply, so the same key and canonical input replay the original
   * reply, the same key with other input (including another review, even concurrently) is STATE_CONFLICT, and a
   * review that already has a reply with different content is STATE_CONFLICT. The reply never changes the rating or the review's own timestamps.
   */
  async replyToReview(actor: Actor, reviewId: string, request: ReplyRequest, now: Date): Promise<ReviewView> {
    assertHotelModerator(actor);
    const body: string = normalizeReplyBody(request.body);
    const review: ReviewRecord = await this.loadVisibleReview(reviewId, null);
    assertHotelScope(actor, review.hotelId.toString());
    const actorId: Types.ObjectId = new Types.ObjectId(actor.id);
    return this.requestKeys.run(
      { actorId: actor.id, operation: 'ReplyToReview', requestKey: request.requestKey, requestFingerprint: requestFingerprint('ReplyToReview', { reviewId: review._id.toString(), body }) },
      async (session: ClientSession): Promise<Types.ObjectId> => {
        // Conditional write in the same transaction as the unique key record: concurrent requests commit once.
        const stored: ReviewRecord | null = await this.reviews.findOneAndUpdate(
          { _id: review._id, hotelId: review.hotelId, deletedAt: null, moderationState: 'Visible', reply: null },
          { $set: { reply: { body, authorId: actorId, createdAt: now, updatedAt: now } } },
          { returnDocument: 'after', timestamps: false, session },
        ).lean<ReviewRecord>().exec();
        if (stored !== null) return stored._id;
        const current: ReviewRecord = await this.loadVisibleReview(reviewId, session);
        // The review already has the hotel's reply: the same text is a harmless retry; other text conflicts.
        if (current.reply?.body === body) return current._id;
        throw new ApiException(409, 'STATE_CONFLICT', 'This review already has a different hotel reply');
      },
      async (repliedId: Types.ObjectId): Promise<ReviewView> => this.present(await this.loadVisibleReview(repliedId.toString(), null)),
    );
  }

  private async loadVisibleReview(reviewId: string, session: ClientSession | null): Promise<ReviewRecord> {
    const review: ReviewRecord | null = await this.reviews.findById(parseObjectId(reviewId, 'REVIEW_NOT_FOUND', 'Review not found')).session(session).lean<ReviewRecord>().exec();
    if (!isPubliclyVisible(review)) throw new ApiException(404, 'REVIEW_NOT_FOUND', 'Review not found');
    return review;
  }

  /** HTL-24: visible, non-deleted reviews of an active hotel, newest first, ten per page. */
  async listHotelReviews(hotelId: string, page: number): Promise<ReviewPage> {
    const hotel: HotelRecord | null = await this.hotels.findOne({ _id: parseObjectId(hotelId, 'HOTEL_NOT_FOUND', 'Hotel not found'), status: 'Active' }).lean<HotelRecord>().exec();
    if (hotel === null) throw new ApiException(404, 'HOTEL_NOT_FOUND', 'Hotel not found');
    const filter = { hotelId: hotel._id, deletedAt: null, moderationState: 'Visible' as const };
    const [records, total]: [ReviewRecord[], number] = await Promise.all([
      this.reviews.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * PAGE_SIZE).limit(PAGE_SIZE).lean<ReviewRecord[]>().exec(),
      this.reviews.countDocuments(filter).exec(),
    ]);
    const authors: Map<string, PublicAuthorSummary> = await this.authorsOf(records);
    return { items: records.map((review: ReviewRecord): ReviewView => toReviewView(review, authors)), page, pageSize: PAGE_SIZE, total };
  }

  /** GEN-10: a traveller can read their own hidden, non-deleted reviews; never part of the public rating/list. */
  async listOwnHiddenHotelReviews(actor: Actor, hotelId: string, page: number): Promise<ReviewPage> {
    assertTraveller(actor);
    const hotel: HotelRecord | null = await this.hotels.findOne({ _id: parseObjectId(hotelId, 'HOTEL_NOT_FOUND', 'Hotel not found'), status: 'Active' }).lean<HotelRecord>().exec();
    if (hotel === null) throw new ApiException(404, 'HOTEL_NOT_FOUND', 'Hotel not found');
    const filter = { hotelId: hotel._id, authorId: new Types.ObjectId(actor.id), deletedAt: null, moderationState: 'Hidden' as const };
    const [records, total]: [ReviewRecord[], number] = await Promise.all([
      this.reviews.find(filter).sort({ createdAt: -1, _id: -1 }).skip((page - 1) * PAGE_SIZE).limit(PAGE_SIZE).lean<ReviewRecord[]>().exec(),
      this.reviews.countDocuments(filter).exec(),
    ]);
    const authors: Map<string, PublicAuthorSummary> = await this.authorsOf(records);
    return { items: records.map((review: ReviewRecord): ReviewView => toReviewView(review, authors)), page, pageSize: PAGE_SIZE, total };
  }

  /** HTL-23: the reservation already used its one lifetime review (live, or deleted and kept as a tombstone). */
  private async lifetimeIdentityTaken(bookingId: Types.ObjectId): Promise<ApiException> {
    const existing: ReviewRecord | null = await this.reviews.findOne({ hotelBookingId: bookingId }).lean<ReviewRecord>().exec();
    if (existing !== null && existing.deletedAt !== null) return new ApiException(409, 'REVIEW_DELETED', 'The review for this stay was deleted and cannot be written again');
    return new ApiException(409, 'REVIEW_ALREADY_EXISTS', 'This stay already has a review; edit it instead');
  }

  /** HTL-23: replaying a key returns the review it created, unless that review has since been deleted. */
  private async presentLiveReview(reviewId: Types.ObjectId): Promise<ReviewView> {
    const review: ReviewRecord | null = await this.reviews.findById(reviewId).lean<ReviewRecord>().exec();
    if (review === null || review.deletedAt !== null) throw new ApiException(409, 'REVIEW_DELETED', 'The review for this stay was deleted and cannot be written again');
    return this.present(review);
  }

  private async present(review: ReviewRecord): Promise<ReviewView> {
    return toReviewView(review, await this.authorsOf([review]));
  }

  private async authorsOf(reviews: readonly ReviewRecord[]): Promise<Map<string, PublicAuthorSummary>> {
    const ids: string[] = [...new Set(reviews.map((review: ReviewRecord): string => review.authorId.toString()))];
    if (ids.length === 0) return new Map();
    return new Map((await this.accounts.readPublicAuthors(ids)).map((author: PublicAuthorSummary): [string, PublicAuthorSummary] => [author.accountId, author]));
  }
}
