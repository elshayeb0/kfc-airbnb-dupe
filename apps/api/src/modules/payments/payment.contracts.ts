import type { TransactionScope } from '../../database/transaction';
import type { BaggagePolicySnapshot, CancellationPolicySnapshot, HotelPolicySnapshot } from './payment-booking-source';
import type { PaymentStatusView } from './payment-rules';
import { BookingKind, HoldInvalidationCause, RefundPolicyBasis, RefundReason, RefundStatus } from './payment.types';

/** PAY-01: create or reconcile payment for one held booking; the server derives owner, amount and deadline. */
export interface BookingPaymentRequest {
    actorId: string;
    bookingKind: BookingKind;
    bookingId: string;
    requestKey: string;
    correlationId: string;
}
/** PAY-01: retry the same logical payment; never restarts the original hold. */
export interface PaymentRetryRequest {
    actorId: string;
    paymentId: string;
    requestKey: string;
    correlationId: string;
}
export interface PaymentReadRequest {
    actorId: string;
    paymentId: string;
}
/** PAY-01: catalog `Payment` read shape; no card data or client secret. */
export interface PaymentRead {
    id: string;
    bookingKind: BookingKind;
    bookingId: string;
    stripePaymentId: string | null;
    amountUsdMinor: number;
    currency: 'USD';
    status: PaymentStatusView;
    holdExpiresAt: Date;
}
export interface PaymentSetup {
    payment: PaymentRead;
    /** PAY-01: transient provider response only; never persist or log this secret. */
    clientSecret: string;
}
/** PAY-02: explicit acceptance of the held policy snapshot identified by its fingerprint. */
export interface PolicyAcceptanceRequest {
    actorId: string;
    bookingKind: BookingKind;
    bookingId: string;
    accepted: true;
    policyFingerprint: string;
    /** Actor- and operation-scoped Idempotency-Key (catalog `IdempotencyHeader`). */
    requestKey: string;
}
export interface BookingPoliciesRequest {
    actorId: string;
    bookingKind: BookingKind;
    bookingId: string;
}
/**
 * PAY-02: catalog `BookingPolicies` plus `policyFingerprint`, which the client must echo when accepting
 * (catalog gap noted for review). Flight bookings carry flight/baggage policies, hotel bookings the hotel policy.
 */
export interface BookingPoliciesRead {
    bookingKind: BookingKind;
    bookingId: string;
    version: number;
    policyFingerprint: string;
    acceptedAt: string | null;
    flightPolicy?: CancellationPolicySnapshot;
    baggagePolicies?: readonly BaggagePolicySnapshot[];
    hotelPolicy?: HotelPolicySnapshot;
}
export interface VerifiedPaymentSuccess {
    paymentId: string;
    paymentIntentAttemptId: string;
    stripePaymentIntentId: string;
    bookingKind: BookingKind;
    bookingId: string;
    amountUsdMinor: number;
    currency: 'USD';
    providerEventOccurredAt: Date;
    verifiedAt: Date;
    stripeEventId: string;
}
export interface RefundRead {
    refundId: string;
    bookingKind: BookingKind;
    bookingId: string;
    amountUsdMinor: number;
    currency: 'USD';
    status: RefundStatus;
    reason: RefundReason;
    invalidationCause: HoldInvalidationCause | null;
    providerStatusVerifiedAt: Date | null;
}
/** PAY-03: catalog `Refund` shape for GET /refunds/:id; status reflects the verified provider result. */
export interface RefundStatusRead {
    id: string;
    bookingKind: BookingKind;
    bookingId: string;
    amountUsdMinor: number;
    currency: 'USD';
    status: RefundStatus;
    updatedAt: Date;
}
/** Read model for all obligations of a booking, not an individual refund resource. */
export interface BookingRefundSummary {
    readonly amountUsdMinor: number;
    readonly refundedUsdMinor: number;
    readonly pendingUsdMinor: number;
    readonly failedUsdMinor: number;
    readonly count: number;
    readonly currency: 'USD';
    readonly status: RefundStatus;
    readonly updatedAt: Date;
}
export interface RefundOwnerReadRequest {
    actorId: string;
    refundId: string;
}
export interface AuthorizedFinancialRead {
    actorId: string;
    bookingKind: BookingKind;
    bookingId: string;
}
/** PAY-03: owning booking operations supply frozen cancellation facts, never a client-selected refund amount. */
export interface TrustedRefundInstruction {
    paymentId: string;
    paymentIntentAttemptId: string;
    bookingKind: BookingKind;
    bookingId: string;
    recipientId: string;
    amountUsdMinor: number;
    currency: 'USD';
    reason: RefundReason;
    invalidationCause: HoldInvalidationCause | null;
    policyBasis: RefundPolicyBasis;
}
/** PAY-03: the booking whose succeeded payment an authorized cancellation refund will reference. */
export interface SucceededBookingPaymentRequest {
    bookingKind: BookingKind;
    bookingId: string;
}
/**
 * PAY-03: only what TrustedRefundInstruction needs from Payments; no Stripe ids, secrets or models. The caller
 * passes `payerId` as `recipientId` after checking it equals the booking owner.
 */
