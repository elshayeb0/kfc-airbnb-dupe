import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import { HeldBookingPolicies, PAYMENT_BOOKING_SOURCE, PaymentBookingSource, PolicyAcceptanceResult } from './payment-booking-source';
import { assessPaymentEligibility, decideAttemptAction, PaymentIneligibility, paymentStatusView, providerCreateKey } from './payment-rules';
import type { BookingPaymentRequest, BookingPoliciesRead, BookingPoliciesRequest, PaymentOperations, PaymentRead, PaymentReadRequest, PaymentRetryRequest, PaymentSetup, PolicyAcceptanceRequest } from './payment.contracts';
import type { BookingKind, PaymentIntentAttemptRecord, PaymentRecord, PendingPaymentActionRecord } from './payment.types';
import { PAYMENT_PROVIDER_RETRY_POLICY, RetryPolicy, runWithBoundedRetry } from './provider-retry';
import { isRecoverableStripeFailure, ProviderPaymentIntent, STRIPE_PAYMENT_GATEWAY, StripeGatewayError, StripePaymentGateway, stripeRetryAfter } from './stripe-gateway';

/** Server clock port so every operation uses one explicit server-selected instant. */
export interface PaymentClock {
  now(): Date;
}
export const PAYMENT_CLOCK: unique symbol = Symbol('PAYMENT_CLOCK');

type Stored<Record> = Record & { readonly _id: Types.ObjectId };

interface HoldTerms {
  readonly amountUsdMinor: number;
  readonly holdExpiresAt: Date;
}

/** One intent generation ready for provider work outside any database transaction. */
interface AttemptPlan extends HoldTerms {
  readonly paymentId: Types.ObjectId;
  readonly attemptId: Types.ObjectId;
  readonly providerCreateKey: string;
  readonly stripePaymentIntentId: string | null;
  readonly bookingKind: BookingKind;
  readonly bookingId: string;
}

const objectIdPattern: RegExp = /^[0-9a-f]{24}$/i;
const ineligibilityMessages: Readonly<Record<Exclude<PaymentIneligibility, 'NotBookingOwner'>, string>> = {
  BookingNotPendingPayment: 'Only a Pending Payment booking can be paid',
  BookingInvalidated: 'The booking hold is no longer valid because its inventory was released',
  HoldExpired: 'The booking hold has expired; payment can no longer be created or retried',
  PolicyNotAccepted: 'Accept the booking policies before paying',
  InvalidBookingTotal: 'The booking total is not a payable USD amount',
};

function parseObjectId(value: string): Types.ObjectId | null {
  return objectIdPattern.test(value) ? new Types.ObjectId(value) : null;
}
function epochSeconds(instant: Date): number {
  return Math.floor(instant.getTime() / 1000);
}
function isDuplicateKey(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}
function notFound(): ApiException {
  return new ApiException(404, 'NOT_FOUND', 'Payment or booking not found');
}
function stateConflict(message: string): ApiException {
  return new ApiException(409, 'STATE_CONFLICT', message);
}
function reconciliationRequired(): ApiException {
  return stateConflict('Payment records are inconsistent with the booking or provider; reconciliation is required');
}
function ineligible(reason: PaymentIneligibility): ApiException {
  return reason === 'NotBookingOwner' ? notFound() : stateConflict(ineligibilityMessages[reason]);
}
/** PAY-02: expose only the policies belonging to the booking kind. */
function toPoliciesRead(held: HeldBookingPolicies): BookingPoliciesRead {
  const base = { bookingKind: held.bookingKind, bookingId: held.bookingId, version: held.version, policyFingerprint: held.policyFingerprint, acceptedAt: held.acceptedAt };
  if (held.bookingKind === 'Flight') {
    if (held.flightPolicy === null) throw reconciliationRequired();
    return { ...base, flightPolicy: held.flightPolicy, baggagePolicies: held.baggagePolicies };
  }
  if (held.hotelPolicy === null) throw reconciliationRequired();
  return { ...base, hotelPolicy: held.hotelPolicy };
}
function acceptanceFailure(result: Extract<PolicyAcceptanceResult, { accepted: false }>): ApiException {
  if (result.reason === 'BookingNotFound') return notFound();
  if (result.reason === 'FingerprintMismatch') return stateConflict('The booking policies changed; review them again before accepting');
  return stateConflict('The booking can no longer accept policies');
}

