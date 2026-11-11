import type { TransactionScope } from '../../database/transaction';
import { BookingKind, HoldInvalidationCause, PaymentIntentStatus, RefundPolicyBasis, RefundReason, RefundStatus } from './payment.types';

export interface BookingPaymentRequest {
    actorId: string;
    bookingKind: BookingKind;
    bookingId: string;
    requestKey: string;
}
export interface PaymentRead {
    paymentId: string;
    bookingKind: BookingKind;
    bookingId: string;
    amountUsdMinor: number;
    currency: 'USD';
    state: 'Pending' | 'Succeeded';
    attemptStatus: PaymentIntentStatus | null;
}
export interface PaymentSetup {
    payment: PaymentRead;
    /** PAY-01: transient provider response only; never persist or log this secret. */
    clientSecret: string;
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
/** Reuse the payment's one logical operation; conflicting immutable instructions require explicit reconciliation. */
export interface RefundOperations {
    requestRefund(instruction: TrustedRefundInstruction, scope: TransactionScope): Promise<RefundRead>;
}
/** PAY-01/02/03: contracts for future owning operations; no Stripe adapter/handler is registered by this foundation. */
export interface PaymentOperations {
    createBookingPayment(request: BookingPaymentRequest): Promise<PaymentSetup>;
    retryBookingPayment(request: BookingPaymentRequest): Promise<PaymentSetup>;
    readPayment(request: AuthorizedFinancialRead): Promise<PaymentRead | null>;
    readRefund(request: AuthorizedFinancialRead): Promise<RefundRead | null>;
}
