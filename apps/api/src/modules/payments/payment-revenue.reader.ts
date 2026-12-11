import { Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, PipelineStage, Types } from 'mongoose';
import { transactionSession, type TransactionScope } from '../../database/transaction';
import type { BookingCashFact, PaymentRevenueReader, RevenuePeriod } from './payment.contracts';
import type { BookingKind, PaymentIntentAttemptRecord, RefundRecord } from './payment.types';

interface BookingSum {
  readonly _id: { readonly bookingKind: BookingKind; readonly bookingId: Types.ObjectId; readonly modificationId?: Types.ObjectId | null };
  readonly amountUsdMinor: number;
}

/** BON-01: sums leave Payments only as safe integer cents; a larger total is a data error, never a rounded value. */
function safeCents(value: number, what: string): number {
  if (!Number.isSafeInteger(value) || value < 0) throw new RangeError(`${what} is not a non-negative safe integer number of cents`);
  return value;
}

/** BON-01: the per-booking totals being collected inside one read; local to that read. */
interface FactDraft {
  readonly kind: BookingKind;
  readonly bookingId: string;
  readonly modificationId?: string;
  succeeded: number;
  refunded: number;
  paid: boolean;
}

function bookingKey(kind: BookingKind, bookingId: string, modificationId?: string): string {
  return `${kind}:${bookingId}:${modificationId ?? 'original'}`;
}

/**
 * BON-01: Payments' cash-basis read for administrator analytics. A payment counts in a period when its successful
 * provider attempt's verified `succeededAt` instant lies in [fromInclusive, toExclusive) and the payment is Succeeded
 * with that attempt; a refund counts when its status is Refunded and its `completedAt` lies in the period. Pending and
 * Failed refunds, unpaid payments and other attempts never count. The read writes nothing.
 *
 * Index note for the owner: the filters are `paymentIntentAttempts.succeededAt` and `refunds.status + completedAt`;
 * neither has an index today, so both stages scan their collections. This PR adds none (see the migration notes).
 */
@Injectable()
export class PaymentRevenueReaderService implements PaymentRevenueReader {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel('PaymentIntentAttempt') private readonly attempts: Model<PaymentIntentAttemptRecord>,
    @InjectModel('Refund') private readonly refunds: Model<RefundRecord>,
  ) {}

  async readBookingCashFacts(period: RevenuePeriod, scope: TransactionScope | null): Promise<readonly BookingCashFact[]> {
    if (!(period.fromInclusive < period.toExclusive)) throw new RangeError('A revenue period must end after it starts');
    const session: ClientSession | null = scope === null ? null : transactionSession(this.connection, scope);
    const paid: BookingSum[] = await this.attempts.aggregate<BookingSum>(succeededPaymentsPipeline(period)).session(session).exec();
    const refunded: BookingSum[] = await this.refunds.aggregate<BookingSum>(refundedPipeline(period)).session(session).exec();
    const facts: Map<string, FactDraft> = new Map();
    const entry = (row: BookingSum): FactDraft => {
      const bookingId: string = row._id.bookingId.toHexString();
      const modificationId: string | undefined = row._id.modificationId?.toHexString();
      const key: string = bookingKey(row._id.bookingKind, bookingId, modificationId);
      const existing: FactDraft = facts.get(key) ?? { kind: row._id.bookingKind, bookingId, ...(modificationId ? { modificationId } : {}), succeeded: 0, refunded: 0, paid: false };
      facts.set(key, existing);
      return existing;
    };
    for (const row of paid) {
      const fact: FactDraft = entry(row);
      fact.succeeded = safeCents(row.amountUsdMinor, 'A succeeded payment total');
      fact.paid = true;
    }
    for (const row of refunded) entry(row).refunded = safeCents(row.amountUsdMinor, 'A refunded total');
    return [...facts.values()]
      .sort((left: FactDraft, right: FactDraft): number => bookingKey(left.kind, left.bookingId, left.modificationId).localeCompare(bookingKey(right.kind, right.bookingId, right.modificationId)))
      .map((fact: FactDraft): BookingCashFact => ({ bookingKind: fact.kind, bookingId: fact.bookingId, ...(fact.modificationId ? { modificationId: fact.modificationId } : {}), succeededUsdMinor: fact.succeeded, refundedUsdMinor: fact.refunded, paymentSucceededInPeriod: fact.paid }));
  }
}

/** BON-01: one row per booking whose payment's successful attempt succeeded inside the period. */
function succeededPaymentsPipeline(period: RevenuePeriod): PipelineStage[] {
  return [
    { $match: { succeededAt: { $gte: period.fromInclusive, $lt: period.toExclusive } } },
    { $lookup: { from: 'payments', localField: 'paymentId', foreignField: '_id', as: 'payment' } },
    { $unwind: '$payment' },
    { $match: { 'payment.state': 'Succeeded', $expr: { $eq: ['$payment.successfulAttemptId', '$_id'] } } },
    { $group: { _id: { bookingKind: '$payment.bookingKind', bookingId: '$payment.bookingId', modificationId: { $ifNull: ['$payment.modificationId', null] } }, amountUsdMinor: { $sum: '$payment.amountUsdMinor' } } },
  ];
}

/** BON-01: refunded cents per booking for refunds completed inside the period. */
function refundedPipeline(period: RevenuePeriod): PipelineStage[] {
  return [
    { $match: { status: 'Refunded', completedAt: { $gte: period.fromInclusive, $lt: period.toExclusive } } },
    // A refund reverses its captured payment's attribution, not the airline of
    // the later refund-triggering modification.
    { $lookup: { from: 'payments', localField: 'paymentId', foreignField: '_id', as: 'payment' } },
    { $unwind: '$payment' },
    { $match: { 'payment.state': 'Succeeded', $expr: { $and: [
      { $eq: ['$payment.bookingKind', '$bookingKind'] }, { $eq: ['$payment.bookingId', '$bookingId'] },
      { $eq: ['$payment.successfulAttemptId', '$paymentIntentAttemptId'] },
    ] } } },
    { $group: { _id: { bookingKind: '$bookingKind', bookingId: '$bookingId', modificationId: { $ifNull: ['$payment.modificationId', null] } }, amountUsdMinor: { $sum: '$amountUsdMinor' } } },
  ];
}