/**
 * PAY-01/02/04 (PAY-INTENT): accepted-policy Stripe test payment creation and retry.
 *
 * Flow: (1) a database transaction reads trusted booking facts, checks eligibility and records the
 * logical payment, intent generation and durable CreateIntent action; (2) the provider call runs
 * outside any transaction with the generation's stored idempotency key; (3) a second transaction
 * links the provider intent. An interruption between (2) and (3) is recovered by repeating (2) with
 * the same key, which returns the same intent, so no second charge can be created. Stripe keeps
 * idempotency keys for at least 24 hours, far longer than the fixed ten-minute hold.
 *
 * Not yet registered in PaymentsModule: wiring, the controller and the concrete Stripe adapter await
 * Ziad's approval, and PaymentBookingSource awaits approved Flights/Hotels operations.
 */
@Injectable()
export class PaymentsService implements PaymentOperations {
  private readonly logger: Logger = new Logger(PaymentsService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel('Payment') private readonly payments: Model<PaymentRecord>,
    @InjectModel('PaymentIntentAttempt') private readonly attempts: Model<PaymentIntentAttemptRecord>,
    @InjectModel('PendingPaymentAction') private readonly actions: Model<PendingPaymentActionRecord>,
    @Inject(PAYMENT_BOOKING_SOURCE) private readonly bookings: PaymentBookingSource,
    @Inject(STRIPE_PAYMENT_GATEWAY) private readonly stripe: StripePaymentGateway,
    @Inject(PAYMENT_CLOCK) private readonly clock: PaymentClock,
    @Inject(PAYMENT_PROVIDER_RETRY_POLICY) private readonly retryPolicy: RetryPolicy,
  ) {}

