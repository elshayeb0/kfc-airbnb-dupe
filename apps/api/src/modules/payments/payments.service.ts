import { PLATFORM_CURRENCY } from '../../platform/money';
import { Inject, Injectable, Logger } from '@nestjs/common';
import { InjectConnection, InjectModel } from '@nestjs/mongoose';
import { ClientSession, Connection, Model, Types } from 'mongoose';
import { runDatabaseTransaction, TransactionScope, transactionSession } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import { HeldBookingPolicies, PAYMENT_BOOKING_SOURCE, PaymentBookingSource, PolicyAcceptanceResult } from './payment-booking-source';
import { assessPaymentEligibility, decideAttemptAction, mayResendProviderKey, PaymentIneligibility, paymentStatusView, providerCreateKey } from './payment-rules';
import type { BookingPaymentRequest, BookingPoliciesRead, BookingPoliciesRequest, PaymentOperations, PaymentRead, PaymentReadRequest, PaymentRetryRequest, PaymentSetup, PolicyAcceptanceRequest } from './payment.contracts';
import { isValidIdempotencyKey, requestFingerprint } from './payment-idempotency';
import type { BookingKind, IdempotentOperation, PaymentIntentAttemptRecord, PaymentRecord, PaymentRequestKeyRecord, PendingPaymentActionRecord } from './payment.types';
import { RetryPolicy, runWithBoundedRetry } from '../../platform/provider-retry';
import { PAYMENT_PROVIDER_RETRY_POLICY } from './provider-retry';
import { modificationPaymentIdentity } from './modification-payment-identity';
import { MODIFICATION_NEVER_SUBMITTED } from './modification-recovery.rules';
import { isRecoverableStripeFailure, PROVIDER_OUTCOME_UNCERTAIN, ProviderPaymentIntent, STRIPE_PAYMENT_GATEWAY, StripeGatewayError, StripePaymentGateway, stripeRetryAfter } from './stripe-gateway';

/** Server clock port so every operation uses one explicit server-selected instant. */
export interface PaymentClock {
  now(): Date;
}
export const PAYMENT_CLOCK: unique symbol = Symbol('PAYMENT_CLOCK');

type Stored<Record> = Record & { readonly _id: Types.ObjectId };

interface HoldTerms {
  readonly amountMinor: number;
  readonly holdExpiresAt: Date;
}

