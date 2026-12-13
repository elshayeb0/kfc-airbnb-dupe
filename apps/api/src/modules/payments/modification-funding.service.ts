import { PLATFORM_CURRENCY } from '../../platform/money';
import { Inject, Injectable } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { transactionSession, type TransactionScope } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import { allocateBookingRefund, refundableBalance, type CapturedPaymentBalance, type RefundAllocation } from './modification-balance.rules';
import { PAYMENT_BOOKING_SOURCE, type PaymentBookingSource } from './payment-booking-source';
import { providerCreateKey } from './payment-rules';
import { policyRefundMinor } from './settlement-rules';
import { MODIFICATION_NEVER_SUBMITTED } from './modification-recovery.rules';
import { PAYMENT_CLOCK, type PaymentClock } from './payments.service';
import type { ModificationPaymentTerms, PaymentRecord, PaymentIntentAttemptRecord, PendingPaymentActionRecord, RefundRecord, RefundPolicyBasis } from './payment.types';

type Stored<T> = T & { readonly _id: Types.ObjectId };

/** Trusted owning-domain facts only; no controller accepts this shape.
 * The eventual caller must hold the journal/booking guards in the same scope. */
export interface ModificationFundingRequest {
  readonly modificationId: string;
  readonly bookingId: string;
  readonly ownerId: string;
  readonly originalTotalMinor: number;
  readonly replacementTotalMinor: number;
  readonly quoteFingerprint: string;
  readonly deadline: Date;
}

export interface ModificationFundingPlan {
  readonly differenceMinor: number;
  readonly capturedAvailableMinor: number;
  readonly refundAllocations: readonly RefundAllocation[];
}

/** Supplied only by the owning cancellation transaction after closing its booking. */
export interface AdjustedCancellationRequest {
  readonly bookingId: string;
  readonly ownerId: string;
  readonly bookingTotalMinor: number;
  readonly amountMinor: number;
  readonly reason: 'UserCancellation' | 'ProviderCancellation';
  readonly policyBasis: RefundPolicyBasis;
}

export interface ReservedFareRefund {
  readonly refundId: string;
  readonly paymentId: string;
  readonly amountMinor: number;
}

export interface PreparedModificationPayment {
  readonly paymentId: string;
  readonly attemptId: string;
  readonly amountMinor: number;
  readonly deadline: Date;
}

function fail(message: string): never {
  throw new ApiException(409, 'MODIFICATION_FUNDING_CONFLICT', message);
}

function id(value: string): Types.ObjectId {
  if (!/^[a-fA-F0-9]{24}$/.test(value)) throw new ApiException(400, 'INVALID_ID', 'Invalid financial identity');
  return new Types.ObjectId(value);
}

function validTerms(request: ModificationFundingRequest, now: Date): number {
  if (!Number.isSafeInteger(request.originalTotalMinor) || request.originalTotalMinor <= 0 ||
      !Number.isSafeInteger(request.replacementTotalMinor) || request.replacementTotalMinor <= 0 ||
      !/^[a-f0-9]{64}$/.test(request.quoteFingerprint) ||
      !Number.isFinite(request.deadline.getTime()) || !Number.isFinite(now.getTime()) || request.deadline <= now) fail('Invalid or expired modification funding terms');
  return request.replacementTotalMinor - request.originalTotalMinor;
}

function sameTerms(terms: ModificationPaymentTerms | undefined, request: ModificationFundingRequest): boolean {
  return terms !== undefined && terms.originalTotalMinor === request.originalTotalMinor &&
    terms.replacementTotalMinor === request.replacementTotalMinor && terms.quoteFingerprint === request.quoteFingerprint &&
    terms.deadline.getTime() === request.deadline.getTime();
}

/**
 * FLT-27 payment-owned preparation. Reads real persisted successful attempts and
 * all durable refunds (including uncertain failures). No Stripe call, secret,
 * public endpoint or production caller. A prepared adjustment must not be
 * dispatched by the original booking payment or expiry handlers.
 * Use validated insertMany for new immutable financial records: unlike save/create,
 * it does not register nested documents for Mongoose's transaction rollback reset.
 * Ordered inserts retain schema validation, indexes and strict MongoDB validation.
 */
