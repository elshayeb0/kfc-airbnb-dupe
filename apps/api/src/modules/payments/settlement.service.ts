import { PLATFORM_CURRENCY } from '../../platform/money';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { randomUUID } from 'node:crypto';
import { ClientSession, Connection, Error as MongooseError, Model, Types } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import { AccountsService } from '../accounts/accounts.service';
import type { NotificationWriter } from '../shared/shared.contracts';
import { BookingConfirmationResult, BookingNotConfirmableReason, HoldExpiryResult, PAYMENT_BOOKING_SOURCE, PaymentBookingFacts, PaymentBookingSource } from './payment-booking-source';
import { PAYMENT_NOTIFICATION_WRITER } from './payment-notifications';
import { modificationPaymentIdentity } from './modification-payment-identity';
import { MODIFICATION_NEVER_SUBMITTED } from './modification-recovery.rules';
import { summarizeRefundRows } from './refund-summary.rules';
import { mayResendProviderKey } from './payment-rules';
import type {
  AuthorizedFinancialRead, BookingRefundReader, BookingRefundSummary, RefundOperations, RefundOwnerReadRequest, RefundRead, RefundStatusRead, SucceededBookingPayment, SucceededBookingPaymentRequest, TrustedRefundInstruction,
} from './payment.contracts';
import type {
  HoldInvalidationCause, PaymentIntentAttemptRecord, PaymentRecord, PendingPaymentActionRecord, RefundRecord, RefundStatus, StripeEventReceiptRecord,
} from './payment.types';
import { PAYMENT_CLOCK, PaymentClock } from './payments.service';
import { RetryPolicy, runWithBoundedRetry } from '../../platform/provider-retry';
import { PAYMENT_PROVIDER_RETRY_POLICY } from './provider-retry';
import {
  checkRefundInstruction, compensationReason, isTimelySuccess, MAX_RECOVERY_ATTEMPTS, nextRecoveryAttemptAt, notConfirmableContractViolation, refundStatusFromProvider, stripeEventCategory,
} from './settlement-rules';
import type { VerifiedStripeEvent } from './stripe-event';
import {
  isRecoverableStripeFailure, ProviderPaymentIntent, ProviderRefund, STRIPE_PAYMENT_GATEWAY, StripeGatewayError, StripePaymentGateway, stripeRetryAfter,
} from './stripe-gateway';

type Stored<Record> = Record & { readonly _id: Types.ObjectId; readonly updatedAt: Date };
type RefundStatusRecord = Pick<Stored<RefundRecord>, '_id' | 'bookingKind' | 'bookingId' | 'amountMinor' | 'status' | 'updatedAt'>;
type Lease<Record> = { readonly token: string; readonly record: Stored<Record> };
export type ReceiptOutcome = 'Processed' | 'Failed' | 'Skipped' | 'Ignored';
export type RecoveryCounts = { readonly receipts: number; readonly refunds: number; readonly holdExpiries: number; readonly expiredIntents: number };

/** Longer than the worst-case bounded processing of one receipt or refund (several 10 s provider calls with retries). */
const leaseMilliseconds: number = 300_000;
/** Expiry scans at most this many pages of open intents per recovery pass (pageSize x pages attempts). */
const MAX_EXPIRY_PAGES_PER_PASS: number = 40;
const objectIdPattern: RegExp = /^[0-9a-f]{24}$/i;

/** A provider/database disagreement that retries cannot fix; it is recorded for reconciliation, never auto-resolved. */
export class SettlementIntegrityError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'SettlementIntegrityError';
  }
}

function cancelIntentKey(attemptId: Types.ObjectId): string {
  return `cancel-intent:${attemptId.toHexString()}`;
}
/** An outcome that must be reconciled (handoff rule 2, docs/BACKEND.md): never retried or resent with a new key. */
export class ProviderReconciliationError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'ProviderReconciliationError';
  }
}

function parseObjectId(value: string): Types.ObjectId | null {
  return objectIdPattern.test(value) ? new Types.ObjectId(value) : null;
}
function isDuplicateKey(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}
/** Safe error identifier for receipts/actions/logs; never a message that could carry provider payloads. */
function errorCode(error: unknown): string {
  if (error instanceof SettlementIntegrityError) return `integrity:${error.code}`;
  if (error instanceof ProviderReconciliationError) return error.code;
  if (error instanceof StripeGatewayError) return error.code;
  if (error instanceof ApiException) {
    const body: string | object = error.getResponse();
    return typeof body === 'object' && 'code' in body && typeof body.code === 'string' ? body.code : `HTTP_${error.getStatus()}`;
  }
  return error instanceof Error ? error.name : 'UnknownError';
}
function isRetryable(error: unknown): boolean {
  if (error instanceof SettlementIntegrityError || error instanceof ProviderReconciliationError) return false;
  if (error instanceof StripeGatewayError) return error.recoverable;
  return true;
}
const nullablePolicyIntegerPaths: readonly string[] = ['policyBasis.policyVersion', 'policyBasis.remainingDays'];

/**
 * WORKAROUND, refunds only (foundation bug reported for Ziad's review): the reviewed schema declares
 * policyBasis.policyVersion/remainingDays as nullable (`default: null`) and the MongoDB validator accepts
 * null, but Mongoose also runs their Number.isSafeInteger validator on null and rejects it. Changing that
 * validator would alter the generated collection validator (it drops `multipleOf: 1`), so instead this
 * runs full Mongoose validation and tolerates exactly one error kind: null at those two paths. Any other
 * error, including a non-null invalid value there, still rejects. The MongoDB validator remains the backstop.
 */
async function validateRefundTolerantOfNullPolicyIntegers(refund: { validate(): Promise<void> }): Promise<void> {
  try {
    await refund.validate();
  } catch (error: unknown) {
    if (!(error instanceof MongooseError.ValidationError)) throw error;
    const unexpected: boolean = Object.entries(error.errors).some(([path, failure]: [string, MongooseError.ValidatorError | MongooseError.CastError]): boolean =>
      !(nullablePolicyIntegerPaths.includes(path) && failure.value === null));
    if (unexpected) throw error;
  }
}
function toRefundRead(refund: Stored<RefundRecord>): RefundRead {
  return {
    refundId: refund._id.toHexString(), bookingKind: refund.bookingKind, bookingId: refund.bookingId.toHexString(), amountMinor: refund.amountMinor,
    currency: PLATFORM_CURRENCY, status: refund.status, reason: refund.reason, invalidationCause: refund.invalidationCause, providerStatusVerifiedAt: refund.providerStatusVerifiedAt,
  };
}
function toRefundStatusRead(refund: RefundStatusRecord): RefundStatusRead {
  return {
    id: refund._id.toHexString(), bookingKind: refund.bookingKind, bookingId: refund.bookingId.toHexString(),
    amountMinor: refund.amountMinor, currency: PLATFORM_CURRENCY, status: refund.status, updatedAt: refund.updatedAt,
  };
}

function sameInstruction(refund: Stored<RefundRecord>, instruction: TrustedRefundInstruction): boolean {
  return refund.amountMinor === instruction.amountMinor && refund.reason === instruction.reason && refund.invalidationCause === instruction.invalidationCause
    && refund.policyBasis.refundPercentage === instruction.policyBasis.refundPercentage && refund.paymentIntentAttemptId.toHexString() === instruction.paymentIntentAttemptId;
}

/**
 * PAY-01/03, GEN-11 (PAY-SETTLE): signed-webhook settlement, expiry cancellation and refund recovery.
 *
 * - Every signed event is stored as a durable receipt before it is acknowledged; the event id deduplicates
 *   deliveries and a fenced lease makes processing single-flight across processes and crash-recoverable.
 * - The event body is never trusted: the PaymentIntent/Refund is re-verified with Stripe before any effect.
 * - A booking is confirmed only from a signed `payment_intent.succeeded` event whose verified intent is
 *   `succeeded`, whose signed time is strictly before the original hold deadline, and whose booking owner
 *   confirms the claims are still held. Otherwise the captured charge is refunded in full exactly once.
 * - Refund status follows the verified provider result; final outcomes append a required notification in
 *   the same transaction, and a distinct verified correction appends a distinct notification.
 * - Provider calls never run inside a database transaction and always reuse their stored idempotency key.
 */
@Injectable()
export class PaymentSettlementService implements RefundOperations, BookingRefundReader {
  private readonly logger: Logger = new Logger(PaymentSettlementService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel('Payment') private readonly payments: Model<PaymentRecord>,
    @InjectModel('PaymentIntentAttempt') private readonly attempts: Model<PaymentIntentAttemptRecord>,
    @InjectModel('Refund') private readonly refunds: Model<RefundRecord>,
    @InjectModel('StripeEventReceipt') private readonly receipts: Model<StripeEventReceiptRecord>,
    @InjectModel('PendingPaymentAction') private readonly actions: Model<PendingPaymentActionRecord>,
    @Inject(PAYMENT_BOOKING_SOURCE) private readonly bookings: PaymentBookingSource,
    @Inject(STRIPE_PAYMENT_GATEWAY) private readonly stripe: StripePaymentGateway,
    @Inject(PAYMENT_NOTIFICATION_WRITER) private readonly notifications: NotificationWriter,
    @Inject(PAYMENT_CLOCK) private readonly clock: PaymentClock,
    @Inject(PAYMENT_PROVIDER_RETRY_POLICY) private readonly retryPolicy: RetryPolicy,
    private readonly accounts: AccountsService,
  ) {}