/** A completed setup plus the generation it resolved to (recorded on the request key for replays). */
interface ProvidedSetup {
  readonly setup: PaymentSetup;
  readonly attemptId: Types.ObjectId;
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
  InvalidBookingCurrency: 'The booking does not have EGP transaction provenance; do not pay historical USD records with this release',
  InvalidBookingTotal: 'The booking total is not a payable EGP amount',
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
/** PAY-01: the original provider request has an unknown outcome that must be reconciled before anything is resent. */
function providerReconciliationRequired(): ApiException {
  return new ApiException(409, 'PAYMENT_RECONCILIATION_REQUIRED', 'The payment provider outcome for this payment is uncertain and is being reconciled; do not pay again with a new request');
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
 * links the provider intent. An interruption between (2) and (3) is recovered by repeating (2) with the
 * same key inside the safe resend window; an uncertain outcome (cached 500, rejection, elapsed window) is
 * flagged and never resent. HTTP mutations are also deduplicated by actor-scoped Idempotency-Key records.
 * The PAY-SETTLE handoff rule lives in docs/BACKEND.md (Payments, "PAY-INTENT to PAY-SETTLE handoff").
 *
 * PaymentBookingSource fails closed until approved Flights/Hotels operations exist.
 */
@Injectable()
export class PaymentsService implements PaymentOperations {
  private readonly logger: Logger = new Logger(PaymentsService.name);

  constructor(
    @InjectConnection() private readonly connection: Connection,
    @InjectModel('Payment') private readonly payments: Model<PaymentRecord>,
    @InjectModel('PaymentIntentAttempt') private readonly attempts: Model<PaymentIntentAttemptRecord>,
    @InjectModel('PendingPaymentAction') private readonly actions: Model<PendingPaymentActionRecord>,
    @InjectModel('PaymentRequestKey') private readonly requestKeys: Model<PaymentRequestKeyRecord>,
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
    const actorId: Types.ObjectId | null = parseObjectId(request.actorId);
    const bookingId: Types.ObjectId | null = parseObjectId(request.bookingId);
    if (actorId === null || bookingId === null) throw notFound();
    const record: Stored<PaymentRequestKeyRecord> = await this.claimRequestKey(actorId, 'AcceptPolicies', request.requestKey,
      { bookingKind: request.bookingKind, bookingId: bookingId.toHexString(), accepted: true, policyFingerprint: request.policyFingerprint });
    // The owning domain never overwrites an earlier acceptance, so a replay returns the same snapshot and timestamp.
    const policies: BookingPoliciesRead = await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<BookingPoliciesRead> => {
      const result: PolicyAcceptanceResult = await this.bookings.recordPolicyAcceptance(
        { bookingKind: request.bookingKind, bookingId: request.bookingId, actorId: request.actorId, policyFingerprint: request.policyFingerprint }, scope);
      if (!result.accepted) throw acceptanceFailure(result);
      const owned: BookingPoliciesRead | null = await this.ownedPolicies(request, scope);
      if (owned === null || owned.acceptedAt !== result.acceptedAt) throw reconciliationRequired();
      return owned;
    });
    await this.completeRequestKey(record, null, null);
    return policies;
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
    const record: Stored<PaymentRequestKeyRecord> = await this.claimRequestKey(actorId, 'CreatePayment', request.requestKey, { bookingKind: request.bookingKind, bookingId: bookingId.toHexString() });
    const provided: ProvidedSetup = await this.provideSetup(
      (): Promise<AttemptPlan> => this.prepareForBooking(request, bookingId, actorId, record), request.correlationId);
    await this.completeRequestKey(record, provided.setup.payment.id, provided.attemptId);
    return provided.setup;
  }

  /**
   * FLT-27 internal submission of the already prepared adjustment generation.
   * Uses the existing idempotent provider machinery; never creates a new payment
   * or generation on retry. No controller exposes this operation yet.
   */
  async submitModificationPayment(paymentId: string, actorId: string, correlationId: string): Promise<PaymentSetup> {
    const paymentObjectId: Types.ObjectId | null = parseObjectId(paymentId);
    const ownerObjectId: Types.ObjectId | null = parseObjectId(actorId);
    if (!paymentObjectId || !ownerObjectId) throw notFound();
    const prepare = (): Promise<AttemptPlan> => runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<AttemptPlan> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const payment: Stored<PaymentRecord> | null = await this.payments.findById(paymentObjectId).session(session).lean<Stored<PaymentRecord>>().exec();
      if (!payment || !payment.modificationId || !payment.payerId.equals(ownerObjectId)) throw notFound();
      const identity = modificationPaymentIdentity(payment);
      if (payment.state !== 'Pending' || !payment.activeAttemptId || this.clock.now() >= identity.deadline) throw stateConflict('Modification payment is no longer payable');
      const owner = this.bookings.modificationPayments;
      if (!owner) throw new ApiException(503, 'MODIFICATION_SETTLEMENT_UNAVAILABLE', 'Modification payment integration is not available');
      if (!await owner.authorizeSubmission(identity, scope)) throw stateConflict('Modification is no longer eligible for payment');
      const attempt: Stored<PaymentIntentAttemptRecord> | null = await this.attempts.findById(payment.activeAttemptId).session(session).lean<Stored<PaymentIntentAttemptRecord>>().exec();
      if (!attempt || !attempt.paymentId.equals(payment._id) || !['CreateWithStoredKey', 'ReconcileExisting'].includes(decideAttemptAction(attempt))) throw reconciliationRequired();
      const action = await this.actions.exists({ paymentId: payment._id, paymentIntentAttemptId: attempt._id, kind: 'CreateIntent', operationKey: attempt.providerCreateKey }).session(session).exec();
      if (!action) throw reconciliationRequired();
      return { paymentId: payment._id, attemptId: attempt._id, providerCreateKey: attempt.providerCreateKey, stripePaymentIntentId: attempt.stripePaymentIntentId,
        bookingKind: 'Flight', bookingId: identity.bookingId, amountMinor: identity.amountMinor, holdExpiresAt: identity.deadline };
    });
    const provided: ProvidedSetup = await this.provideSetup(prepare, correlationId);
    // A reservation may be invalidated during provider I/O. Never disclose a
    // usable secret after the owner has rejected the same frozen terms.
    await prepare();
    return provided.setup;
  }

  /** PAY-01: reconcile the same intent; replace only a verified cancellation while the original hold is valid. */
  async retryBookingPayment(request: PaymentRetryRequest): Promise<PaymentSetup> {
    const paymentId: Types.ObjectId | null = parseObjectId(request.paymentId);
    const actorId: Types.ObjectId | null = parseObjectId(request.actorId);
    if (paymentId === null || actorId === null) throw notFound();
    const record: Stored<PaymentRequestKeyRecord> = await this.claimRequestKey(actorId, 'RetryPayment', request.requestKey, { paymentId: paymentId.toHexString() });
    const provided: ProvidedSetup = await this.provideSetup(
      (): Promise<AttemptPlan> => this.prepareForPayment(paymentId, actorId, request.correlationId, record), request.correlationId);
    await this.completeRequestKey(record, paymentId.toHexString(), provided.attemptId);
    return provided.setup;
  }

  /**
   * PAY-01/02: claim the (actor, operation, key) record before any effect. A different canonical request under
   * the same key is a 409 conflict; the same request returns the existing record so the caller can replay.
   * Concurrent identical requests share one record; their effects are deduplicated by the payment invariants.
   */
  private async claimRequestKey(actorId: Types.ObjectId, operation: IdempotentOperation, requestKey: string, input: Readonly<Record<string, string | boolean>>): Promise<Stored<PaymentRequestKeyRecord>> {
    if (!isValidIdempotencyKey(requestKey)) throw new ApiException(400, 'HTTP_400', 'Idempotency-Key must contain 1-128 visible ASCII characters');
    const fingerprint: string = requestFingerprint(operation, input);
    try {
      const [created] = await this.requestKeys.create([{ actorId, operation, requestKey, requestFingerprint: fingerprint, paymentId: null, paymentIntentAttemptId: null, completedAt: null }]);
      if (created !== undefined) return created.toObject<Stored<PaymentRequestKeyRecord>>();
    } catch (error: unknown) {
      if (!isDuplicateKey(error)) throw error;
    }
    const existing: Stored<PaymentRequestKeyRecord> | null = await this.requestKeys.findOne({ actorId, operation, requestKey }).lean<Stored<PaymentRequestKeyRecord>>().exec();
    if (existing === null) throw stateConflict('The idempotency record could not be read; retry the request');
    if (existing.requestFingerprint !== fingerprint) throw stateConflict('This Idempotency-Key was already used for a different request; use a new key');
    return existing;
  }

  /** Record the first completed outcome only (never overwritten): the payment generation a replay must revisit. */
  private async completeRequestKey(record: Stored<PaymentRequestKeyRecord>, paymentId: string | null, attemptId: Types.ObjectId | null): Promise<void> {
    const filter = { _id: record._id, completedAt: null, paymentId: paymentId === null ? null : new Types.ObjectId(paymentId), paymentIntentAttemptId: attemptId };
    await this.requestKeys.updateOne(filter, { $set: { completedAt: this.clock.now() } }).exec();
  }

  /**
   * Replay of a bound create/retry: revisit the recorded generation with every ownership, eligibility and
   * deadline rule rechecked. It never opens a new generation, so one key can never create a second intent.
   */
  private async prepareReplay(record: Stored<PaymentRequestKeyRecord>, actorId: Types.ObjectId, scope: TransactionScope): Promise<AttemptPlan> {
    const paymentId: Types.ObjectId | null = record.paymentId;
    const attemptId: Types.ObjectId | null = record.paymentIntentAttemptId;
    if (paymentId === null || attemptId === null) throw reconciliationRequired();
    const session: ClientSession = transactionSession(this.connection, scope);
    const payment: Stored<PaymentRecord> | null = await this.payments.findById(paymentId).session(session).lean<Stored<PaymentRecord>>().exec();
    if (payment === null || payment.modificationId || !payment.payerId.equals(actorId)) throw notFound();
    const terms: HoldTerms = await this.eligibleTerms(payment.bookingKind, payment.bookingId.toHexString(), actorId.toHexString(), scope);
    if (payment.amountMinor !== terms.amountMinor || payment.currency !== PLATFORM_CURRENCY) throw stateConflict('The booking amount or currency no longer matches the recorded payment; reconciliation is required');
    if (payment.state === 'Succeeded') throw stateConflict('Payment already succeeded for this booking');
    const attempt: Stored<PaymentIntentAttemptRecord> | null = await this.attempts.findById(attemptId).session(session).lean<Stored<PaymentIntentAttemptRecord>>().exec();
    if (attempt === null || !attempt.paymentId.equals(paymentId)) throw reconciliationRequired();
    const decision = decideAttemptAction(attempt);
    if (!payment.activeAttemptId?.equals(attemptId) || decision === 'ReplaceCancelled' || decision === 'AlreadySucceeded') {
      throw stateConflict('This request is bound to a payment intent that is no longer usable; use a new Idempotency-Key to retry');
    }
    return { ...terms, paymentId: payment._id, attemptId, providerCreateKey: attempt.providerCreateKey, stripePaymentIntentId: attempt.stripePaymentIntentId,
      bookingKind: payment.bookingKind, bookingId: payment.bookingId.toHexString() };
  }

  /** Bind the request key in the same transaction as the chosen generation before any provider call. */
  private async bindRequestKey(record: Stored<PaymentRequestKeyRecord>, plan: AttemptPlan, session: ClientSession): Promise<void> {
    const bound = await this.requestKeys.updateOne(
      { _id: record._id, paymentId: null, paymentIntentAttemptId: null, completedAt: null },
      { $set: { paymentId: plan.paymentId, paymentIntentAttemptId: plan.attemptId } }, { session }).exec();
    if (bound.modifiedCount !== 1) throw stateConflict('The payment request changed concurrently; retry the request');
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
      if (payment.currency !== PLATFORM_CURRENCY) throw reconciliationRequired();
      const attemptId: Types.ObjectId | null = payment.successfulAttemptId ?? payment.activeAttemptId;
      const attempt: Stored<PaymentIntentAttemptRecord> | null = attemptId === null ? null
        : await this.attempts.findById(attemptId).session(session).lean<Stored<PaymentIntentAttemptRecord>>().exec();
      if (attemptId !== null && (!attempt || !attempt.paymentId.equals(payment._id))) throw reconciliationRequired();
      // FLT-27: adjustment status is owner-readable, but its deadline comes
      // from the frozen journal terms, never the original confirmed hold.
      if (payment.modificationId) {
        const identity = modificationPaymentIdentity(payment);
        return { id: payment._id.toHexString(), bookingKind: 'Flight', bookingId: identity.bookingId,
          stripePaymentId: attempt?.stripePaymentIntentId ?? null, amountMinor: identity.amountMinor, currency: PLATFORM_CURRENCY,
          status: paymentStatusView(payment.state, attempt), holdExpiresAt: identity.deadline };
      }
      const facts = await this.bookings.readPaymentBookingFacts(payment.bookingKind, payment.bookingId.toHexString(), scope);
      if (facts === null || facts.currency !== payment.currency) throw reconciliationRequired();
      return {
        id: payment._id.toHexString(), bookingKind: payment.bookingKind, bookingId: payment.bookingId.toHexString(),
        stripePaymentId: attempt?.stripePaymentIntentId ?? null, amountMinor: payment.amountMinor, currency: PLATFORM_CURRENCY,
        status: paymentStatusView(payment.state, attempt), holdExpiresAt: new Date(facts.holdExpiresAtEpochSeconds * 1000),
      };
    });
  }

  /** Provider work for a bound generation; a verified cancellation requires a new request key. */
  private async provideSetup(prepare: () => Promise<AttemptPlan>, correlationId: string): Promise<ProvidedSetup> {
    for (let round: number = 1; round <= 2; round += 1) {
      const plan: AttemptPlan = await prepare();
      const intent: ProviderPaymentIntent = await this.obtainIntent(plan, correlationId);
      if (intent.amountMinor !== plan.amountMinor || intent.currency !== PLATFORM_CURRENCY) {
        await this.flagProviderMismatch(plan);
        this.logger.error({ event: 'payment_intent_mismatch', correlationId, paymentId: plan.paymentId.toHexString(), stripePaymentIntentId: intent.id });
        throw new ApiException(502, 'PAYMENT_PROVIDER_MISMATCH', 'The provider intent does not match the payment amount; reconciliation is required');
      }
      await this.recordIntent(plan, intent);
      if (this.clock.now().getTime() >= plan.holdExpiresAt.getTime()) throw ineligible('HoldExpired');
      if (intent.status === 'canceled') continue;
      if (intent.status === 'succeeded') throw stateConflict('Payment already succeeded and awaits verified confirmation');
      this.logger.log({ event: 'payment_intent_ready', correlationId, paymentId: plan.paymentId.toHexString(), paymentIntentAttemptId: plan.attemptId.toHexString(), stripePaymentIntentId: intent.id });
      return {
        attemptId: plan.attemptId,
        setup: {
          payment: {
            id: plan.paymentId.toHexString(), bookingKind: plan.bookingKind, bookingId: plan.bookingId, stripePaymentId: intent.id,
            amountMinor: plan.amountMinor, currency: PLATFORM_CURRENCY, holdExpiresAt: plan.holdExpiresAt,
            status: paymentStatusView('Pending', { stripeStatus: intent.status, lastAttemptOutcome: intent.lastPaymentErrorCode === null ? 'Pending' : 'Failed' }),
          },
          clientSecret: intent.clientSecret,
        },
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

  private prepareForBooking(request: BookingPaymentRequest, bookingId: Types.ObjectId, actorId: Types.ObjectId, record: Stored<PaymentRequestKeyRecord>): Promise<AttemptPlan> {
    return this.rerunOnDuplicate((): Promise<AttemptPlan> => runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<AttemptPlan> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const current: Stored<PaymentRequestKeyRecord> | null = await this.requestKeys.findById(record._id).session(session).lean<Stored<PaymentRequestKeyRecord>>().exec();
      if (current === null) throw reconciliationRequired();
      if (current.paymentIntentAttemptId !== null || current.paymentId !== null) return this.prepareReplay(current, actorId, scope);
      const terms: HoldTerms = await this.eligibleTerms(request.bookingKind, request.bookingId, request.actorId, scope);
      const existing: Stored<PaymentRecord> | null = await this.payments.findOne({ bookingKind: request.bookingKind, bookingId, modificationId: null }).session(session).lean<Stored<PaymentRecord>>().exec();
      const plan: AttemptPlan = existing === null
        ? await this.openPayment(request.bookingKind, bookingId, actorId, terms, request.correlationId, session)
        : await this.usableAttempt(existing, actorId, terms, request.correlationId, session);
      await this.bindRequestKey(current, plan, session);
      return plan;
    }));
  }

  private prepareForPayment(paymentId: Types.ObjectId, actorId: Types.ObjectId, correlationId: string, record: Stored<PaymentRequestKeyRecord>): Promise<AttemptPlan> {
    return this.rerunOnDuplicate((): Promise<AttemptPlan> => runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<AttemptPlan> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const current: Stored<PaymentRequestKeyRecord> | null = await this.requestKeys.findById(record._id).session(session).lean<Stored<PaymentRequestKeyRecord>>().exec();
      if (current === null) throw reconciliationRequired();
      if (current.paymentIntentAttemptId !== null || current.paymentId !== null) return this.prepareReplay(current, actorId, scope);
      const payment: Stored<PaymentRecord> | null = await this.payments.findById(paymentId).session(session).lean<Stored<PaymentRecord>>().exec();
      if (payment === null || payment.modificationId || !payment.payerId.equals(actorId)) throw notFound();
      const terms: HoldTerms = await this.eligibleTerms(payment.bookingKind, payment.bookingId.toHexString(), actorId.toHexString(), scope);
      const plan: AttemptPlan = await this.usableAttempt(payment, actorId, terms, correlationId, session);
      await this.bindRequestKey(current, plan, session);
      return plan;
    }));
  }

  /** PAY-01/02/04: trusted owner, amount and original deadline, rechecked with fresh server time on every transaction attempt. */
  private async eligibleTerms(bookingKind: BookingKind, bookingId: string, actorId: string, scope: TransactionScope): Promise<HoldTerms> {
    const facts = await this.bookings.readPaymentBookingFacts(bookingKind, bookingId, scope);
    if (facts === null || facts.bookingKind !== bookingKind || facts.bookingId !== bookingId) throw notFound();
    const eligibility = assessPaymentEligibility(facts, actorId, epochSeconds(this.clock.now()));
    if (!eligibility.eligible) throw ineligible(eligibility.reason);
    return { amountMinor: eligibility.amountMinor, holdExpiresAt: eligibility.holdExpiresAt };
  }

  private async openPayment(bookingKind: BookingKind, bookingId: Types.ObjectId, actorId: Types.ObjectId, terms: HoldTerms, correlationId: string, session: ClientSession): Promise<AttemptPlan> {
    const paymentId: Types.ObjectId = new Types.ObjectId();
    const attemptId: Types.ObjectId = new Types.ObjectId();
    await this.payments.create([{
      _id: paymentId, bookingKind, bookingId, payerId: actorId, amountMinor: terms.amountMinor, currency: PLATFORM_CURRENCY,
      state: 'Pending', activeAttemptId: attemptId, successfulAttemptId: null, revision: 0,
    }], { session });
    const key: string = await this.insertGeneration(paymentId, attemptId, 1, correlationId, session);
    return { ...terms, paymentId, attemptId, providerCreateKey: key, stripePaymentIntentId: null, bookingKind, bookingId: bookingId.toHexString() };
  }

  private async usableAttempt(payment: Stored<PaymentRecord>, actorId: Types.ObjectId, terms: HoldTerms, correlationId: string, session: ClientSession): Promise<AttemptPlan> {
    if (!payment.payerId.equals(actorId)) throw notFound();
    if (payment.amountMinor !== terms.amountMinor || payment.currency !== PLATFORM_CURRENCY) throw stateConflict('The booking amount or currency no longer matches the recorded payment; reconciliation is required');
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
    let submitted: boolean = false;
    const call: () => Promise<ProviderPaymentIntent> = linkedIntentId === null
      ? async (): Promise<ProviderPaymentIntent> => {
        await this.prepareProviderSubmission(plan);
        if (this.clock.now().getTime() >= plan.holdExpiresAt.getTime()) throw ineligible('HoldExpired');
        submitted = true;
        return this.stripe.createPaymentIntent({
          idempotencyKey: plan.providerCreateKey, amountMinor: plan.amountMinor, currency: PLATFORM_CURRENCY,
          metadata: { paymentId: plan.paymentId.toHexString(), paymentIntentAttemptId: plan.attemptId.toHexString(), bookingKind: plan.bookingKind, bookingId: plan.bookingId },
        });
      }
      : (): Promise<ProviderPaymentIntent> => this.stripe.retrievePaymentIntent(linkedIntentId);
    let tries: number = 0;
    const context = { correlationId, paymentId: plan.paymentId.toHexString(), paymentIntentAttemptId: plan.attemptId.toHexString() };
    try {
      return await runWithBoundedRetry((): Promise<ProviderPaymentIntent> => { tries += 1; return call(); }, isRecoverableStripeFailure, stripeRetryAfter, this.retryPolicy,
        (attempt: number, error: unknown, waitMilliseconds: number): void => { this.logger.warn({ event: 'payment_provider_retry', ...context, attempt, waitMilliseconds, code: error instanceof StripeGatewayError ? error.code : 'unknown' }); });
    } catch (error: unknown) {
      if (!(error instanceof StripeGatewayError)) {
        if (submitted && this.clock.now().getTime() >= plan.holdExpiresAt.getTime()) {
          await this.recordProviderFailure(plan, 'provider_outcome_uncertain', tries, true);
        }
        throw error;
      }
      const expiredAfterSubmission: boolean = submitted && this.clock.now().getTime() >= plan.holdExpiresAt.getTime();
      await this.recordProviderFailure(plan, error.code, tries, !error.recoverable || expiredAfterSubmission);
      if (expiredAfterSubmission && error.recoverable) throw ineligible('HoldExpired');
      this.logger.error({ event: 'payment_provider_failed', ...context, attempts: tries, code: error.code, recoverable: error.recoverable });
      if (error.code === PROVIDER_OUTCOME_UNCERTAIN) throw providerReconciliationRequired();
      if (error.recoverable) throw new ApiException(503, 'PAYMENT_PROVIDER_UNAVAILABLE', 'The payment provider is unavailable; retry before the hold expires');
      throw new ApiException(502, 'PAYMENT_PROVIDER_REJECTED', 'The payment provider rejected the request; reconciliation is required');
    }
  }

  /**
   * PAY-01 (review point 2): durably record a conservative first-submission time BEFORE the first external create
   * (never replaced afterwards), so the stored key's Stripe retention window is known even if the response is
   * lost. Past the safe window the key is never resent: the action is flagged and the outcome must be reconciled.
   */
  private async prepareProviderSubmission(plan: AttemptPlan): Promise<void> {
    const now: Date = this.clock.now();
    // First submission and local retirement race on the same action document.
    await this.actions.updateOne({ operationKey: plan.providerCreateKey, firstSubmittedAt: null, state: 'Pending', reconciliationRequired: false }, { $set: { firstSubmittedAt: now } }).exec();
    const action: Stored<PendingPaymentActionRecord> | null = await this.actions.findOne({ operationKey: plan.providerCreateKey }).lean<Stored<PendingPaymentActionRecord>>().exec();
    if (action?.lastErrorCode === MODIFICATION_NEVER_SUBMITTED) throw stateConflict('Modification payment expired before provider submission');
    if (action === null || action.firstSubmittedAt === null) throw reconciliationRequired();
    // An uncertain or rejected earlier outcome (for example a cached 500) is never resent with this or a new key.
    if (action.reconciliationRequired) throw providerReconciliationRequired();
    if (this.clock.now().getTime() >= plan.holdExpiresAt.getTime()) throw ineligible('HoldExpired');
    if (!mayResendProviderKey(action.firstSubmittedAt, now)) {
      await this.actions.updateOne({ _id: action._id, state: 'Pending' }, { $set: { reconciliationRequired: true, lastErrorCode: 'provider_key_retention_elapsed' } }).exec();
      throw providerReconciliationRequired();
    }
  }

  /**
   * Keeps the CreateIntent action pending and visible. A transient failure leaves it resendable with the same key
   * inside the safe window; an uncertain or rejected outcome is flagged and left for reconciliation (PAY-SETTLE).
   */
  private async recordProviderFailure(plan: AttemptPlan, code: string, tries: number, needsReconciliation: boolean): Promise<void> {
    await this.actions.updateOne(
      { operationKey: plan.providerCreateKey, state: 'Pending', ...(needsReconciliation ? {} : { reconciliationRequired: false }) },
      { $set: { lastErrorCode: code, lastAttemptAt: this.clock.now(), ...(needsReconciliation ? { reconciliationRequired: true } : {}) }, $inc: { attemptCount: tries } }).exec();
  }

  /** PAY-01: a mismatched provider response must remain visible for manual reconciliation. */
  private async flagProviderMismatch(plan: AttemptPlan): Promise<void> {
    const action = await this.actions.updateOne(
      { operationKey: plan.providerCreateKey },
      { $set: { state: 'Pending', reconciliationRequired: true, lastErrorCode: 'provider_amount_mismatch', lastAttemptAt: this.clock.now() } }).exec();
    if (action.matchedCount !== 1) throw reconciliationRequired();
  }

  /** Links the provider intent to its generation. A succeeded status is left to verified settlement (PAY-SETTLE). */
  private async recordIntent(plan: AttemptPlan, intent: ProviderPaymentIntent): Promise<void> {
    const reconciled: boolean = await runDatabaseTransaction(this.connection, async (scope: TransactionScope): Promise<boolean> => {
      const session: ClientSession = transactionSession(this.connection, scope);
      const attempt: Stored<PaymentIntentAttemptRecord> | null = await this.attempts.findById(plan.attemptId).session(session).lean<Stored<PaymentIntentAttemptRecord>>().exec();
      if (attempt === null || (attempt.stripePaymentIntentId !== null && attempt.stripePaymentIntentId !== intent.id)) throw reconciliationRequired();
      const actionState: Stored<PendingPaymentActionRecord> | null = await this.actions.findOne({ operationKey: plan.providerCreateKey }).session(session).lean<Stored<PendingPaymentActionRecord>>().exec();
      if (actionState === null) throw reconciliationRequired();
      if (actionState.reconciliationRequired) {
        const preserved = await this.attempts.updateOne(
          { _id: attempt._id, revision: attempt.revision },
          { $set: { stripePaymentIntentId: intent.id }, $inc: { revision: 1 } }, { session }).exec();
        if (preserved.modifiedCount !== 1) throw stateConflict('Payment changed concurrently; retry the request');
        return false;
      }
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
      const action = await this.actions.updateOne(
        { operationKey: plan.providerCreateKey, reconciliationRequired: false },
        { $set: { state: 'Succeeded', lastAttemptAt: now, lastErrorCode: null }, $inc: { attemptCount: 1 } }, { session }).exec();
      if (action.modifiedCount !== 1) throw providerReconciliationRequired();
      return true;
    });
    if (!reconciled) throw providerReconciliationRequired();
  }
}