export interface SucceededBookingPayment {
    paymentId: string;
    paymentIntentAttemptId: string;
    payerId: string;
    amountUsdMinor: number;
    currency: 'USD';
}
/** Reuse the payment's one logical operation; conflicting immutable instructions require explicit reconciliation. */
export interface RefundOperations {
    findSucceededBookingPayment(request: SucceededBookingPaymentRequest, scope: TransactionScope): Promise<SucceededBookingPayment | null>;
    requestRefund(instruction: TrustedRefundInstruction, scope: TransactionScope): Promise<RefundRead>;
    readRefund(request: AuthorizedFinancialRead): Promise<RefundStatusRead | null>;
    /** Optional on legacy/test compositions. All adjustment-aware compositions must implement this. */
    readBookingRefundSummary?(request: AuthorizedFinancialRead): Promise<BookingRefundSummary | null>;
}
export interface AdminBookingRefundReader {
    listAdminBookingRefunds(actorId: string, bookings: readonly Readonly<SucceededBookingPaymentRequest>[], scope: TransactionScope): Promise<readonly RefundStatusRead[]>;
}

export const ADMIN_BOOKING_REFUND_READER: unique symbol = Symbol('ADMIN_BOOKING_REFUND_READER');

/** BON-01: a half-open UTC instant range [fromInclusive, toExclusive) chosen by the caller. */
export interface RevenuePeriod {
    readonly fromInclusive: Date;
    readonly toExclusive: Date;
}
/**
 * BON-01: cash facts of one booking inside a period. `succeededUsdMinor` is the payment amount when its successful
 * provider attempt succeeded inside the period (else 0); `refundedUsdMinor` sums its Refunded refunds whose
 * `completedAt` is inside the period. No payer, attempt, refund or Stripe identity leaves Payments.
 */
export interface BookingCashFact {
    /** Internal owning journal identity for an additional capture; omitted for original payments. */
    readonly modificationId?: string;
    readonly bookingKind: BookingKind;
    readonly bookingId: string;
    readonly succeededUsdMinor: number;
    readonly refundedUsdMinor: number;
    readonly paymentSucceededInPeriod: boolean;
}
/** BON-01: the only Payments read the administrator analytics composition uses. Read-only; null scope reads outside a transaction. */
export interface PaymentRevenueReader {
    readBookingCashFacts(period: RevenuePeriod, scope: TransactionScope | null): Promise<readonly BookingCashFact[]>;
}
export const PAYMENT_REVENUE_READER: unique symbol = Symbol('PAYMENT_REVENUE_READER');

/** PAY-01/02/04: payment creation, retry, owner reads and policy acceptance (PAY-INTENT). */
export interface PaymentOperations {
    readBookingPolicies(request: BookingPoliciesRequest): Promise<BookingPoliciesRead | null>;
    acceptBookingPolicies(request: PolicyAcceptanceRequest): Promise<BookingPoliciesRead>;
    createBookingPayment(request: BookingPaymentRequest): Promise<PaymentSetup>;
    retryBookingPayment(request: PaymentRetryRequest): Promise<PaymentSetup>;
    readPayment(request: PaymentReadRequest): Promise<PaymentRead | null>;
}
/** PAY-03: injection token for the narrow RefundOperations export used by Flights/Hotels cancellation workflows. */
export const REFUND_OPERATIONS: unique symbol = Symbol('REFUND_OPERATIONS');

/** ITN-27/PAY-03: successful refunds only, scoped to the booking payer and the caller's snapshot. */
export interface BookingRefundReader {
    readRefundedBookingAmount(request: AuthorizedFinancialRead, scope: TransactionScope): Promise<number>;
}
export const BOOKING_REFUND_READER: unique symbol = Symbol('BOOKING_REFUND_READER');
