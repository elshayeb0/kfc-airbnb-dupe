import { assertPlatformCurrency } from '../../platform/money';
import { Inject, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import type { Actor } from '../accounts/actor';
import { bookingBudgetMinor, bookingCountsInBudget, linkedBookingCategory, minorToDecimal, type LinkedBookingKind, type LinkedBookingStatus } from './booking-link.rules';
import { ITINERARY_BOOKING_FACTS, type ItineraryBookingFacts, type LinkableBookingFacts } from './booking-links.ports';
import type { OriginalEntry } from './budget-summary.service';
import { childCreationFingerprint, decideChildCreation, type ChildCreationDecision } from './child-creation';
import { assertDeletionConfirmed, assertTraveller, childPageSize, guardOwnedParent, isDuplicateKey, normalizeIdempotencyKey, readOwnedParent, type ChildPage } from './itinerary-access';
import { creationRecordExpiry } from './itinerary-rules';
import type { BookingLinkRecord, ChildCreationRecordRecord, ItineraryRecord } from './persistence/itinerary.records';

/** ITN-27: what the owner asks to link: one of their bookings and a day of the itinerary. */
export interface BookingLinkInput {
  readonly bookingKind: LinkedBookingKind;
  readonly bookingId: string;
  readonly dayId: string;
}

/** ITN-27: one link with the owning domain's current booking facts; the amount is the booking's exact EGP total. */
export interface BookingLinkView {
  readonly id: string;
  readonly itineraryId: string;
  readonly dayId: string;
  readonly bookingKind: LinkedBookingKind;
  readonly bookingId: string;
  readonly bookingReference: string | null;
  readonly bookingStatus: LinkedBookingStatus;
  readonly amount: string;
  readonly currency: 'EGP';
  readonly countsInBudget: boolean;
  readonly createdAt: string;
}

function toView(link: BookingLinkRecord, facts: LinkableBookingFacts): BookingLinkView {
  assertPlatformCurrency(facts.currency);
  const amount: number = bookingBudgetMinor(facts.status, facts.totalMinor, facts.refundedMinor);
  return {
    id: link._id.toHexString(), itineraryId: link.itineraryId.toHexString(), dayId: link.dayId.toHexString(),
    bookingKind: link.bookingKind, bookingId: link.bookingId.toHexString(), bookingReference: facts.bookingReference,
    bookingStatus: facts.status, amount: minorToDecimal(amount), currency: facts.currency,
    countsInBudget: bookingCountsInBudget(facts.status) || (facts.status === 'Cancelled' && amount > 0), createdAt: link.createdAt.toISOString(),
  };
}

const bookingNotFound = (): ApiException => new ApiException(404, 'NOT_FOUND', 'Booking not found');
const alreadyLinked = (): ApiException => new ApiException(409, 'BOOKING_ALREADY_LINKED', 'This booking is already linked to this itinerary; unlink it first to move it to another day');

/**
 * ITN-27 (bonus): the owner links their own paid Flight or Hotel bookings to itinerary days. Itineraries
 * stores only the reference; the booking, its status and its EGP total stay with Flights and Hotels and are read through
 * their exported operations inside the same transaction. A booking is linked at most once per itinerary, so the budget
 * counts it once; unlinking removes only the link and never changes the booking, and the mandatory budget needs no links.
 */
@Injectable()
export class BookingLinksService {
  constructor(
    @InjectModel('Itinerary') private readonly itineraries: Model<ItineraryRecord>,
    @InjectModel('ItineraryBookingLink') private readonly links: Model<BookingLinkRecord>,
    @InjectModel('ItineraryChildCreationRecord') private readonly creationRecords: Model<ChildCreationRecordRecord>,
    @InjectConnection() private readonly connection: Connection,
    @Inject(ITINERARY_BOOKING_FACTS) private readonly bookings: ItineraryBookingFacts,
  ) {}

  /**
   * ITN-27: link one own Confirmed or Completed booking to a day, exactly once per owner and Idempotency-Key. A lost
   * unique-index race reruns once; a second collision means the same booking was linked concurrently.
   */
  async link(actor: Actor, itineraryId: string, idempotencyKey: string, input: BookingLinkInput): Promise<BookingLinkView> {
    assertTraveller(actor);
    const key: string = normalizeIdempotencyKey(idempotencyKey);
    try {
      return await this.linkInTransaction(actor, new Types.ObjectId(itineraryId), key, input);
    } catch (error: unknown) {
      if (!isDuplicateKey(error)) throw error;
      try {
        return await this.linkInTransaction(actor, new Types.ObjectId(itineraryId), key, input);
      } catch (retryError: unknown) {
        if (isDuplicateKey(retryError)) throw alreadyLinked();
        throw retryError;
      }
    }
  }

  /** ITN-27/GEN-05: a page of ten links of an owned itinerary, oldest first, each with the owner's current booking facts. */
  async list(actor: Actor, itineraryId: string, page: number): Promise<ChildPage<BookingLinkView>> {
    assertTraveller(actor);
    const ownerId: Types.ObjectId = new Types.ObjectId(actor.id);
    const id: Types.ObjectId = new Types.ObjectId(itineraryId);
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<ChildPage<BookingLinkView>> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      await readOwnedParent(this.itineraries, ownerId, id, null, session);
      const filter = { itineraryId: id, ownerId };
      const records: BookingLinkRecord[] = await this.links.find(filter).sort({ _id: 1 }).skip((page - 1) * childPageSize).limit(childPageSize).session(session).lean<BookingLinkRecord[]>().exec();
      const total: number = await this.links.countDocuments(filter).session(session).exec();
      return { items: await this.present(records, scope), page, pageSize: childPageSize, total };
    });
  }

  /** ITN-27: remove one link after explicit confirmation, under the parent guard; the booking itself is never touched. */
  async unlink(actor: Actor, itineraryId: string, linkId: string, confirmation: { readonly confirmed: boolean } | undefined): Promise<void> {
    assertTraveller(actor);
    assertDeletionConfirmed(confirmation, 'a booking link');
    const ownerId: Types.ObjectId = new Types.ObjectId(actor.id);
    const id: Types.ObjectId = new Types.ObjectId(itineraryId);
    await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<void> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const current: BookingLinkRecord | null = await this.links.findOne({ _id: new Types.ObjectId(linkId), itineraryId: id, ownerId }).session(session).lean<BookingLinkRecord>().exec();
      if (current === null) throw new ApiException(404, 'NOT_FOUND', 'Booking link not found');
      await guardOwnedParent(this.itineraries, ownerId, id, current.dayId, session);
      const deleted = await this.links.deleteOne({ _id: current._id }).session(session).exec();
      if (deleted.deletedCount !== 1) throw new ApiException(404, 'NOT_FOUND', 'Booking link not found');
    });
  }

  /** ITN-27/09: the linked bookings that count in the budget, as exact EGP amounts under their summary category. */
  async budgetEntries(itineraryId: Types.ObjectId, scope: TransactionScope): Promise<OriginalEntry[]> {
    const views: BookingLinkView[] = await this.allLinks(itineraryId, scope);
    return views.filter((view: BookingLinkView): boolean => view.countsInBudget)
      .map((view: BookingLinkView): OriginalEntry => ({ dayId: view.dayId, category: linkedBookingCategory(view.bookingKind), amount: view.amount, currency: view.currency }));
  }

  /** ITN-27/28: every link of an itinerary with current booking facts, in link order, inside the caller's transaction. */
  async allLinks(itineraryId: Types.ObjectId, scope: TransactionScope): Promise<BookingLinkView[]> {
    const session: ClientSession = transactionSession(this.connection, scope);
    const records: BookingLinkRecord[] = await this.links.find({ itineraryId }).sort({ _id: 1 }).session(session).lean<BookingLinkRecord[]>().exec();
    return this.present(records, scope);
  }

  private linkInTransaction(actor: Actor, itineraryId: Types.ObjectId, key: string, input: BookingLinkInput): Promise<BookingLinkView> {
    const ownerId: Types.ObjectId = new Types.ObjectId(actor.id);
    const fingerprint: string = childCreationFingerprint('BookingLink', { itineraryId: itineraryId.toHexString(), dayId: input.dayId, bookingKind: input.bookingKind, bookingId: input.bookingId });
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<BookingLinkView> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const now: Date = new Date();
      await readOwnedParent(this.itineraries, ownerId, itineraryId, null, session);
      const record: ChildCreationRecordRecord | null = await this.creationRecords.findOne({ ownerId, kind: 'BookingLink', idempotencyKey: key }).session(session).lean<ChildCreationRecordRecord>().exec();
      const existing: BookingLinkRecord | null = record === null ? null
        : await this.links.findOne({ _id: record.childId, itineraryId }).session(session).lean<BookingLinkRecord>().exec();
      const decision: ChildCreationDecision = decideChildCreation(
        record === null ? null : { fingerprint: record.fingerprint, expiresAt: record.expiresAt, childId: record.childId.toHexString() },
        fingerprint, existing !== null, now,
      );
      if (decision.kind === 'Conflict') throw new ApiException(409, 'STATE_CONFLICT', 'This Idempotency-Key was already used with different booking link details');
      if (decision.kind === 'Gone' || (decision.kind === 'ReturnExisting' && existing === null)) throw new ApiException(410, 'GONE', 'The booking link created with this Idempotency-Key was removed');
      if (decision.kind === 'ReturnExisting' && existing !== null) return toView(existing, await this.requireFacts(existing, scope));

      // 'Create': the booking must be the actor's own and paid, the day must exist, and the booking not yet linked here.
      const facts: LinkableBookingFacts | null = await this.bookings.readBooking(input.bookingKind, input.bookingId, scope);
      if (facts === null || facts.ownerId !== actor.id) throw bookingNotFound();
      if (!bookingCountsInBudget(facts.status)) throw new ApiException(409, 'BOOKING_NOT_LINKABLE', `Only a Confirmed or Completed booking can be linked; this booking is ${facts.status}`);
      const dayId: Types.ObjectId = new Types.ObjectId(input.dayId);
      await guardOwnedParent(this.itineraries, ownerId, itineraryId, dayId, session);
      const bookingId: Types.ObjectId = new Types.ObjectId(input.bookingId);
      if (await this.links.exists({ itineraryId, bookingKind: input.bookingKind, bookingId }).session(session).exec() !== null) throw alreadyLinked();
      if (record !== null) await this.creationRecords.deleteOne({ _id: record._id }).session(session).exec();
      const created = await new this.links({ itineraryId, dayId, ownerId, bookingKind: input.bookingKind, bookingId }).save({ session });
      await new this.creationRecords({ ownerId, kind: 'BookingLink', idempotencyKey: key, fingerprint, itineraryId, childId: created._id, expiresAt: creationRecordExpiry(now) }).save({ session });
      return toView(created.toObject<BookingLinkRecord>(), facts);
    });
  }

  /** One transaction session runs one operation at a time, so the owner reads happen in turn. */
  private async present(records: readonly BookingLinkRecord[], scope: TransactionScope): Promise<BookingLinkView[]> {
    const views: BookingLinkView[] = [];
    for (const record of records) views.push(toView(record, await this.requireFacts(record, scope)));
    return views;
  }

  /** A linked booking is never deleted by its owner domain; a missing one is a visible integrity failure, not a silent skip. */
  private async requireFacts(link: BookingLinkRecord, scope: TransactionScope): Promise<LinkableBookingFacts> {
    const facts: LinkableBookingFacts | null = await this.bookings.readBooking(link.bookingKind, link.bookingId.toHexString(), scope);
    if (facts === null) throw new Error(`Linked ${link.bookingKind} booking ${link.bookingId.toHexString()} is no longer known to its owner`);
    return facts;
  }
}