  /**
   * PAY-01: synchronous variant (store, then process in the caller's flow) for tools and tests; the webhook
   * controller uses storeStripeEvent + background processDelivery instead. Processing failures stay on the
   * receipt for bounded retry; only a failed durable insert throws.
   */
  async acceptStripeEvent(event: VerifiedStripeEvent, correlationId: string): Promise<{ received: true; outcome: ReceiptOutcome }> {
    if (await this.storeStripeEvent(event, correlationId) === 'Ignored') return { received: true, outcome: 'Ignored' };
    return { received: true, outcome: await this.processDelivery(event.id, correlationId) };
  }

  /**
   * PAY-01: durably store a signature-verified event (the acknowledgement point). The webhook then answers
   * immediately and runs processDelivery in the background; an interrupted run is recovered by the worker.
   * Throws 503 only when durable storage fails, so Stripe redelivers.
   */
  async storeStripeEvent(event: VerifiedStripeEvent, correlationId: string): Promise<'Stored' | 'Duplicate' | 'Ignored'> {
    const receivedAt: Date = this.clock.now();
    let stored: 'Stored' | 'Duplicate' = 'Stored';
    try {
      // PAY-01/04: this deployment is Stripe test mode only. A live-mode event is kept as a durable receipt,
      // already Processed with no effect, so neither the webhook nor the recovery worker ever applies it.
      await this.receipts.create([{
        stripeEventId: event.id, eventType: event.type, providerObjectId: event.objectId, providerEventOccurredAt: event.createdAt, receivedAt,
        processedAt: event.livemode ? receivedAt : null, state: event.livemode ? 'Processed' : 'Received', attemptCount: 0, nextAttemptAt: null,
        leaseToken: null, leaseUntil: null, leaseGeneration: 0, lastErrorCode: event.livemode ? 'livemode_event_ignored' : null, correlationId,
      }]);
    } catch (error: unknown) {
      if (!isDuplicateKey(error)) {
        this.logger.error({ event: 'stripe_receipt_unavailable', correlationId, stripeEventId: event.id, code: errorCode(error) });
        throw new ApiException(503, 'STRIPE_WEBHOOK_UNAVAILABLE', 'The event could not be stored durably; Stripe will redeliver it');
      }
      stored = 'Duplicate';
    }
    if (event.livemode) {
      this.logger.warn({ event: 'stripe_livemode_event_ignored', correlationId, stripeEventId: event.id });
      return 'Ignored';
    }
    return stored;
  }

  /**
   * Webhook (re)delivery processing. Besides retryable receipts, a signed redelivery may reclaim a receipt that
   * exhausted its bounded retries for a transient reason; integrity failures stay for manual reconciliation.
   */
  processDelivery(stripeEventId: string, correlationId: string): Promise<ReceiptOutcome> {
    return this.claimAndProcess(stripeEventId, correlationId, [{ state: 'Failed', nextAttemptAt: null, lastErrorCode: { $not: /^integrity:/ } }]);
  }

  /** Worker processing of one receipt under a fenced lease: new, retryable or lease-expired receipts only. */
  processReceipt(stripeEventId: string, correlationId: string): Promise<ReceiptOutcome> {
    return this.claimAndProcess(stripeEventId, correlationId, []);
  }

  private async claimAndProcess(stripeEventId: string, correlationId: string, extraClaimable: readonly Record<string, unknown>[]): Promise<ReceiptOutcome> {
    const now: Date = this.clock.now();
    const token: string = randomUUID();
    const claimed: Stored<StripeEventReceiptRecord> | null = await this.receipts.findOneAndUpdate(
      { stripeEventId, $or: [{ state: 'Received' }, { state: 'Failed', nextAttemptAt: { $ne: null } }, { state: 'Processing', leaseUntil: { $lt: now } }, ...extraClaimable] },
      { $set: { state: 'Processing', leaseToken: token, leaseUntil: new Date(now.getTime() + leaseMilliseconds) }, $inc: { leaseGeneration: 1, attemptCount: 1 } },
      { new: true }).lean<Stored<StripeEventReceiptRecord>>().exec();
    if (claimed === null) return 'Skipped';
    const lease: Lease<StripeEventReceiptRecord> = { token, record: claimed };
    try {
      await this.handleReceipt(lease.record, correlationId);
      await this.receipts.updateOne({ stripeEventId, leaseToken: token },
        { $set: { state: 'Processed', processedAt: this.clock.now(), nextAttemptAt: null, leaseToken: null, leaseUntil: null, lastErrorCode: null } }).exec();
      return 'Processed';
    } catch (error: unknown) {
      const exhausted: boolean = !isRetryable(error) || lease.record.attemptCount >= MAX_RECOVERY_ATTEMPTS;
      await this.receipts.updateOne({ stripeEventId, leaseToken: token }, { $set: {
        state: 'Failed', nextAttemptAt: exhausted ? null : nextRecoveryAttemptAt(this.clock.now(), lease.record.attemptCount),
        leaseToken: null, leaseUntil: null, lastErrorCode: errorCode(error),
      } }).exec();
      this.logger.warn({ event: exhausted ? 'stripe_receipt_needs_reconciliation' : 'stripe_receipt_retry_scheduled', correlationId, stripeEventId, attempt: lease.record.attemptCount, code: errorCode(error) });
      return 'Failed';
    }
  }

  /** Worker entry: due receipt retries, due refund actions and expired-hold intent cancellation, each bounded. */
  async runRecovery(limit: number): Promise<RecoveryCounts> {
    const correlationId: string = `recovery-${randomUUID()}`;
    const now: Date = this.clock.now();
    const dueReceipts = await this.receipts.find({ $or: [{ state: 'Received' }, { state: 'Failed', nextAttemptAt: { $ne: null, $lte: now } }, { state: 'Processing', leaseUntil: { $lt: now } }] })
      .sort({ _id: 1 }).limit(limit).select({ stripeEventId: 1 }).lean<{ stripeEventId: string }[]>().exec();
    for (const receipt of dueReceipts) await this.processReceipt(receipt.stripeEventId, correlationId);
    const dueRefunds = await this.actions.find({ kind: 'IssueRefund', $or: [{ state: 'Pending', $or: [{ nextAttemptAt: null }, { nextAttemptAt: { $lte: now } }] }, { state: 'Processing', leaseUntil: { $lt: now } }] })
      .sort({ _id: 1 }).limit(limit).select({ refundId: 1 }).lean<{ refundId: Types.ObjectId }[]>().exec();
    for (const action of dueRefunds) await this.processRefund(action.refundId.toHexString(), correlationId);
    const holdExpiries: number = await this.resumeHoldExpiries(limit, correlationId);
    const retired: number = await this.retireExpiredUnsubmittedModifications(limit, correlationId);
    const expiredIntents: number = retired + await this.cancelExpiredIntents(limit, correlationId);
    return { receipts: dueReceipts.length, refunds: dueRefunds.length, holdExpiries, expiredIntents };
  }

