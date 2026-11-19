import { Injectable } from '@nestjs/common';
import { InjectModel } from '@nestjs/mongoose';
import { createHash } from 'node:crypto';
import { ClientSession, Model, Types } from 'mongoose';
import { ApiException } from '../../platform/http';
import { AccountsService } from '../accounts/accounts.service';
import { Actor, assertHotelScope } from '../accounts/actor';
import { PublicAuthorSummary } from '../accounts/contracts';
import { canonicalJson } from './hotel-booking-rules';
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

const VISIBLE_ASCII_KEY: RegExp = /^[\x21-\x7E]{1,128}$/;
const REPLY_OPERATION = 'ReviewReply' as const;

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

/** HTL-26 idempotency fingerprint of the canonical allowed input: the review and the normalized body. */
function replyFingerprint(reviewId: string, body: string): string {
  return createHash('sha256').update(canonicalJson({ operation: REPLY_OPERATION, reviewId, body })).digest('hex');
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
export class HotelReviewsService {
  constructor(
    @InjectModel('Review') private readonly reviews: Model<ReviewRecord>,
    @InjectModel('HotelBooking') private readonly bookings: Model<HotelBookingRecord>,
    @InjectModel('Hotel') private readonly hotels: Model<HotelRecord>,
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
    await this.reviews.updateOne({ ...filter, deletedAt: null }, { $set: { deletedAt: now } }).exec();
  }

  /**
   * HTL-26: the moderator assigned to the review's hotel writes the hotel's one reply to a visible review.
   * Hidden, deleted and missing reviews are concealed (404) and nothing is stored. Idempotency follows the
   * catalog: the key is scoped to this moderator and operation; the same key and canonical input replay the
   * original reply, the same key with other input is a conflict, and a review that already has a reply with
   * different content is a conflict. The reply never changes the rating or the review's own timestamps.
   */
  async replyToReview(actor: Actor, reviewId: string, request: ReplyRequest, now: Date): Promise<ReviewView> {
    assertHotelModerator(actor);
    if (!VISIBLE_ASCII_KEY.test(request.requestKey)) throw new ApiException(400, 'HTTP_400', 'Idempotency-Key must contain 1-128 visible ASCII characters');
    const body: string = normalizeReplyBody(request.body);
    const review: ReviewRecord = await this.loadVisibleReview(reviewId);
    assertHotelScope(actor, review.hotelId.toString());
    const actorId: Types.ObjectId = new Types.ObjectId(actor.id);
    const fingerprint: string = replyFingerprint(review._id.toString(), body);
    const keyed: ReviewRecord | null = await this.reviews.findOne({ 'reply.authorId': actorId, 'reply.requestKey': request.requestKey }).lean<ReviewRecord>().exec();
    if (keyed !== null) return this.replayKeyed(keyed, fingerprint);
    if (review.reply !== null && review.reply !== undefined) return this.replayExisting(review, body);
    const stored: ReviewRecord | null = await this.reviews.findOneAndUpdate(
      { _id: review._id, hotelId: review.hotelId, deletedAt: null, moderationState: 'Visible', reply: null },
      { $set: { reply: { body, authorId: actorId, requestKey: request.requestKey, requestFingerprint: fingerprint, createdAt: now, updatedAt: now } } },
      { returnDocument: 'after', timestamps: false },
    ).lean<ReviewRecord>().exec();
    if (stored !== null) return this.present(stored);
    // Lost a race: the review changed between the read and the conditional write, so decide from its current state.
    const current: ReviewRecord = await this.loadVisibleReview(reviewId);
    const winnerKeyed: boolean = current.reply?.authorId.equals(actorId) === true && current.reply.requestKey === request.requestKey;
    return winnerKeyed ? this.replayKeyed(current, fingerprint) : this.replayExisting(current, body);
  }

  /** HTL-26: this moderator already used the key. Same canonical input (same review and body) replays; else conflict. */
  private async replayKeyed(review: ReviewRecord, fingerprint: string): Promise<ReviewView> {
    if (review.reply?.requestFingerprint === fingerprint && isPubliclyVisible(review)) return this.present(review);
    throw new ApiException(409, 'STATE_CONFLICT', 'This Idempotency-Key was already used for a different reply');
  }

  /** HTL-26: this review already has the hotel's reply. The same text is a harmless retry; other text conflicts. */
  private async replayExisting(review: ReviewRecord, body: string): Promise<ReviewView> {
    if (review.reply?.body === body) return this.present(review);
    throw new ApiException(409, 'STATE_CONFLICT', 'This review already has a different hotel reply');
  }

  private async loadVisibleReview(reviewId: string): Promise<ReviewRecord> {
    const review: ReviewRecord | null = await this.reviews.findById(parseObjectId(reviewId, 'REVIEW_NOT_FOUND', 'Review not found')).lean<ReviewRecord>().exec();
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