@Injectable()
export class ModificationFundingService {
  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel('Payment') private readonly payments: Model<PaymentRecord>,
    @InjectModel('PaymentIntentAttempt') private readonly attempts: Model<PaymentIntentAttemptRecord>,
    @InjectModel('Refund') private readonly refunds: Model<RefundRecord>,
    @InjectModel('PendingPaymentAction') private readonly actions: Model<PendingPaymentActionRecord>,
    @Inject(PAYMENT_BOOKING_SOURCE) private readonly bookings: PaymentBookingSource,
    @Inject(PAYMENT_CLOCK) private readonly clock: PaymentClock,
  ) {}

  /** Equal-fare replacement after financial adjustments: reconcile and guard the whole ledger. */
  async guardEqualFare(request: ModificationFundingRequest, scope: TransactionScope): Promise<void> {
    if (validTerms(request, this.clock.now()) !== 0) fail('Equal-fare funding requires an unchanged total');
    id(request.modificationId);
    await this.assertBooking(request, scope);
    const session: ClientSession = transactionSession(this.connection, scope);
    const captures = await this.readCaptures(id(request.bookingId), id(request.ownerId), session);
    if (refundableBalance(captures.balances) !== request.originalTotalMinor) fail('Captured balance does not reconcile to the current booking total');
    for (const payment of captures.payments) {
      const guard = await this.payments.updateOne({ _id: payment._id, revision: payment.revision, state: payment.state }, { $inc: { revision: 1 } }, { session }).exec();
      if (guard.matchedCount !== 1) fail('Payment changed during equal-fare settlement');
    }
  }

  /** Read-only plan. Allocations are NOT yet durable refund obligations. */
  async plan(request: ModificationFundingRequest, scope: TransactionScope): Promise<ModificationFundingPlan> {
    const delta: number = validTerms(request, this.clock.now());
    id(request.modificationId);
    const bookingId: Types.ObjectId = id(request.bookingId);
    const payerId: Types.ObjectId = id(request.ownerId);
    await this.assertBooking(request, scope);
    const session: ClientSession = transactionSession(this.connection, scope);
    const captures = await this.readCaptures(bookingId, payerId, session);
    const available: number = refundableBalance(captures.balances);
    if (available !== request.originalTotalMinor) fail('Captured balance does not reconcile to the current booking total');
    return { differenceMinor: delta, capturedAvailableMinor: available,
      refundAllocations: delta < 0 ? allocateBookingRefund(captures.balances, -delta) : [] };
  }

  /** Persist one additional logical payment, generation and stable provider action.
   * This deliberately stops before provider submission. No modification is applied. */
  async prepareAdditionalPayment(request: ModificationFundingRequest, scope: TransactionScope): Promise<PreparedModificationPayment> {
    const delta: number = validTerms(request, this.clock.now());
    if (delta <= 0) fail('Only a higher fare creates an additional payment');
    const modificationId: Types.ObjectId = id(request.modificationId);
    const bookingId: Types.ObjectId = id(request.bookingId);
    const payerId: Types.ObjectId = id(request.ownerId);
    await this.assertBooking(request, scope);
    const session: ClientSession = transactionSession(this.connection, scope);
    const existing: Stored<PaymentRecord> | null = await this.payments.findOne({ modificationId }).session(session).lean<Stored<PaymentRecord>>().exec();
    if (existing) {
      if (existing.bookingKind !== 'Flight' || !existing.bookingId.equals(bookingId) || !existing.payerId.equals(payerId) ||
        existing.amountMinor !== delta || !sameTerms(existing.modificationTerms, request) ||
        existing.state !== 'Pending' || !existing.activeAttemptId) fail('Modification payment identity conflicts with existing terms');
      const attempt: Stored<PaymentIntentAttemptRecord> | null = await this.attempts.findById(existing.activeAttemptId).session(session).lean<Stored<PaymentIntentAttemptRecord>>().exec();
      if (!attempt || !attempt.paymentId.equals(existing._id) || !await this.actions.exists({ paymentId: existing._id, paymentIntentAttemptId: attempt._id, operationKey: attempt.providerCreateKey, kind: 'CreateIntent', lastErrorCode: { $ne: MODIFICATION_NEVER_SUBMITTED } }).session(session).exec()) fail('Prepared payment generation is incomplete');
      return { paymentId: existing._id.toHexString(), attemptId: attempt._id.toHexString(), amountMinor: delta, deadline: request.deadline };
    }
    const captures = await this.readCaptures(bookingId, payerId, session);
    if (refundableBalance(captures.balances) !== request.originalTotalMinor) fail('Captured balance does not reconcile to the current booking total');
    // Serialize against legacy refunds and other adjustment preparation. The
    // caller also guards the modification journal; unique indexes fence replay.
    for (const payment of captures.payments) {
      const guard = await this.payments.updateOne({ _id: payment._id, revision: payment.revision, state: payment.state }, { $inc: { revision: 1 } }, { session }).exec();
      if (guard.matchedCount !== 1) fail('Captured payment changed during funding preparation');
    }
    const paymentId: Types.ObjectId = new Types.ObjectId();
    const attemptId: Types.ObjectId = new Types.ObjectId();
    const terms: ModificationPaymentTerms = { originalTotalMinor: request.originalTotalMinor, replacementTotalMinor: request.replacementTotalMinor,
      quoteFingerprint: request.quoteFingerprint, deadline: request.deadline };
    const key: string = providerCreateKey(paymentId.toHexString(), 1);
    await this.payments.insertMany([{ _id: paymentId, bookingKind: 'Flight', bookingId, payerId, modificationId, modificationTerms: terms,
      amountMinor: delta, currency: PLATFORM_CURRENCY, state: 'Pending', activeAttemptId: attemptId, successfulAttemptId: null, revision: 0 }], { session });
    await this.attempts.insertMany([{ _id: attemptId, paymentId, sequence: 1, stripePaymentIntentId: null, stripeStatus: null, providerCreateKey: key,
      lastAttemptOutcome: null, lastErrorCode: null, succeededAt: null, cancelledAt: null, revision: 0 }], { session });
    await this.actions.insertMany([{ paymentId, paymentIntentAttemptId: attemptId, refundId: null, kind: 'CreateIntent', operationKey: key,
      state: 'Pending', attemptCount: 0, nextAttemptAt: null, leaseToken: null, leaseUntil: null, leaseGeneration: 0, lastErrorCode: null,
      correlationId: 'modification-' + modificationId.toHexString(), firstSubmittedAt: null, lastAttemptAt: null, reconciliationRequired: false }], { session });
    return { paymentId: paymentId.toHexString(), attemptId: attemptId.toHexString(), amountMinor: delta, deadline: request.deadline };
  }

  /**
   * Reserve the full lower-fare obligation in the same transaction in which the
   * Flights owner will apply the replacement. Never call from a quote, a browser,
   * or an independent transaction in production. Dispatch remains disabled
   * until the owning-domain application and cancellation paths are connected.
   * The original booking total must still match on entry; the outer owner is
   * responsible for replay of an already-applied modification.
   */
  async reserveFareDifference(request: ModificationFundingRequest, scope: TransactionScope): Promise<readonly ReservedFareRefund[]> {
    const now: Date = this.clock.now();
    const delta: number = validTerms(request, now);
    if (delta >= 0) fail('Only a lower fare creates a fare-difference refund');
    const modificationId: Types.ObjectId = id(request.modificationId);
    const bookingId: Types.ObjectId = id(request.bookingId);
    const payerId: Types.ObjectId = id(request.ownerId);
    await this.assertBooking(request, scope);
    const session: ClientSession = transactionSession(this.connection, scope);
    if (await this.payments.exists({ modificationId }).session(session).exec()) fail('Modification already has an additional payment identity');
    const earlier: Stored<RefundRecord>[] = await this.refunds.find({ modificationId }).sort({ paymentId: 1 }).session(session).lean<Stored<RefundRecord>[]>().exec();
    if (earlier.length > 0) {
      let amount: bigint = 0n;
      for (const refund of earlier) {
        if (refund.reason !== 'FlightFareDifference' || refund.bookingKind !== 'Flight' ||
            !refund.bookingId.equals(bookingId) || !refund.recipientId.equals(payerId) ||
            refund.currency !== PLATFORM_CURRENCY || !sameTerms(refund.modificationTerms, request)) fail('Modification refund identity conflicts with existing terms');
        if (!Number.isSafeInteger(refund.amountMinor) || refund.amountMinor <= 0 ||
            !await this.actions.exists({ kind: 'IssueRefund', refundId: refund._id, paymentId: refund.paymentId,
              paymentIntentAttemptId: refund.paymentIntentAttemptId, operationKey: 'issue-refund:' + refund._id.toHexString() }).session(session).exec()) fail('Stored refund allocation is incomplete');
        amount += BigInt(refund.amountMinor);
      }
      if (amount !== BigInt(-delta)) fail('Stored refund allocations do not match the fare difference');
      return earlier.map((refund: Stored<RefundRecord>): ReservedFareRefund => ({
        refundId: refund._id.toHexString(), paymentId: refund.paymentId.toHexString(), amountMinor: refund.amountMinor,
      }));
    }
    const captures = await this.readCaptures(bookingId, payerId, session);
    if (refundableBalance(captures.balances) !== request.originalTotalMinor) fail('Captured balance does not reconcile to the current booking total');
    const allocations: readonly RefundAllocation[] = allocateBookingRefund(captures.balances, -delta);
    // Guard every capture in stable order, not merely the allocated ones.
    // Concurrent cancellation or a second adjustment must re-read the balance.
    for (const payment of captures.payments) {
      const guard = await this.payments.updateOne({ _id: payment._id, revision: payment.revision, state: payment.state }, { $inc: { revision: 1 } }, { session }).exec();
      if (guard.matchedCount !== 1) fail('Captured payment changed during refund reservation');
    }
    const terms: ModificationPaymentTerms = { originalTotalMinor: request.originalTotalMinor, replacementTotalMinor: request.replacementTotalMinor,
      quoteFingerprint: request.quoteFingerprint, deadline: request.deadline };
    const reserved: ReservedFareRefund[] = [];
    for (const allocation of allocations) {
      const payment: Stored<PaymentRecord> | undefined = captures.payments.find((row: Stored<PaymentRecord>): boolean => row._id.toHexString() === allocation.paymentId);
      if (!payment || !payment.successfulAttemptId) fail('Refund allocation lacks captured payment evidence');
      const refundId: Types.ObjectId = new Types.ObjectId();
      await this.refunds.insertMany([{ _id: refundId, modificationId, modificationTerms: terms,
        paymentId: payment._id, paymentIntentAttemptId: payment.successfulAttemptId, bookingKind: 'Flight', bookingId, recipientId: payerId,
        operationKey: 'refund:modification:' + modificationId.toHexString() + ':' + allocation.paymentId,
        amountMinor: allocation.amountMinor, currency: PLATFORM_CURRENCY, reason: 'FlightFareDifference', invalidationCause: null,
        policyBasis: { policyVersion: null, remainingDays: null, refundPercentage: 100, quotedAt: now },
        status: 'Pending', stripeRefundId: null, providerStatusVerifiedAt: null, lastErrorCode: null, completedAt: null, revision: 0,
      }], { session });
      await this.actions.insertMany([{ paymentId: payment._id, paymentIntentAttemptId: payment.successfulAttemptId, refundId,
        kind: 'IssueRefund', operationKey: 'issue-refund:' + refundId.toHexString(), state: 'Pending',
        attemptCount: 0, nextAttemptAt: null, leaseToken: null, leaseUntil: null, leaseGeneration: 0, lastErrorCode: null,
        correlationId: 'modification-' + modificationId.toHexString(), firstSubmittedAt: null, lastAttemptAt: null, reconciliationRequired: false,
      }], { session });
      reserved.push({ refundId: refundId.toHexString(), paymentId: allocation.paymentId, amountMinor: allocation.amountMinor });
    }
    // Return the same order on first execution and replay.
    return reserved.sort((a, b): number => a.paymentId < b.paymentId ? -1 : a.paymentId > b.paymentId ? 1 : 0);
  }

  /**
   * Reserve the cancellation refund against the remaining captured funds after
   * all prior obligations. The owning Flights transaction must close the booking
   * and release any active replacement journal before calling this operation.
   * Unsettled adjustment payments do not fund cancellation; a later verified
   * capture on a released journal is compensated by the modification owner.
   */
  async reserveAdjustedCancellation(request: AdjustedCancellationRequest, scope: TransactionScope): Promise<readonly ReservedFareRefund[]> {
    const bookingId: Types.ObjectId = id(request.bookingId);
    const payerId: Types.ObjectId = id(request.ownerId);
    const facts = await this.bookings.readPaymentBookingFacts('Flight', request.bookingId, scope);
    if (!facts || facts.bookingKind !== 'Flight' || facts.bookingId !== request.bookingId ||
        facts.currency !== PLATFORM_CURRENCY || facts.ownerId !== request.ownerId || facts.status !== 'Cancelled' || facts.totalMinor !== request.bookingTotalMinor ||
        !facts.policyAcceptedAt || !facts.bookingReference) fail('Closed booking funding facts changed');
    const policy = request.policyBasis;
    if (!Number.isFinite(policy.quotedAt.getTime()) || policy.quotedAt > this.clock.now()) fail('Invalid cancellation policy evidence');
    if (request.reason === 'ProviderCancellation') {
      if (policy.refundPercentage !== 100 || policy.policyVersion !== null || policy.remainingDays !== null) fail('Provider cancellation requires full refund of the current booking total');
    } else if (request.reason === 'UserCancellation') {
      if (policy.policyVersion === null || !Number.isSafeInteger(policy.policyVersion) || policy.policyVersion < 1 ||
          policy.remainingDays === null || !Number.isSafeInteger(policy.remainingDays) || policy.remainingDays < 0) fail('Missing accepted cancellation tier evidence');
    } else fail('Invalid cancellation refund reason');
    let expected: number;
    try { expected = policyRefundMinor(request.bookingTotalMinor, policy.refundPercentage); }
    catch { fail('Invalid cancellation refund amount or policy'); }
    if (!Number.isSafeInteger(request.amountMinor) || request.amountMinor <= 0 || request.amountMinor !== expected) fail('Cancellation refund does not match the current booking policy');
    const session: ClientSession = transactionSession(this.connection, scope);
    // A terminal cancellation has one refund slot per captured payment; adjustment
    // refunds use separate modification identities and never occupy this slot.
    const earlier: Stored<RefundRecord>[] = await this.refunds.find({ bookingKind: 'Flight', bookingId, modificationId: null }).sort({ paymentId: 1 }).session(session).lean<Stored<RefundRecord>[]>().exec();
    if (earlier.length > 0) {
      let sum: bigint = 0n;
      for (const refund of earlier) {
        if (!refund.recipientId.equals(payerId) || refund.reason !== request.reason || refund.currency !== PLATFORM_CURRENCY ||
            refund.invalidationCause !== null || refund.policyBasis.policyVersion !== policy.policyVersion ||
            refund.policyBasis.remainingDays !== policy.remainingDays || refund.policyBasis.refundPercentage !== policy.refundPercentage ||
            refund.policyBasis.quotedAt.getTime() !== policy.quotedAt.getTime() ||
            !Number.isSafeInteger(refund.amountMinor) || refund.amountMinor <= 0 ||
            !await this.actions.exists({ kind: 'IssueRefund', refundId: refund._id, paymentId: refund.paymentId,
              paymentIntentAttemptId: refund.paymentIntentAttemptId, operationKey: 'issue-refund:' + refund._id.toHexString() }).session(session).exec()) fail('Existing cancellation refund conflicts with frozen terms');
        sum += BigInt(refund.amountMinor);
      }
      if (sum !== BigInt(expected)) fail('Existing cancellation allocation does not match the policy refund');
      return earlier.map((refund: Stored<RefundRecord>): ReservedFareRefund => ({
        refundId: refund._id.toHexString(), paymentId: refund.paymentId.toHexString(), amountMinor: refund.amountMinor,
      }));
    }
    const captures = await this.readCaptures(bookingId, payerId, session, true);
    if (refundableBalance(captures.balances) !== request.bookingTotalMinor) fail('Captured balance does not reconcile to the current booking total');
    const allocations: readonly RefundAllocation[] = allocateBookingRefund(captures.balances, expected);
    // Serialize against a concurrent success webhook, including pending
    // modification payments which have not contributed to the refund balance.
    for (const payment of captures.payments) {
      const guard = await this.payments.updateOne({ _id: payment._id, revision: payment.revision, state: payment.state }, { $inc: { revision: 1 } }, { session }).exec();
      if (guard.matchedCount !== 1) fail('Payment changed during cancellation; retry');
    }
    const reserved: ReservedFareRefund[] = [];
    for (const allocation of allocations) {
      const payment: Stored<PaymentRecord> | undefined = captures.payments.find((row: Stored<PaymentRecord>): boolean => row._id.toHexString() === allocation.paymentId);
      if (!payment || payment.state !== 'Succeeded' || !payment.successfulAttemptId) fail('Cancellation allocation lacks captured payment evidence');
      const refundId: Types.ObjectId = new Types.ObjectId();
      await this.refunds.insertMany([{ _id: refundId, paymentId: payment._id, paymentIntentAttemptId: payment.successfulAttemptId,
        bookingKind: 'Flight', bookingId, recipientId: payerId, operationKey: 'refund:' + payment._id.toHexString(),
        amountMinor: allocation.amountMinor, currency: PLATFORM_CURRENCY, reason: request.reason, invalidationCause: null, policyBasis: policy,
        status: 'Pending', stripeRefundId: null, providerStatusVerifiedAt: null, lastErrorCode: null, completedAt: null, revision: 0,
      }], { session });
      await this.actions.insertMany([{ paymentId: payment._id, paymentIntentAttemptId: payment.successfulAttemptId, refundId,
        kind: 'IssueRefund', operationKey: 'issue-refund:' + refundId.toHexString(), state: 'Pending',
        attemptCount: 0, nextAttemptAt: null, leaseToken: null, leaseUntil: null, leaseGeneration: 0, lastErrorCode: null,
        correlationId: 'cancellation-' + bookingId.toHexString(), firstSubmittedAt: null, lastAttemptAt: null, reconciliationRequired: false,
      }], { session });
      reserved.push({ refundId: refundId.toHexString(), paymentId: allocation.paymentId, amountMinor: allocation.amountMinor });
    }
    return reserved.sort((a, b): number => a.paymentId < b.paymentId ? -1 : a.paymentId > b.paymentId ? 1 : 0);
  }

  private async assertBooking(request: ModificationFundingRequest, scope: TransactionScope): Promise<void> {
    const facts = await this.bookings.readPaymentBookingFacts('Flight', request.bookingId, scope);
    if (!facts || facts.bookingKind !== 'Flight' || facts.bookingId !== request.bookingId || facts.ownerId !== request.ownerId ||
      facts.currency !== PLATFORM_CURRENCY || facts.status !== 'Confirmed' || facts.invalidated || facts.totalMinor !== request.originalTotalMinor || !facts.policyAcceptedAt || !facts.bookingReference) fail('Confirmed booking funding facts changed');
  }

  private async readCaptures(bookingId: Types.ObjectId, payerId: Types.ObjectId, session: ClientSession, allowPendingAdjustment: boolean = false): Promise<{
    readonly payments: readonly Stored<PaymentRecord>[]; readonly balances: readonly CapturedPaymentBalance[];
  }> {
    const payments: Stored<PaymentRecord>[] = await this.payments.find({ bookingKind: 'Flight', bookingId }).sort({ _id: 1 }).session(session).lean<Stored<PaymentRecord>[]>().exec();
    if (payments.filter((payment: Stored<PaymentRecord>): boolean => !payment.modificationId).length !== 1) fail('Original payment identity is missing or ambiguous');
    const refunds: Stored<RefundRecord>[] = await this.refunds.find({ bookingKind: 'Flight', bookingId }).session(session).lean<Stored<RefundRecord>[]>().exec();
    const balances: CapturedPaymentBalance[] = [];
    for (const payment of payments) {
      if (!payment.payerId.equals(payerId) || payment.currency !== PLATFORM_CURRENCY) fail('A payment is unresolved or belongs to a different payer');
      if (payment.modificationId && payment.state === 'Pending' && payment.successfulAttemptId === null) {
        if (!payment.activeAttemptId || !payment.modificationTerms || refunds.some((row: Stored<RefundRecord>): boolean => row.paymentId.equals(payment._id))) fail('Unresolved adjustment has inconsistent capture evidence');
        const pendingAttempt: Stored<PaymentIntentAttemptRecord> | null = await this.attempts.findById(payment.activeAttemptId).session(session).lean<Stored<PaymentIntentAttemptRecord>>().exec();
        if (!pendingAttempt || !pendingAttempt.paymentId.equals(payment._id) || pendingAttempt.stripeStatus === 'succeeded' || pendingAttempt.succeededAt !== null) fail('Unresolved adjustment has inconsistent attempt evidence');
        const locallyRetired = pendingAttempt.stripePaymentIntentId === null && pendingAttempt.stripeStatus === null && pendingAttempt.cancelledAt === null &&
          await this.actions.exists({ paymentId: payment._id, paymentIntentAttemptId: pendingAttempt._id, kind: 'CreateIntent', operationKey: pendingAttempt.providerCreateKey,
            state: 'Failed', firstSubmittedAt: null, reconciliationRequired: false, lastErrorCode: MODIFICATION_NEVER_SUBMITTED }).session(session).exec();
        const verifiedCancelled = pendingAttempt.stripeStatus === 'canceled' && pendingAttempt.stripePaymentIntentId !== null && pendingAttempt.cancelledAt !== null &&
          await this.actions.exists({ paymentId: payment._id, paymentIntentAttemptId: pendingAttempt._id, kind: 'CancelIntent', state: 'Succeeded', reconciliationRequired: false }).session(session).exec();
        if (!locallyRetired && !verifiedCancelled && !allowPendingAdjustment) fail('A payment is unresolved or belongs to a different payer');
        continue;
      }
      if (payment.state !== 'Succeeded' || !payment.successfulAttemptId) fail('A payment is unresolved or belongs to a different payer');
      const attempt: Stored<PaymentIntentAttemptRecord> | null = await this.attempts.findById(payment.successfulAttemptId).session(session).lean<Stored<PaymentIntentAttemptRecord>>().exec();
      if (!attempt || !attempt.paymentId.equals(payment._id) || attempt.stripeStatus !== 'succeeded' || !attempt.stripePaymentIntentId || !attempt.succeededAt) fail('Successful capture evidence is incomplete');
      let obligated: bigint = 0n;
      for (const refund of refunds.filter((row: Stored<RefundRecord>): boolean => row.paymentId.equals(payment._id))) {
        if (!refund.recipientId.equals(payerId) || refund.currency !== PLATFORM_CURRENCY || !refund.paymentIntentAttemptId.equals(attempt._id) ||
          !Number.isSafeInteger(refund.amountMinor) || refund.amountMinor <= 0) fail('Refund evidence does not match its captured payment');
        // Include failed rows until a deliberate reconciliation resolves the obligation.
        obligated += BigInt(refund.amountMinor);
      }
      if (obligated > BigInt(Number.MAX_SAFE_INTEGER)) fail('Refund obligations exceed safe integer limits');
      balances.push({ paymentId: payment._id.toHexString(), capturedAt: attempt.succeededAt, capturedMinor: payment.amountMinor, obligatedRefundMinor: Number(obligated) });
    }
    if (refunds.some((refund: Stored<RefundRecord>): boolean => !payments.some((payment: Stored<PaymentRecord>): boolean => payment._id.equals(refund.paymentId)))) fail('Refund references an unknown capture');
    return { payments, balances };
  }
}