  /**
   * PAY-02: record explicit acceptance of the held snapshot through the owning booking domain,
   * which timestamps it with its own server clock; Payments supplies no acceptance time.
   */
  async acceptBookingPolicies(request: PolicyAcceptanceRequest): Promise<BookingPoliciesRead> {
    if (request.accepted !== true) throw new ApiException(400, 'HTTP_400', 'Policy acceptance must be explicit (accepted: true)');
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<BookingPoliciesRead> => {
      const result: PolicyAcceptanceResult = await this.bookings.recordPolicyAcceptance(
        { bookingKind: request.bookingKind, bookingId: request.bookingId, actorId: request.actorId, policyFingerprint: request.policyFingerprint }, scope);
      if (!result.accepted) throw acceptanceFailure(result);
      const policies: BookingPoliciesRead | null = await this.ownedPolicies(request, scope);
      if (policies === null || policies.acceptedAt !== result.acceptedAt) throw reconciliationRequired();
      return policies;
    });
  }

  /** PAY-02: owner-only held policy snapshot; returns null for missing or foreign bookings. */
  async readBookingPolicies(request: BookingPoliciesRequest): Promise<BookingPoliciesRead | null> {
    return runDatabaseTransaction(this.connection, (scope: TransactionScope): Promise<BookingPoliciesRead | null> => this.ownedPolicies(request, scope));
  }

  private async ownedPolicies(request: BookingPoliciesRequest, scope: TransactionScope): Promise<BookingPoliciesRead | null> {
    const held: HeldBookingPolicies | null = await this.bookings.readHeldPolicies(request.bookingKind, request.bookingId, scope);
    if (held === null || held.ownerId !== request.actorId || held.bookingKind !== request.bookingKind || held.bookingId !== request.bookingId) return null;
    return toPoliciesRead(held);
  }

  /** PAY-01/04: create, or idempotently return, the one logical payment for a held booking. */
  async createBookingPayment(request: BookingPaymentRequest): Promise<PaymentSetup> {
    const bookingId: Types.ObjectId | null = parseObjectId(request.bookingId);
    const actorId: Types.ObjectId | null = parseObjectId(request.actorId);
    if (bookingId === null || actorId === null) throw notFound();
    return this.provideSetup((): Promise<AttemptPlan> => this.prepareForBooking(request, bookingId, actorId), request.correlationId);
  }

  /** PAY-01: reconcile the same intent; replace only a verified cancellation while the original hold is valid. */
  async retryBookingPayment(request: PaymentRetryRequest): Promise<PaymentSetup> {
    const paymentId: Types.ObjectId | null = parseObjectId(request.paymentId);
    const actorId: Types.ObjectId | null = parseObjectId(request.actorId);
    if (paymentId === null || actorId === null) throw notFound();
    return this.provideSetup((): Promise<AttemptPlan> => this.prepareForPayment(paymentId, actorId, request.correlationId), request.correlationId);
  }

  /** PAY-01: owner-only normalized payment read; returns null for missing or foreign payments. */
  async readPayment(request: PaymentReadRequest): Promise<PaymentRead | null> {
    const paymentId: Types.ObjectId | null = parseObjectId(request.paymentId);
    const actorId: Types.ObjectId | null = parseObjectId(request.actorId);
    if (paymentId === null || actorId === null) return null;
    return runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<PaymentRead | null> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const payment: Stored<PaymentRecord> | null = await this.payments.findById(paymentId).session(session).lean<Stored<PaymentRecord>>().exec();
      if (payment === null || !payment.payerId.equals(actorId)) return null;
      const attemptId: Types.ObjectId | null = payment.successfulAttemptId ?? payment.activeAttemptId;
      const attempt: Stored<PaymentIntentAttemptRecord> | null = attemptId === null ? null
        : await this.attempts.findById(attemptId).session(session).lean<Stored<PaymentIntentAttemptRecord>>().exec();
      const facts = await this.bookings.readPaymentBookingFacts(payment.bookingKind, payment.bookingId.toHexString(), scope);
      if (facts === null) throw reconciliationRequired();
      return {
        id: payment._id.toHexString(), bookingKind: payment.bookingKind, bookingId: payment.bookingId.toHexString(),
        stripePaymentId: attempt?.stripePaymentIntentId ?? null, amountUsdMinor: payment.amountUsdMinor, currency: 'USD',
        status: paymentStatusView(payment.state, attempt), holdExpiresAt: new Date(facts.holdExpiresAtEpochSeconds * 1000),
      };
    });
  }

  /** Provider work for one prepared generation; a verified cancellation leads to one replacement round. */
  private async provideSetup(prepare: () => Promise<AttemptPlan>, correlationId: string): Promise<PaymentSetup> {
    for (let round: number = 1; round <= 2; round += 1) {
      const plan: AttemptPlan = await prepare();
      const intent: ProviderPaymentIntent = await this.obtainIntent(plan, correlationId);
      if (intent.amountUsdMinor !== plan.amountUsdMinor || intent.currency !== 'USD') {
        this.logger.error({ event: 'payment_intent_mismatch', correlationId, paymentId: plan.paymentId.toHexString(), stripePaymentIntentId: intent.id });
        throw new ApiException(502, 'PAYMENT_PROVIDER_MISMATCH', 'The provider intent does not match the payment amount; reconciliation is required');
      }
      await this.recordIntent(plan, intent);
      if (intent.status === 'canceled') continue;
      if (intent.status === 'succeeded') throw stateConflict('Payment already succeeded and awaits verified confirmation');
      this.logger.log({ event: 'payment_intent_ready', correlationId, paymentId: plan.paymentId.toHexString(), paymentIntentAttemptId: plan.attemptId.toHexString(), stripePaymentIntentId: intent.id });
      return {
        payment: {
          id: plan.paymentId.toHexString(), bookingKind: plan.bookingKind, bookingId: plan.bookingId, stripePaymentId: intent.id,
          amountUsdMinor: plan.amountUsdMinor, currency: 'USD', holdExpiresAt: plan.holdExpiresAt,
          status: paymentStatusView('Pending', { stripeStatus: intent.status, lastAttemptOutcome: intent.lastPaymentErrorCode === null ? 'Pending' : 'Failed' }),
        },
        clientSecret: intent.clientSecret,
      };
    }
    throw stateConflict('The provider cancelled the replacement payment intent; retry the payment');
  }

  /** Concurrent first payments race on the unique booking index; the loser rereads the winner once. */
  private async rerunOnDuplicate(operation: () => Promise<AttemptPlan>): Promise<AttemptPlan> {
    try {
      return await operation();
    } catch (error: unknown) {
      if (!isDuplicateKey(error)) throw error;
      return operation();
    }
  }

  private prepareForBooking(request: BookingPaymentRequest, bookingId: Types.ObjectId, actorId: Types.ObjectId): Promise<AttemptPlan> {
    return this.rerunOnDuplicate((): Promise<AttemptPlan> => runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<AttemptPlan> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const terms: HoldTerms = await this.eligibleTerms(request.bookingKind, request.bookingId, request.actorId, scope);
      const existing: Stored<PaymentRecord> | null = await this.payments.findOne({ bookingKind: request.bookingKind, bookingId }).session(session).lean<Stored<PaymentRecord>>().exec();
      if (existing === null) return this.openPayment(request.bookingKind, bookingId, actorId, terms, request.correlationId, session);
      return this.usableAttempt(existing, actorId, terms, request.correlationId, session);
    }));
  }

  private prepareForPayment(paymentId: Types.ObjectId, actorId: Types.ObjectId, correlationId: string): Promise<AttemptPlan> {
    return this.rerunOnDuplicate((): Promise<AttemptPlan> => runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<AttemptPlan> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const payment: Stored<PaymentRecord> | null = await this.payments.findById(paymentId).session(session).lean<Stored<PaymentRecord>>().exec();
      if (payment === null || !payment.payerId.equals(actorId)) throw notFound();
      const terms: HoldTerms = await this.eligibleTerms(payment.bookingKind, payment.bookingId.toHexString(), actorId.toHexString(), scope);
      return this.usableAttempt(payment, actorId, terms, correlationId, session);
    }));
  }

  /** PAY-01/02/04: trusted owner, amount and original deadline, rechecked with fresh server time on every transaction attempt. */
  private async eligibleTerms(bookingKind: BookingKind, bookingId: string, actorId: string, scope: TransactionScope): Promise<HoldTerms> {
    const facts = await this.bookings.readPaymentBookingFacts(bookingKind, bookingId, scope);
    if (facts === null || facts.bookingKind !== bookingKind || facts.bookingId !== bookingId) throw notFound();
    const eligibility = assessPaymentEligibility(facts, actorId, epochSeconds(this.clock.now()));
    if (!eligibility.eligible) throw ineligible(eligibility.reason);
    return { amountUsdMinor: eligibility.amountUsdMinor, holdExpiresAt: eligibility.holdExpiresAt };
  }

  private async openPayment(bookingKind: BookingKind, bookingId: Types.ObjectId, actorId: Types.ObjectId, terms: HoldTerms, correlationId: string, session: ClientSession): Promise<AttemptPlan> {
    const paymentId: Types.ObjectId = new Types.ObjectId();
    const attemptId: Types.ObjectId = new Types.ObjectId();
    await this.payments.create([{
      _id: paymentId, bookingKind, bookingId, payerId: actorId, amountUsdMinor: terms.amountUsdMinor, currency: 'USD',
      state: 'Pending', activeAttemptId: attemptId, successfulAttemptId: null, revision: 0,
    }], { session });
    const key: string = await this.insertGeneration(paymentId, attemptId, 1, correlationId, session);
    return { ...terms, paymentId, attemptId, providerCreateKey: key, stripePaymentIntentId: null, bookingKind, bookingId: bookingId.toHexString() };
  }

  private async usableAttempt(payment: Stored<PaymentRecord>, actorId: Types.ObjectId, terms: HoldTerms, correlationId: string, session: ClientSession): Promise<AttemptPlan> {
    if (!payment.payerId.equals(actorId)) throw notFound();
    if (payment.amountUsdMinor !== terms.amountUsdMinor) throw stateConflict('The booking amount no longer matches the recorded payment amount; reconciliation is required');
    if (payment.state === 'Succeeded') throw stateConflict('Payment already succeeded for this booking');
    if (payment.activeAttemptId === null) throw reconciliationRequired();
    const attempt: Stored<PaymentIntentAttemptRecord> | null = await this.attempts.findById(payment.activeAttemptId).session(session).lean<Stored<PaymentIntentAttemptRecord>>().exec();
    if (attempt === null) throw reconciliationRequired();
    const base = { ...terms, paymentId: payment._id, bookingKind: payment.bookingKind, bookingId: payment.bookingId.toHexString() };
    switch (decideAttemptAction(attempt)) {
      case 'AlreadySucceeded':
        throw stateConflict('Payment already succeeded and awaits verified confirmation');
      case 'ReplaceCancelled': {
        const attemptId: Types.ObjectId = new Types.ObjectId();
        const moved = await this.payments.updateOne(
          { _id: payment._id, revision: payment.revision, activeAttemptId: attempt._id },
          { $set: { activeAttemptId: attemptId }, $inc: { revision: 1 } }, { session }).exec();
        if (moved.modifiedCount !== 1) throw stateConflict('Payment changed concurrently; retry the request');
        const key: string = await this.insertGeneration(payment._id, attemptId, attempt.sequence + 1, correlationId, session);
        return { ...base, attemptId, providerCreateKey: key, stripePaymentIntentId: null };
      }
      case 'CreateWithStoredKey':
      case 'ReconcileExisting':
        return { ...base, attemptId: attempt._id, providerCreateKey: attempt.providerCreateKey, stripePaymentIntentId: attempt.stripePaymentIntentId };
    }
  }

  /** Durable intent generation plus its CreateIntent action, keyed by the provider idempotency key. */
  private async insertGeneration(paymentId: Types.ObjectId, attemptId: Types.ObjectId, sequence: number, correlationId: string, session: ClientSession): Promise<string> {
    const key: string = providerCreateKey(paymentId.toHexString(), sequence);
    await this.attempts.create([{
      _id: attemptId, paymentId, sequence, stripePaymentIntentId: null, stripeStatus: null, providerCreateKey: key,
      lastAttemptOutcome: null, lastErrorCode: null, succeededAt: null, cancelledAt: null, revision: 0,
    }], { session });
    await this.actions.create([{
      paymentId, paymentIntentAttemptId: attemptId, refundId: null, kind: 'CreateIntent', operationKey: key, state: 'Pending',
      attemptCount: 0, nextAttemptAt: null, leaseToken: null, leaseUntil: null, leaseGeneration: 0, lastErrorCode: null,
      correlationId, firstSubmittedAt: null, lastAttemptAt: null, reconciliationRequired: false,
    }], { session });
    return key;
  }

  /** Provider call outside transactions: create with the stored key or retrieve the linked intent, with bounded retries. */
  private async obtainIntent(plan: AttemptPlan, correlationId: string): Promise<ProviderPaymentIntent> {
    const linkedIntentId: string | null = plan.stripePaymentIntentId;
    const call: () => Promise<ProviderPaymentIntent> = linkedIntentId === null
      ? (): Promise<ProviderPaymentIntent> => this.stripe.createPaymentIntent({
        idempotencyKey: plan.providerCreateKey, amountUsdMinor: plan.amountUsdMinor, currency: 'USD',
        metadata: { paymentId: plan.paymentId.toHexString(), paymentIntentAttemptId: plan.attemptId.toHexString(), bookingKind: plan.bookingKind, bookingId: plan.bookingId },
      })
      : (): Promise<ProviderPaymentIntent> => this.stripe.retrievePaymentIntent(linkedIntentId);
    let tries: number = 0;
    const context = { correlationId, paymentId: plan.paymentId.toHexString(), paymentIntentAttemptId: plan.attemptId.toHexString() };
    try {
      return await runWithBoundedRetry((): Promise<ProviderPaymentIntent> => { tries += 1; return call(); }, isRecoverableStripeFailure, stripeRetryAfter, this.retryPolicy,
        (attempt: number, error: unknown, waitMilliseconds: number): void => { this.logger.warn({ event: 'payment_provider_retry', ...context, attempt, waitMilliseconds, code: error instanceof StripeGatewayError ? error.code : 'unknown' }); });
    } catch (error: unknown) {
      if (!(error instanceof StripeGatewayError)) throw error;
      await this.recordProviderFailure(plan, error.code, tries);
      this.logger.error({ event: 'payment_provider_failed', ...context, attempts: tries, code: error.code, recoverable: error.recoverable });
      if (error.recoverable) throw new ApiException(503, 'PAYMENT_PROVIDER_UNAVAILABLE', 'The payment provider is unavailable; retry before the hold expires');
      throw new ApiException(502, 'PAYMENT_PROVIDER_REJECTED', 'The payment provider rejected the request; reconciliation is required');
    }
  }

  /** Keeps the CreateIntent action pending and visible for reconciliation; a later call reuses the same key. */
  private async recordProviderFailure(plan: AttemptPlan, code: string, tries: number): Promise<void> {
    await this.actions.updateOne(
      { operationKey: plan.providerCreateKey, state: 'Pending' },
      { $set: { lastErrorCode: code, lastAttemptAt: this.clock.now(), reconciliationRequired: true }, $inc: { attemptCount: tries } }).exec();
  }

  /** Links the provider intent to its generation. A succeeded status is left to verified settlement (PAY-SETTLE). */
  private async recordIntent(plan: AttemptPlan, intent: ProviderPaymentIntent): Promise<void> {
    await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<void> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const attempt: Stored<PaymentIntentAttemptRecord> | null = await this.attempts.findById(plan.attemptId).session(session).lean<Stored<PaymentIntentAttemptRecord>>().exec();
      if (attempt === null || (attempt.stripePaymentIntentId !== null && attempt.stripePaymentIntentId !== intent.id)) throw reconciliationRequired();
      const now: Date = this.clock.now();
      const changes: Partial<PaymentIntentAttemptRecord> = { stripePaymentIntentId: intent.id };
      if (intent.status !== 'succeeded' && attempt.stripeStatus !== 'succeeded') {
        Object.assign(changes, {
          stripeStatus: intent.status,
          lastAttemptOutcome: intent.lastPaymentErrorCode === null ? 'Pending' : 'Failed',
          lastErrorCode: intent.lastPaymentErrorCode,
          ...(intent.status === 'canceled' && attempt.cancelledAt === null ? { cancelledAt: now } : {}),
        });
      }
      const linked = await this.attempts.updateOne({ _id: attempt._id, revision: attempt.revision }, { $set: changes, $inc: { revision: 1 } }, { session }).exec();
      if (linked.modifiedCount !== 1) throw stateConflict('Payment changed concurrently; retry the request');
      await this.actions.updateOne(
        { operationKey: plan.providerCreateKey, state: { $ne: 'Succeeded' } },
        { $set: { state: 'Succeeded', lastAttemptAt: now, lastErrorCode: null, reconciliationRequired: false }, $inc: { attemptCount: 1 } }, { session }).exec();
      await this.actions.updateOne({ operationKey: plan.providerCreateKey, firstSubmittedAt: null }, { $set: { firstSubmittedAt: now } }, { session }).exec();
    });
  }
}