  /**
   * Expired, unlinked additional payments with no recorded submission may be
   * retired without Stripe. A lost response is NOT proof of non-submission.
   * Fencing the CreateIntent action and releasing the owner's claim are atomic.
   */
  private async retireExpiredUnsubmittedModifications(limit: number, correlationId: string): Promise<number> {
    const owner = this.bookings.modificationPayments;
    if (!owner || !Number.isSafeInteger(limit) || limit < 1) return 0;
    const now: Date = this.clock.now();
    const due: { _id: Types.ObjectId }[] = await this.actions.aggregate<{ _id: Types.ObjectId }>([
      { $match: { kind: 'CreateIntent', state: 'Pending', reconciliationRequired: false } },
      { $sort: { _id: 1 } },
      { $lookup: { from: this.payments.collection.collectionName, localField: 'paymentId', foreignField: '_id', as: 'payment',
        pipeline: [{ $match: { modificationId: { $type: 'objectId' }, state: 'Pending', 'modificationTerms.deadline': { $lte: now } } }] } },
      { $match: { 'payment.0': { $exists: true } } },
      { $lookup: { from: this.attempts.collection.collectionName, localField: 'paymentIntentAttemptId', foreignField: '_id', as: 'attempt',
        pipeline: [{ $match: { stripePaymentIntentId: null, stripeStatus: null, succeededAt: null, cancelledAt: null } }] } },
      { $match: { 'attempt.0': { $exists: true } } },
      { $limit: limit }, { $project: { _id: 1 } },
    ]).exec();
    let retired: number = 0;
    for (const candidate of due) {
      try {
        const result: boolean = await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<boolean> => {
          const session: ClientSession = transactionSession(this.connection, scope);
          const action: Stored<PendingPaymentActionRecord> | null = await this.actions.findOne({ _id: candidate._id, kind: 'CreateIntent', state: 'Pending', reconciliationRequired: false }).session(session).lean<Stored<PendingPaymentActionRecord>>().exec();
          if (!action) return false;
          const payment: Stored<PaymentRecord> | null = await this.payments.findById(action.paymentId).session(session).lean<Stored<PaymentRecord>>().exec();
          const attempt: Stored<PaymentIntentAttemptRecord> | null = await this.attempts.findById(action.paymentIntentAttemptId).session(session).lean<Stored<PaymentIntentAttemptRecord>>().exec();
          if (!payment?.modificationId || payment.state !== 'Pending' || payment.successfulAttemptId !== null ||
              !payment.activeAttemptId?.equals(action.paymentIntentAttemptId) || !attempt || !attempt.paymentId.equals(payment._id) ||
              attempt.providerCreateKey !== action.operationKey || attempt.stripePaymentIntentId !== null || attempt.stripeStatus !== null ||
              attempt.succeededAt !== null || attempt.cancelledAt !== null) return false;
          const identity = modificationPaymentIdentity(payment);
          if (this.clock.now() < identity.deadline) return false;
          if (action.firstSubmittedAt !== null) {
            // A provider request may exist despite the missing intent id. Never
            // retire it or reuse its key automatically after the deadline.
            await this.actions.updateOne({ _id: action._id, state: 'Pending', reconciliationRequired: false },
              { $set: { reconciliationRequired: true, lastErrorCode: 'expired_modification_submission_uncertain' } }, { session }).exec();
            return false;
          }
          const fenced = await this.actions.updateOne({ _id: action._id, state: 'Pending', firstSubmittedAt: null, reconciliationRequired: false },
            { $set: { state: 'Failed', nextAttemptAt: null, lastErrorCode: MODIFICATION_NEVER_SUBMITTED, lastAttemptAt: this.clock.now() } }, { session }).exec();
          if (fenced.matchedCount !== 1) return false;
          const guarded = await this.payments.updateOne({ _id: payment._id, revision: payment.revision, state: 'Pending' },
            { $inc: { revision: 1 } }, { session }).exec();
          if (guarded.matchedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'Adjustment changed during recovery');
          const expiry: HoldExpiryResult = await owner.expireUnsubmittedIntent(identity, scope);
          if (expiry.outcome === 'NotYetDue') throw new ApiException(409, 'STATE_CONFLICT', 'Owner deadline has not elapsed');
          return true;
        });
        if (result) retired++;
      } catch (error: unknown) {
        this.logger.warn({ event: 'modification_unsubmitted_recovery_failed', correlationId, actionId: candidate._id.toHexString(), code: errorCode(error) });
      }
    }
    return retired;
  }

  /**
   * PAY-03 (Ziad's 19 Nov decision; called by the booking owner's authorized cancellation inside its transaction):
   * the booking's succeeded payment, with only the identities `requestRefund` needs. Payment and attempt ids stay
   * owned by Payments, so booking records never store them. Returns null when the booking has no succeeded payment
   * (no payment, still pending, or an unparsable id). It authorizes nothing: `requestRefund` rechecks every rule.
   */
  async findSucceededBookingPayment(request: SucceededBookingPaymentRequest, scope: TransactionScope): Promise<SucceededBookingPayment | null> {
    const bookingId: Types.ObjectId | null = parseObjectId(request.bookingId);
    if (bookingId === null) return null;
    const session: ClientSession = transactionSession(this.connection, scope);
    const payment: Stored<PaymentRecord> | null = await this.payments.findOne({ bookingKind: request.bookingKind, bookingId, modificationId: null }).session(session).lean<Stored<PaymentRecord>>().exec();
    if (payment === null || payment.state !== 'Succeeded' || payment.successfulAttemptId === null) return null;
    await this.assertLegacyFinancialScope(payment, session);
    return {
      paymentId: payment._id.toHexString(), paymentIntentAttemptId: payment.successfulAttemptId.toHexString(), payerId: payment.payerId.toHexString(),
      amountMinor: payment.amountMinor, currency: PLATFORM_CURRENCY,
    };
  }

  /**
   * PAY-03 (called by Flights/Hotels cancellation inside their transaction): create the one logical refund for
   * a succeeded payment from frozen cancellation facts. Same instruction returns the same refund; a different
   * instruction conflicts. The Stripe call happens after commit, through the recovery worker.
   */
  async requestRefund(instruction: TrustedRefundInstruction, scope: TransactionScope): Promise<RefundRead> {
    const session: ClientSession = transactionSession(this.connection, scope);
    const paymentId: Types.ObjectId | null = parseObjectId(instruction.paymentId);
    if (paymentId === null) throw new ApiException(404, 'NOT_FOUND', 'Payment not found');
    const payment: Stored<PaymentRecord> | null = await this.payments.findById(paymentId).session(session).lean<Stored<PaymentRecord>>().exec();
    if (payment === null) throw new ApiException(404, 'NOT_FOUND', 'Payment not found');
    if (payment.state !== 'Succeeded' || payment.successfulAttemptId?.toHexString() !== instruction.paymentIntentAttemptId
      || payment.bookingKind !== instruction.bookingKind || payment.bookingId.toHexString() !== instruction.bookingId || payment.payerId.toHexString() !== instruction.recipientId) {
      throw new ApiException(409, 'STATE_CONFLICT', 'Only the succeeded payment of this booking can be refunded to its payer');
    }
    await this.assertLegacyFinancialScope(payment, session);
    // Coordinate any legacy cancellation refund with the adjustment funding transaction.
    const guarded = await this.payments.updateOne({ _id: payment._id, revision: payment.revision, state: 'Succeeded' }, { $inc: { revision: 1 } }, { session }).exec();
    if (guarded.matchedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'Payment changed during refund planning; retry');
    const check = checkRefundInstruction(instruction, payment.amountMinor);
    if (!check.valid) throw new ApiException(409, 'STATE_CONFLICT', check.reason);
    const existing: Stored<RefundRecord> | null = await this.refunds.findOne({ paymentId, modificationId: null }).session(session).lean<Stored<RefundRecord>>().exec();
    if (existing !== null) {
      if (sameInstruction(existing, instruction)) return toRefundRead(existing);
      throw new ApiException(409, 'STATE_CONFLICT', 'A different refund already exists for this payment; reconciliation is required');
    }
    const refund: Stored<RefundRecord> = await this.insertRefund(payment, instruction.reason, instruction.invalidationCause, instruction.amountMinor, instruction.policyBasis, session);
    return toRefundRead(refund);
  }

  /** PAY-03: refund status for the booking details of its recipient; null for missing or foreign bookings. */
  async readRefund(request: AuthorizedFinancialRead): Promise<RefundStatusRead | null> {
    const actorId: Types.ObjectId | null = parseObjectId(request.actorId);
    const bookingId: Types.ObjectId | null = parseObjectId(request.bookingId);
    if (actorId === null || bookingId === null) return null;
    const rows: Stored<RefundRecord>[] = await this.refunds.find({ bookingKind: request.bookingKind, bookingId, recipientId: actorId, modificationId: null }).limit(2).lean<Stored<RefundRecord>[]>().exec();
    // This legacy field must never represent several distinct provider refunds.
    return rows.length === 1 && rows[0] ? toRefundStatusRead(rows[0]) : null;
  }

  /** Owner-only, all obligations, including fare differences and compensation. */
  async readBookingRefundSummary(request: AuthorizedFinancialRead): Promise<BookingRefundSummary | null> {
    const actorId: Types.ObjectId | null = parseObjectId(request.actorId);
    const bookingId: Types.ObjectId | null = parseObjectId(request.bookingId);
    if (actorId === null || bookingId === null) return null;
    const rows: Stored<RefundRecord>[] = await this.refunds.find({ bookingKind: request.bookingKind, bookingId, recipientId: actorId }).lean<Stored<RefundRecord>[]>().exec();
    // Preserve the original contract for a single ordinary refund.
    if (rows.length === 1 && !rows[0]?.modificationId) return null;
    return summarizeRefundRows(rows.map(toRefundStatusRead));
  }

  /** ITN-27/PAY-03: verified refunded cents for this payer's booking; pending/failed refunds leave the cost outstanding. */
  async readRefundedBookingAmount(request: AuthorizedFinancialRead, scope: TransactionScope): Promise<number> {
    const actorId: Types.ObjectId | null = parseObjectId(request.actorId);
    const bookingId: Types.ObjectId | null = parseObjectId(request.bookingId);
    if (actorId === null || bookingId === null) throw new ApiException(400, 'HTTP_400', 'Refund lookup requires valid payer and booking IDs');
    const session: ClientSession = transactionSession(this.connection, scope);
    const refunds: RefundStatusRecord[] = await this.refunds.find({ bookingKind: request.bookingKind, bookingId, recipientId: actorId, status: 'Refunded',
      // The current booking total already incorporates fare differences. Do not subtract them or unapplied-capture compensation again.
      reason: { $nin: ['FlightFareDifference', 'UnappliedFlightModification'] } })
      .select('_id bookingKind bookingId amountMinor status updatedAt').session(session).lean<RefundStatusRecord[]>().exec();
    return refunds.reduce((total: number, refund: RefundStatusRecord): number => {
      const next: number = total + refund.amountMinor;
      if (!Number.isSafeInteger(next) || next < 0) throw new RangeError('Refunded booking amount exceeds safe integer cents');
      return next;
    }, 0);
  }

  /** ACC-17/PAY-03: current refund states for the administrator's selected booking page. */
  async listAdminBookingRefunds(
    actorId: string, bookings: readonly Readonly<SucceededBookingPaymentRequest>[], scope: TransactionScope,
  ): Promise<readonly RefundStatusRead[]> {
    await this.accounts.requireAdministrator(actorId, scope);
    const session: ClientSession = transactionSession(this.connection, scope);
    if (bookings.length === 0) return [];
    if (bookings.length > 10) throw new ApiException(400, 'HTTP_400', 'Expected at most ten bookings for refund lookup');
    const matchedBookings: { bookingKind: RefundRecord['bookingKind']; bookingId: Types.ObjectId }[] = bookings.map((booking) => {
      const bookingId: Types.ObjectId | null = parseObjectId(booking.bookingId);
      if (bookingId === null || (booking.bookingKind !== 'Flight' && booking.bookingKind !== 'Hotel')) {
        throw new ApiException(400, 'HTTP_400', 'Refund lookup requires valid booking kind and ID');
      }
      return { bookingKind: booking.bookingKind, bookingId };
    });
    const refunds: RefundStatusRecord[] = await this.refunds.find({ $or: matchedBookings })
      .select('_id bookingKind bookingId amountMinor status updatedAt').session(session).lean<RefundStatusRecord[]>().exec();
    return refunds.map(toRefundStatusRead);
  }

  /** PAY-03: GET /refunds/:id for its recipient only. */
  async readRefundForOwner(request: RefundOwnerReadRequest): Promise<RefundStatusRead | null> {
    const actorId: Types.ObjectId | null = parseObjectId(request.actorId);
    const refundId: Types.ObjectId | null = parseObjectId(request.refundId);
    if (actorId === null || refundId === null) return null;
    const refund: Stored<RefundRecord> | null = await this.refunds.findOne({ _id: refundId, recipientId: actorId }).lean<Stored<RefundRecord>>().exec();
    if (refund === null) return null;
    return toRefundStatusRead(refund);
  }

  /** Issue or reconcile one refund with Stripe under a fenced action lease; bounded retries keep Pending visible. */
  async processRefund(refundIdHex: string, correlationId: string): Promise<void> {
    const refundId: Types.ObjectId | null = parseObjectId(refundIdHex);
    if (refundId === null) return;
    const now: Date = this.clock.now();
    const token: string = randomUUID();
    const action: Stored<PendingPaymentActionRecord> | null = await this.actions.findOneAndUpdate(
      { kind: 'IssueRefund', refundId, $or: [{ state: 'Pending', $or: [{ nextAttemptAt: null }, { nextAttemptAt: { $lte: now } }] }, { state: 'Processing', leaseUntil: { $lt: now } }] },
      { $set: { state: 'Processing', leaseToken: token, leaseUntil: new Date(now.getTime() + leaseMilliseconds), lastAttemptAt: now }, $inc: { leaseGeneration: 1, attemptCount: 1 } },
      { new: true }).lean<Stored<PendingPaymentActionRecord>>().exec();
    if (action === null) return;
    try {
      const refund: Stored<RefundRecord> = await this.requireRefund(refundId);
      await this.assertFareRefundAuthorized(refund);
      const intentId: string = await this.successfulIntentId(refund);
      if (refund.stripeRefundId === null && !(await this.beginProviderSubmission(action._id))) {
        throw new ProviderReconciliationError('provider_key_retention_elapsed', 'The stored refund idempotency key is past its safe resend window; reconcile the refund instead of resending');
      }
      const provider: ProviderRefund = refund.stripeRefundId === null
        ? await this.provider((): Promise<ProviderRefund> => this.stripe.createRefund({
          idempotencyKey: refund.operationKey, paymentIntentId: intentId, amountMinor: refund.amountMinor, currency: PLATFORM_CURRENCY,
          metadata: { refundId: refund._id.toHexString(), paymentId: refund.paymentId.toHexString(), bookingKind: refund.bookingKind, bookingId: refund.bookingId.toHexString() },
        }), correlationId, refund._id.toHexString())
        : await this.provider((): Promise<ProviderRefund> => this.stripe.retrieveRefund(refund.stripeRefundId ?? ''), correlationId, refund._id.toHexString());
      const status: RefundStatus = await this.recordRefundOutcome(refund, intentId, provider, correlationId);
      const final: boolean = status !== 'Pending';
      const exhausted: boolean = !final && action.attemptCount >= MAX_RECOVERY_ATTEMPTS;
      await this.actions.updateOne({ _id: action._id, leaseToken: token }, { $set: {
        state: final ? 'Succeeded' : exhausted ? 'Failed' : 'Pending', nextAttemptAt: final || exhausted ? null : nextRecoveryAttemptAt(this.clock.now(), action.attemptCount),
        leaseToken: null, leaseUntil: null, lastErrorCode: null, reconciliationRequired: exhausted,
      } }).exec();
      if (exhausted) this.logger.warn({ event: 'refund_pending_needs_reconciliation', correlationId, refundId: refundIdHex });
    } catch (error: unknown) {
      const exhausted: boolean = !isRetryable(error) || action.attemptCount >= MAX_RECOVERY_ATTEMPTS;
      await this.actions.updateOne({ _id: action._id, leaseToken: token }, { $set: {
        state: exhausted ? 'Failed' : 'Pending', nextAttemptAt: exhausted ? null : nextRecoveryAttemptAt(this.clock.now(), action.attemptCount),
        leaseToken: null, leaseUntil: null, lastErrorCode: errorCode(error), reconciliationRequired: exhausted,
      } }).exec();
      this.logger.warn({ event: exhausted ? 'refund_action_needs_reconciliation' : 'refund_action_retry_scheduled', correlationId, refundId: refundIdHex, attempt: action.attemptCount, code: errorCode(error) });
    }
  }

  /**
   * PAY-01: after the original deadline, ask the booking owner to expire the hold (releasing inventory once)
   * and cancel the still-open intent with Stripe. A charge that succeeded meanwhile is left to its signed
   * success event, which compensates it in full.
   */
  async cancelExpiredIntents(pageSize: number, correlationId: string): Promise<number> {
    let cancelled: number = 0;
    let after: Types.ObjectId | null = null;
    // Page through every open intent (bounded per pass) so not-yet-due holds can never starve expired ones.
    for (let page: number = 0; page < MAX_EXPIRY_PAGES_PER_PASS; page += 1) {
      const open: Stored<PaymentIntentAttemptRecord>[] = await this.attempts.find({
        stripePaymentIntentId: { $ne: null }, stripeStatus: { $nin: ['canceled', 'succeeded'] }, ...(after === null ? {} : { _id: { $gt: after } }),
      }).sort({ _id: 1 }).limit(pageSize).lean<Stored<PaymentIntentAttemptRecord>[]>().exec();
      // Attempts whose cancellation Stripe refused are flagged for reconciliation and not rescanned every pass.
      const flagged: Set<string> = new Set((await this.actions.find({ operationKey: { $in: open.map((attempt: Stored<PaymentIntentAttemptRecord>): string => cancelIntentKey(attempt._id)) }, state: 'Failed' })
        .select({ paymentIntentAttemptId: 1 }).lean<{ paymentIntentAttemptId: Types.ObjectId }[]>().exec()).map((action: { paymentIntentAttemptId: Types.ObjectId }): string => action.paymentIntentAttemptId.toHexString()));
      for (const attempt of open.filter((candidate: Stored<PaymentIntentAttemptRecord>): boolean => !flagged.has(candidate._id.toHexString()))) {
        try {
          if (await this.cancelIfExpired(attempt, correlationId)) cancelled += 1;
        } catch (error: unknown) {
          this.logger.warn({ event: 'intent_expiry_retry_scheduled', correlationId, paymentIntentAttemptId: attempt._id.toHexString(), code: errorCode(error) });
        }
      }
      const last: Stored<PaymentIntentAttemptRecord> | undefined = open.at(-1);
      if (last === undefined || open.length < pageSize) break;
      after = last._id;
    }
    return cancelled;
  }

  /**
   * Order matters: (1) read-only due check; (2) cancel the intent with Stripe first; (3) only after a verified
   * cancellation ask the booking owner to expire the hold. A charge Stripe will not cancel (already succeeded
   * or processing) never triggers hold expiry here: the action is flagged for reconciliation, the attempt is
   * skipped by later passes, and the signed success event settles (or compensates) it. Step 3 is durable: the
   * CancelIntent action stays Pending until the owner has answered, so a failure or a stopped process is
   * resumed by `resumeHoldExpiries` without another Stripe call.
   */
  private async cancelIfExpired(attempt: Stored<PaymentIntentAttemptRecord>, correlationId: string): Promise<boolean> {
    const intentId: string | null = attempt.stripePaymentIntentId;
    if (intentId === null) return false;
    const operationKey: string = cancelIntentKey(attempt._id);
    const payment: Stored<PaymentRecord> | null = await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<Stored<PaymentRecord> | null> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const current: Stored<PaymentRecord> | null = await this.payments.findById(attempt.paymentId).session(session).lean<Stored<PaymentRecord>>().exec();
      if (current === null || current.state === 'Succeeded' || !current.activeAttemptId?.equals(attempt._id)) return null;
      if (current.modificationId) {
        const owner = this.bookings.modificationPayments;
        if (!owner) throw new SettlementIntegrityError('modification_dispatch_unavailable', 'Modification expiry requires its owner');
        const identity = modificationPaymentIdentity(current);
        return await owner.shouldCancel(identity, scope) ? current : null;
      }
      const facts: PaymentBookingFacts = await this.requireFacts(current, scope);
      return this.clock.now().getTime() < facts.holdExpiresAtEpochSeconds * 1000 ? null : current;
    });
    if (payment === null) return false;
    await this.actions.updateOne({ operationKey }, { $setOnInsert: {
      paymentId: payment._id, paymentIntentAttemptId: attempt._id, refundId: null, kind: 'CancelIntent', operationKey, state: 'Pending', attemptCount: 0, nextAttemptAt: null,
      leaseToken: null, leaseUntil: null, leaseGeneration: 0, lastErrorCode: null, correlationId, firstSubmittedAt: null, lastAttemptAt: null, reconciliationRequired: false,
    } }, { upsert: true }).exec();
    const cancelAction: { _id: Types.ObjectId } | null = await this.actions.findOne({ operationKey }).select({ _id: 1 }).lean<{ _id: Types.ObjectId }>().exec();
    if (cancelAction === null) throw new SettlementIntegrityError('cancel_action_missing', 'The CancelIntent action could not be read');
    let intent: ProviderPaymentIntent;
    try {
      // Past the safe resend window the stored cancel key is never resent; the verified state is read instead.
      intent = await this.beginProviderSubmission(cancelAction._id)
        ? await this.provider((): Promise<ProviderPaymentIntent> => this.stripe.cancelPaymentIntent(intentId, operationKey), correlationId, attempt._id.toHexString())
        : await this.provider((): Promise<ProviderPaymentIntent> => this.stripe.retrievePaymentIntent(intentId), correlationId, attempt._id.toHexString());
    } catch (error: unknown) {
      if (!(error instanceof StripeGatewayError) || error.recoverable) throw error;
      // A terminal or in-flight intent (for example already succeeded) cannot be cancelled; read its verified state.
      intent = await this.provider((): Promise<ProviderPaymentIntent> => this.stripe.retrievePaymentIntent(intentId), correlationId, attempt._id.toHexString());
    }
    const now: Date = this.clock.now();
    if (intent.status !== 'canceled') {
      await this.actions.updateOne({ operationKey, state: { $ne: 'Succeeded' } }, { $set: {
        state: 'Failed', lastAttemptAt: now, reconciliationRequired: true, lastErrorCode: `intent_${intent.status}_after_deadline`,
      }, $inc: { attemptCount: 1 } }).exec();
      this.logger.warn({ event: 'expired_intent_not_cancellable', correlationId, paymentIntentAttemptId: attempt._id.toHexString(), stripePaymentIntentId: intent.id, status: intent.status });
      return false;
    }
    // The verified cancellation is recorded before the owner is asked; the Pending action marks the unfinished expiry.
    await this.recordAttemptProviderState(attempt._id, intent);
    this.logger.log({ event: 'expired_intent_cancelled', correlationId, paymentIntentAttemptId: attempt._id.toHexString(), stripePaymentIntentId: intent.id });
    await this.completeHoldExpiry(cancelAction._id, correlationId);
    return true;
  }

  /**
   * PAY-01/GEN-11 recovery: finish hold expiries whose Stripe cancellation is already verified (attempt
   * `canceled`) but whose owner expiry failed or was interrupted. Never calls Stripe.
   *
   * The scan is driven from the resumable side: one aggregation takes due CancelIntent actions in `_id` order
   * (existing state/nextAttemptAt index), keeps only those whose attempt is verified `canceled` (an `_id` lookup
   * per action), and stops after `limit` matches. Unverified cancellations, which belong to the cancellation scan,
   * can therefore never fill the result, and no cursor restarts each pass, so any backlog is passed in one pass.
   * Each pass resumes at most `limit` actions. Every resumed action leaves the due set (completed, backed off or
   * flagged), and completeHoldExpiry re-claims it under a fenced lease, so concurrent workers never double-expire.
   */
  private async resumeHoldExpiries(limit: number, correlationId: string): Promise<number> {
    const now: Date = this.clock.now();
    const resumable: { _id: Types.ObjectId }[] = await this.actions.aggregate<{ _id: Types.ObjectId }>([
      { $match: { kind: 'CancelIntent', $or: [{ state: 'Pending', $or: [{ nextAttemptAt: null }, { nextAttemptAt: { $lte: now } }] }, { state: 'Processing', leaseUntil: { $lt: now } }] } },
      { $sort: { _id: 1 } },
      { $lookup: { from: this.attempts.collection.collectionName, localField: 'paymentIntentAttemptId', foreignField: '_id', as: 'verified', pipeline: [{ $match: { stripeStatus: 'canceled' } }, { $project: { _id: 1 } }] } },
      { $match: { 'verified.0': { $exists: true } } },
      { $limit: limit },
      { $project: { _id: 1 } },
    ]).exec();
    let completed: number = 0;
    for (const action of resumable) {
      if (await this.completeHoldExpiry(action._id, correlationId)) completed += 1;
    }
    return completed;
  }

  /**
   * PAY-01/GEN-11: after a verified Stripe cancellation, ask the booking owner to expire the hold under a fenced
   * lease on the CancelIntent action, and honour its answer (`NotYetDue` keeps the hold; the owner's own expiry
   * releases it later). Transient failures stay Pending with bounded backoff; exhaustion or an integrity failure
   * flags the action for reconciliation. Returns whether the owner answered.
   */
  private async completeHoldExpiry(actionId: Types.ObjectId, correlationId: string): Promise<boolean> {
    const now: Date = this.clock.now();
    const token: string = randomUUID();
    const action: Stored<PendingPaymentActionRecord> | null = await this.actions.findOneAndUpdate(
      { _id: actionId, kind: 'CancelIntent', $or: [{ state: 'Pending', $or: [{ nextAttemptAt: null }, { nextAttemptAt: { $lte: now } }] }, { state: 'Processing', leaseUntil: { $lt: now } }] },
      { $set: { state: 'Processing', leaseToken: token, leaseUntil: new Date(now.getTime() + leaseMilliseconds), lastAttemptAt: now }, $inc: { leaseGeneration: 1, attemptCount: 1 } },
      { new: true }).lean<Stored<PendingPaymentActionRecord>>().exec();
    if (action === null) return false;
    try {
      const attempt: Stored<PaymentIntentAttemptRecord> | null = await this.attempts.findById(action.paymentIntentAttemptId).lean<Stored<PaymentIntentAttemptRecord>>().exec();
      if (attempt === null || attempt.stripeStatus !== 'canceled') throw new SettlementIntegrityError('hold_expiry_without_cancellation', 'A hold is expired only after a verified Stripe cancellation');
      const payment: Stored<PaymentRecord> | null = await this.payments.findById(action.paymentId).lean<Stored<PaymentRecord>>().exec();
      if (payment === null) throw new SettlementIntegrityError('payment_missing', 'The cancelled intent has no payment');
      const expiry: HoldExpiryResult = await runDatabaseTransaction(this.connection, (scope: TransactionScope): Promise<HoldExpiryResult> => {
        if (payment.modificationId) {
          const owner = this.bookings.modificationPayments;
          if (!owner) throw new SettlementIntegrityError('modification_dispatch_unavailable', 'Modification expiry requires its owner');
          return owner.expireCancelledIntent(modificationPaymentIdentity(payment), scope);
        }
        return this.bookings.expireUnpaidHold({ bookingKind: payment.bookingKind, bookingId: payment.bookingId.toHexString() }, scope);
      });
      await this.actions.updateOne({ _id: action._id, leaseToken: token }, { $set: {
        state: 'Succeeded', nextAttemptAt: null, leaseToken: null, leaseUntil: null, reconciliationRequired: false,
        lastErrorCode: expiry.outcome === 'NotYetDue' ? 'hold_not_yet_due_for_owner' : null,
      } }).exec();
      this.logger.log({ event: 'hold_expiry_completed', correlationId, paymentIntentAttemptId: action.paymentIntentAttemptId.toHexString(), holdExpiry: expiry.outcome });
      return true;
    } catch (error: unknown) {
      const exhausted: boolean = !isRetryable(error) || action.attemptCount >= MAX_RECOVERY_ATTEMPTS;
      await this.actions.updateOne({ _id: action._id, leaseToken: token }, { $set: {
        state: exhausted ? 'Failed' : 'Pending', nextAttemptAt: exhausted ? null : nextRecoveryAttemptAt(this.clock.now(), action.attemptCount),
        leaseToken: null, leaseUntil: null, lastErrorCode: errorCode(error), reconciliationRequired: exhausted,
      } }).exec();
      this.logger.warn({ event: exhausted ? 'hold_expiry_needs_reconciliation' : 'hold_expiry_retry_scheduled', correlationId, paymentIntentAttemptId: action.paymentIntentAttemptId.toHexString(), attempt: action.attemptCount, code: errorCode(error) });
      return false;
    }
  }

  private async handleReceipt(receipt: Stored<StripeEventReceiptRecord>, correlationId: string): Promise<void> {
    const objectType: string = receipt.providerObjectId.startsWith('pi_') ? 'payment_intent' : /^(re|pyr)_/.test(receipt.providerObjectId) ? 'refund' : 'other';
    const category = stripeEventCategory(receipt.eventType, objectType);
    if (category === 'PaymentIntent') await this.reconcilePaymentIntent(receipt, correlationId);
    if (category === 'Refund') await this.reconcileRefund(receipt.providerObjectId, correlationId);
  }

  /** Verify the intent with Stripe first; only then match it to a payment and apply the verified state. */
  private async reconcilePaymentIntent(receipt: Stored<StripeEventReceiptRecord>, correlationId: string): Promise<void> {
    const intent: ProviderPaymentIntent = await this.provider((): Promise<ProviderPaymentIntent> => this.stripe.retrievePaymentIntent(receipt.providerObjectId), correlationId, receipt.stripeEventId);
    const candidate: Stored<PaymentIntentAttemptRecord> | null = await this.matchAttempt(intent);
    if (candidate === null) {
      this.logger.log({ event: 'stripe_event_unmatched', correlationId, stripeEventId: receipt.stripeEventId });
      return;
    }
    const payment: Stored<PaymentRecord> | null = await this.payments.findById(candidate.paymentId).lean<Stored<PaymentRecord>>().exec();
    if (payment === null) throw new SettlementIntegrityError('payment_missing', 'A recorded intent generation has no payment');
    if (payment.modificationId && !this.bookings.modificationPayments) throw new SettlementIntegrityError('modification_dispatch_unavailable', 'Additional captures require modification-aware settlement');
    if (payment.currency !== PLATFORM_CURRENCY || intent.amountMinor !== payment.amountMinor || intent.currency !== payment.currency) throw new SettlementIntegrityError('provider_amount_mismatch', 'The verified intent amount differs from the payment');
    const attempt: Stored<PaymentIntentAttemptRecord> = await this.linkAttempt(candidate, intent);
    // Handoff rule 3: a CreateIntent left uncertain by PAY-INTENT (cached 500, elapsed window) is now resolved.
    await this.actions.updateOne({ operationKey: attempt.providerCreateKey, kind: 'CreateIntent', state: 'Pending', reconciliationRequired: true },
      { $set: { state: 'Succeeded', reconciliationRequired: false, lastErrorCode: 'reconciled_by_verified_event' } }).exec();
    // The success instant comes only from Stripe's signed succeeded event; other events never confirm.
    if (intent.status === 'succeeded' && receipt.eventType === 'payment_intent.succeeded') {
      await this.settleSuccess(payment, attempt, intent, receipt.providerEventOccurredAt, correlationId);
      return;
    }
    await this.recordAttemptProviderState(attempt._id, intent);
    // A verified cancelled adjustment can arrive by webhook rather than the
    // expiry scanner. Persist the same resumable owner-expiry action.
    if (payment.modificationId && intent.status === 'canceled' && payment.state === 'Pending' && payment.activeAttemptId?.equals(attempt._id)) {
      const operationKey: string = cancelIntentKey(attempt._id);
      await this.actions.updateOne({ operationKey }, { $setOnInsert: {
        paymentId: payment._id, paymentIntentAttemptId: attempt._id, refundId: null, kind: 'CancelIntent', operationKey, state: 'Pending',
        attemptCount: 0, nextAttemptAt: null, leaseToken: null, leaseUntil: null, leaseGeneration: 0, lastErrorCode: null,
        correlationId, firstSubmittedAt: null, lastAttemptAt: null, reconciliationRequired: false,
      } }, { upsert: true }).exec();
      const action = await this.actions.findOne({ operationKey }).select({ _id: 1 }).lean<{ _id: Types.ObjectId }>().exec();
      if (!action) throw new SettlementIntegrityError('cancel_action_missing', 'Verified cancellation recovery action is missing');
      await this.completeHoldExpiry(action._id, correlationId);
    }
  }

  /** Find the generation for a verified intent; crash recovery may match an unlinked one by its metadata id (read only). */
  private async matchAttempt(intent: ProviderPaymentIntent): Promise<Stored<PaymentIntentAttemptRecord> | null> {
    const linked: Stored<PaymentIntentAttemptRecord> | null = await this.attempts.findOne({ stripePaymentIntentId: intent.id }).lean<Stored<PaymentIntentAttemptRecord>>().exec();
    if (linked !== null || intent.attemptIdFromMetadata === null) return linked;
    return this.attempts.findOne({ _id: new Types.ObjectId(intent.attemptIdFromMetadata), stripePaymentIntentId: null }).lean<Stored<PaymentIntentAttemptRecord>>().exec();
  }

  /** Crash recovery: record the intent id on its generation only after the verified amount matched the payment. */
  private async linkAttempt(attempt: Stored<PaymentIntentAttemptRecord>, intent: ProviderPaymentIntent): Promise<Stored<PaymentIntentAttemptRecord>> {
    if (attempt.stripePaymentIntentId !== null) return attempt;
    const linked: Stored<PaymentIntentAttemptRecord> | null = await this.attempts.findOneAndUpdate({ _id: attempt._id, stripePaymentIntentId: null },
      { $set: { stripePaymentIntentId: intent.id }, $inc: { revision: 1 } }, { new: true }).lean<Stored<PaymentIntentAttemptRecord>>().exec();
    if (linked === null || linked.stripePaymentIntentId !== intent.id) throw new SettlementIntegrityError('intent_link_mismatch', 'The generation was linked to a different intent');
    return linked;
  }

  /** Apply non-success verified state (declined, processing, canceled) without ever downgrading a recorded success. */
  private async recordAttemptProviderState(attemptId: Types.ObjectId, intent: ProviderPaymentIntent): Promise<void> {
    if (intent.status === 'succeeded') return;
    const attempt: Stored<PaymentIntentAttemptRecord> | null = await this.attempts.findById(attemptId).lean<Stored<PaymentIntentAttemptRecord>>().exec();
    if (attempt === null || attempt.stripeStatus === 'succeeded' || attempt.stripeStatus === 'canceled') return;
    await this.attempts.updateOne({ _id: attemptId, revision: attempt.revision }, { $set: {
      stripePaymentIntentId: intent.id, stripeStatus: intent.status, lastAttemptOutcome: intent.lastPaymentErrorCode === null ? 'Pending' : 'Failed',
      lastErrorCode: intent.lastPaymentErrorCode, ...(intent.status === 'canceled' ? { cancelledAt: this.clock.now() } : {}),
    }, $inc: { revision: 1 } }).exec();
  }

  /**
   * PAY-01, GEN-11: one transaction marks the payment succeeded and either confirms the booking through its
   * owner or creates the single full compensation refund. Replays find the payment already succeeded.
   * `ClaimsUnavailable`/`PolicyNotAccepted` are compensated as `UnconfirmableBookingPayment`; an outcome that breaks
   * the cause contract rolls back unrefunded and stays flagged; an owner error is retried within bounds.
   */
  private async settleSuccess(payment: Stored<PaymentRecord>, attempt: Stored<PaymentIntentAttemptRecord>, intent: ProviderPaymentIntent, succeededAt: Date, correlationId: string): Promise<void> {
    const compensation: Stored<RefundRecord> | null = await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<Stored<RefundRecord> | null> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const current: Stored<PaymentRecord> | null = await this.payments.findById(payment._id).session(session).lean<Stored<PaymentRecord>>().exec();
      if (current === null) throw new SettlementIntegrityError('payment_missing', 'Payment disappeared during settlement');
      if (current.modificationId && !this.bookings.modificationPayments) throw new SettlementIntegrityError('modification_dispatch_unavailable', 'Additional captures require their owner');
      if (current.state === 'Succeeded') {
        if (current.successfulAttemptId?.equals(attempt._id)) return null;
        throw new SettlementIntegrityError('second_successful_intent', 'A second intent succeeded for one payment');
      }
      if (!current.activeAttemptId?.equals(attempt._id)) throw new SettlementIntegrityError('inactive_intent_succeeded', 'A superseded intent generation succeeded');
      const generation: Stored<PaymentIntentAttemptRecord> | null = await this.attempts.findById(attempt._id).session(session).lean<Stored<PaymentIntentAttemptRecord>>().exec();
      if (generation === null || (generation.stripePaymentIntentId !== null && generation.stripePaymentIntentId !== intent.id)) throw new SettlementIntegrityError('intent_link_mismatch', 'The verified intent is not linked to this generation');
      const succeededGeneration = await this.attempts.updateOne({ _id: generation._id, revision: generation.revision }, { $set: {
        stripePaymentIntentId: intent.id, stripeStatus: 'succeeded', succeededAt, cancelledAt: null, lastAttemptOutcome: 'Succeeded', lastErrorCode: null,
      }, $inc: { revision: 1 } }, { session }).exec();
      if (succeededGeneration.modifiedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'Intent generation changed during settlement; retrying');
      const marked = await this.payments.updateOne({ _id: current._id, revision: current.revision, state: 'Pending' },
        { $set: { state: 'Succeeded', successfulAttemptId: generation._id }, $inc: { revision: 1 } }, { session }).exec();
      if (marked.modifiedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'Payment changed during settlement; retrying');
      const succeeded: Stored<PaymentRecord> = { ...current, state: 'Succeeded', successfulAttemptId: generation._id, revision: current.revision + 1 };
      if (succeeded.modificationId) {
        const owner = this.bookings.modificationPayments;
        if (!owner) throw new SettlementIntegrityError('modification_dispatch_unavailable', 'Additional captures require their owner');
        const identity = modificationPaymentIdentity(succeeded);
        const result = await owner.settleVerifiedCapture({ ...identity, providerSucceededAt: succeededAt }, scope);
        // A late capture must never apply a booking change, even if an adapter errs.
        // Throwing here rolls back the owner writes as well as payment success.
        if (result.outcome === 'Applied') {
          if (succeededAt >= identity.deadline || this.clock.now() >= identity.deadline) throw new SettlementIntegrityError('late_modification_applied', 'Owner attempted to apply a late modification');
          return null;
        }
        if (result.outcome !== 'Compensate') throw new SettlementIntegrityError('invalid_modification_outcome', 'Owner returned an unsupported modification outcome');
        return this.insertRefund(succeeded, 'UnappliedFlightModification', null, succeeded.amountMinor,
          { policyVersion: null, remainingDays: null, refundPercentage: 100, quotedAt: this.clock.now() }, session, succeeded.modificationId);
      }
      const facts: PaymentBookingFacts = await this.requireFacts(succeeded, scope);
      const unconfirmable: { reason: BookingNotConfirmableReason | 'LateSuccess'; cause: HoldInvalidationCause | null } | null = await this.confirmOrExplain(succeeded, facts, succeededAt, scope);
      if (unconfirmable === null) return null;
      const violation: string | null = notConfirmableContractViolation(unconfirmable.reason, unconfirmable.cause);
      if (violation !== null) throw new SettlementIntegrityError(violation, 'The owner outcome breaks the confirmation contract; nothing is refunded and the receipt stays flagged for reconciliation');
      // Payments blocks intent creation before acceptance, so this outcome signals an integrity gap worth investigating.
      if (unconfirmable.reason === 'PolicyNotAccepted') this.logger.warn({ event: 'captured_without_policy_acceptance', correlationId, paymentId: current._id.toHexString() });
      return this.insertRefund(succeeded, compensationReason(unconfirmable.reason), unconfirmable.reason === 'HoldInvalidated' ? unconfirmable.cause : null, succeeded.amountMinor,
        { policyVersion: null, remainingDays: null, refundPercentage: 100, quotedAt: this.clock.now() }, session);
    });
    this.logger.log({ event: compensation === null ? 'payment_settled' : 'payment_settled_with_compensation', correlationId, paymentId: payment._id.toHexString(), stripePaymentIntentId: intent.id });
    // A post-deadline cancellation that Stripe refused is now resolved by this verified settlement.
    await this.actions.updateOne({ operationKey: cancelIntentKey(attempt._id), state: 'Failed' }, { $set: { reconciliationRequired: false, lastErrorCode: 'settled_by_signed_event' } }).exec();
    if (compensation !== null) await this.processRefund(compensation._id.toHexString(), correlationId);
  }

  private async confirmOrExplain(payment: Stored<PaymentRecord>, facts: PaymentBookingFacts, succeededAt: Date, scope: TransactionScope): Promise<{ reason: BookingNotConfirmableReason | 'LateSuccess'; cause: HoldInvalidationCause | null } | null> {
    if (!isTimelySuccess(succeededAt, facts.holdExpiresAtEpochSeconds)) return { reason: 'LateSuccess', cause: null };
    const result: BookingConfirmationResult = await this.bookings.confirmPaidBooking(
      { bookingKind: payment.bookingKind, bookingId: payment.bookingId.toHexString(), paymentId: payment._id.toHexString(), providerSucceededAt: succeededAt }, scope);
    return result.outcome === 'NotConfirmable' ? { reason: result.reason, cause: result.invalidationCause } : null;
  }

  private async insertRefund(payment: Stored<PaymentRecord>, reason: RefundRecord['reason'], invalidationCause: HoldInvalidationCause | null, amountMinor: number,
    policyBasis: RefundRecord['policyBasis'], session: ClientSession, modificationId?: Types.ObjectId): Promise<Stored<RefundRecord>> {
    const successfulAttemptId: Types.ObjectId | null = payment.successfulAttemptId;
    if (successfulAttemptId === null) throw new SettlementIntegrityError('payment_not_succeeded', 'Only a succeeded payment can be refunded');
    const refundId: Types.ObjectId = new Types.ObjectId();
    const refund = new this.refunds({
      _id: refundId, paymentId: payment._id, paymentIntentAttemptId: successfulAttemptId, bookingKind: payment.bookingKind, bookingId: payment.bookingId,
      recipientId: payment.payerId, operationKey: modificationId ? 'refund:modification:' + modificationId.toHexString() + ':' + payment._id.toHexString() : 'refund:' + payment._id.toHexString(),
      ...(modificationId ? { modificationId } : {}), amountMinor, currency: PLATFORM_CURRENCY, reason, invalidationCause, policyBasis,
      status: 'Pending', stripeRefundId: null, providerStatusVerifiedAt: null, lastErrorCode: null, completedAt: null, revision: 0,
    });
    await validateRefundTolerantOfNullPolicyIntegers(refund);
    await refund.save({ session, validateBeforeSave: false });
    await this.actions.create([{
      paymentId: payment._id, paymentIntentAttemptId: successfulAttemptId, refundId, kind: 'IssueRefund', operationKey: `issue-refund:${refundId.toHexString()}`, state: 'Pending',
      attemptCount: 0, nextAttemptAt: null, leaseToken: null, leaseUntil: null, leaseGeneration: 0, lastErrorCode: null, correlationId: `refund-${refundId.toHexString()}`,
      firstSubmittedAt: null, lastAttemptAt: null, reconciliationRequired: false,
    }], { session });
    return refund.toObject<Stored<RefundRecord>>();
  }

  /** Verify a refund with Stripe, match it (or link it by metadata after a crash) and apply the verified state. */
  private async reconcileRefund(stripeRefundId: string, correlationId: string): Promise<void> {
    const provider: ProviderRefund = await this.provider((): Promise<ProviderRefund> => this.stripe.retrieveRefund(stripeRefundId), correlationId, stripeRefundId);
    const refund: Stored<RefundRecord> | null = await this.refunds.findOne({ stripeRefundId: provider.id }).lean<Stored<RefundRecord>>().exec()
      ?? (provider.refundIdFromMetadata === null ? null : await this.refunds.findOne({ _id: new Types.ObjectId(provider.refundIdFromMetadata), stripeRefundId: null }).lean<Stored<RefundRecord>>().exec());
    if (refund === null) {
      this.logger.log({ event: 'stripe_refund_unmatched', correlationId });
      return;
    }
    await this.assertFareRefundAuthorized(refund);
    const status: RefundStatus = await this.recordRefundOutcome(refund, await this.successfulIntentId(refund), provider, correlationId);
    if (status !== 'Pending') {
      await this.actions.updateOne({ kind: 'IssueRefund', refundId: refund._id, state: { $in: ['Pending', 'Failed'] } }, { $set: { state: 'Succeeded', nextAttemptAt: null, reconciliationRequired: false, lastErrorCode: null } }).exec();
    }
  }

  /**
   * PAY-03, GEN-01: persist the verified provider refund state; a change to a final status appends the required
   * notification in the same transaction (distinct source event per verified change).
   */
  private async recordRefundOutcome(refund: Stored<RefundRecord>, intentId: string, provider: ProviderRefund, correlationId: string): Promise<RefundStatus> {
    if (refund.currency !== PLATFORM_CURRENCY || provider.amountMinor !== refund.amountMinor || provider.currency !== refund.currency || provider.paymentIntentId !== intentId) {
      const mismatch: SettlementIntegrityError = new SettlementIntegrityError('provider_refund_mismatch', 'The verified refund amount, currency or intent differs from the recorded refund');
      await this.flagRefundMismatch(refund._id, mismatch, correlationId);
      throw mismatch;
    }
    const status: RefundStatus = refundStatusFromProvider(provider.status);
    // Persist the provider refund id first, so retries reconcile this refund (retrieve) even while the status +
    // notification write below cannot commit (for example while the notification writer is unavailable).
    await this.refunds.updateOne({ _id: refund._id, stripeRefundId: null }, { $set: { stripeRefundId: provider.id }, $inc: { revision: 1 } }).exec();
    await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<void> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const current: Stored<RefundRecord> | null = await this.refunds.findById(refund._id).session(session).lean<Stored<RefundRecord>>().exec();
      if (current === null) throw new SettlementIntegrityError('refund_missing', 'Refund disappeared');
      if (current.stripeRefundId !== null && current.stripeRefundId !== provider.id) throw new SettlementIntegrityError('refund_link_mismatch', 'The verified refund is not linked to this refund');
      const verifiedAt: Date = this.clock.now();
      const updated = await this.refunds.updateOne({ _id: current._id, revision: current.revision }, { $set: {
        stripeRefundId: provider.id, status, providerStatusVerifiedAt: verifiedAt, lastErrorCode: provider.failureReason,
        completedAt: status === 'Refunded' ? current.completedAt ?? verifiedAt : null,
      }, $inc: { revision: 1 } }, { session }).exec();
      if (updated.modifiedCount !== 1) throw new ApiException(409, 'STATE_CONFLICT', 'Refund changed concurrently; retrying');
      if (status === 'Pending' || status === current.status) return;
      const facts: PaymentBookingFacts | null = await this.bookings.readPaymentBookingFacts(current.bookingKind, current.bookingId.toHexString(), scope);
      if (facts === null) throw new SettlementIntegrityError('booking_missing', 'Refund booking facts are missing');
      await this.notifications.append({
        recipientId: current.recipientId.toHexString(), sourceEventId: `refund:${current._id.toHexString()}:${current.revision + 1}:${status}`,
        subjectKind: current.bookingKind === 'Flight' ? 'FlightBooking' : 'HotelBooking', subjectId: current.bookingId.toHexString(),
        message: {
          kind: 'Refund', bookingKind: current.bookingKind, bookingId: current.bookingId.toHexString(), bookingReference: facts.bookingReference, refundId: current._id.toHexString(),
          amountMinor: current.amountMinor, status, reason: current.reason, invalidationCause: current.invalidationCause, providerStatusVerifiedAt: verifiedAt,
        },
      }, scope);
    });
    this.logger.log({ event: 'refund_outcome_recorded', correlationId, refundId: refund._id.toHexString(), status });
    return status;
  }

  /**
   * PAY-03: a provider refund whose amount, currency or intent differs from the recorded refund is never applied.
   * The refund stays Pending (never Refunded, no notification) and its unleased refund action is flagged for manual
   * reconciliation; a leased action is flagged by its own worker when the integrity error reaches it.
   */
  private async flagRefundMismatch(refundId: Types.ObjectId, mismatch: SettlementIntegrityError, correlationId: string): Promise<void> {
    await this.actions.updateOne({ kind: 'IssueRefund', refundId, state: { $in: ['Pending', 'Failed'] } }, { $set: {
      state: 'Failed', nextAttemptAt: null, reconciliationRequired: true, lastErrorCode: errorCode(mismatch),
    } }).exec();
    this.logger.warn({ event: 'refund_provider_mismatch_needs_reconciliation', correlationId, refundId: refundId.toHexString() });
  }

  /**
   * Handoff rule 1 (docs/BACKEND.md): record the action's first submission time once, before its first external
   * request, never replacing it; returns whether the stored idempotency key may still be sent.
   */
  private async beginProviderSubmission(actionId: Types.ObjectId): Promise<boolean> {
    const now: Date = this.clock.now();
    await this.actions.updateOne({ _id: actionId, firstSubmittedAt: null }, { $set: { firstSubmittedAt: now } }).exec();
    const current: { firstSubmittedAt: Date | null } | null = await this.actions.findById(actionId).select({ firstSubmittedAt: 1 }).lean<{ firstSubmittedAt: Date | null }>().exec();
    return current !== null && current.firstSubmittedAt !== null && mayResendProviderKey(current.firstSubmittedAt, now);
  }

  private async requireRefund(refundId: Types.ObjectId): Promise<Stored<RefundRecord>> {
    const refund: Stored<RefundRecord> | null = await this.refunds.findById(refundId).lean<Stored<RefundRecord>>().exec();
    if (refund === null) throw new SettlementIntegrityError('refund_missing', 'Refund action has no refund');
    return refund;
  }

  private async assertFareRefundAuthorized(refund: Stored<RefundRecord>): Promise<void> {
    if (!refund.modificationId || refund.reason === 'UnappliedFlightModification') return;
    const owner = this.bookings.modificationPayments;
    const terms = refund.modificationTerms;
    if (refund.reason !== 'FlightFareDifference' || !terms || !owner?.authorizeFareRefund) throw new SettlementIntegrityError('modification_dispatch_unavailable', 'Fare-difference refund dispatch is not enabled');
    const authorized: boolean = await runDatabaseTransaction(this.connection, scope => owner.authorizeFareRefund!({
      ...terms, modificationId: refund.modificationId!.toHexString(), bookingId: refund.bookingId.toHexString(),
      ownerId: refund.recipientId.toHexString(), refundId: refund._id.toHexString(),
    }, scope));
    if (!authorized) throw new SettlementIntegrityError('modification_refund_not_applied', 'Fare refund is not part of an applied modification');
  }

  private async successfulIntentId(refund: Stored<RefundRecord>): Promise<string> {
    const attempt: Stored<PaymentIntentAttemptRecord> | null = await this.attempts.findById(refund.paymentIntentAttemptId).lean<Stored<PaymentIntentAttemptRecord>>().exec();
    if (attempt === null || attempt.stripePaymentIntentId === null || attempt.stripeStatus !== 'succeeded') throw new SettlementIntegrityError('refund_intent_missing', 'A refund must reference a succeeded intent');
    return attempt.stripePaymentIntentId;
  }

  /** Original cancellation/confirmation remains single-payment until the adjustment owner is integrated. */
  private async assertLegacyFinancialScope(payment: Stored<PaymentRecord>, session: ClientSession): Promise<void> {
    if (payment.modificationId || await this.payments.exists({ bookingKind: payment.bookingKind, bookingId: payment.bookingId, modificationId: { $type: 'objectId' } }).session(session).exec()
      || await this.refunds.exists({ bookingKind: payment.bookingKind, bookingId: payment.bookingId, modificationId: { $type: 'objectId' } }).session(session).exec()) {
      throw new ApiException(409, 'MODIFICATION_SETTLEMENT_REQUIRED', 'This booking requires modification-aware financial settlement');
    }
  }

  private async requireFacts(payment: Stored<PaymentRecord>, scope: TransactionScope): Promise<PaymentBookingFacts> {
    if (payment.modificationId) throw new SettlementIntegrityError('modification_dispatch_unavailable', 'Additional payment facts must come from the modification owner');
    const facts: PaymentBookingFacts | null = await this.bookings.readPaymentBookingFacts(payment.bookingKind, payment.bookingId.toHexString(), scope);
    if (facts === null || facts.bookingKind !== payment.bookingKind || facts.bookingId !== payment.bookingId.toHexString()) throw new SettlementIntegrityError('booking_missing', 'Payment booking facts are missing');
    return facts;
  }

  private provider<Result>(call: () => Promise<Result>, correlationId: string, subjectId: string): Promise<Result> {
    return runWithBoundedRetry(call, isRecoverableStripeFailure, stripeRetryAfter, this.retryPolicy, (attempt: number, error: unknown, waitMilliseconds: number): void => {
      this.logger.warn({ event: 'settlement_provider_retry', correlationId, subjectId, attempt, waitMilliseconds, code: errorCode(error) });
    });
  }
}
