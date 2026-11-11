import { Types } from 'mongoose';

export type BookingKind = 'Flight' | 'Hotel';
export type PaymentState = 'Pending' | 'Succeeded';
export type PaymentIntentStatus = 'requires_payment_method' | 'requires_confirmation' | 'requires_action' | 'processing' | 'requires_capture' | 'canceled' | 'succeeded';
export type AttemptOutcome = 'Pending' | 'Succeeded' | 'Failed';
export type RefundStatus = 'Pending' | 'Refunded' | 'Failed';
export type RefundReason = 'UserCancellation' | 'ProviderCancellation' | 'ExpiredBookingPayment' | 'InvalidatedBookingPayment';
export type HoldInvalidationCause = 'FlightCancelled' | 'TravellerIneligible' | 'ProviderDeactivated';
export type PaymentActionKind = 'CreateIntent' | 'CancelIntent' | 'IssueRefund';
export type PaymentActionState = 'Pending' | 'Processing' | 'Succeeded' | 'Failed';
export type StripeReceiptState = 'Received' | 'Processing' | 'Processed' | 'Failed';

export interface PaymentRecord {
    bookingKind: BookingKind;
    bookingId: Types.ObjectId;
    payerId: Types.ObjectId;
    amountUsdMinor: number;
    currency: 'USD';
    state: PaymentState;
    activeAttemptId: Types.ObjectId | null;
    successfulAttemptId: Types.ObjectId | null;
    revision: number;
}
export interface PaymentIntentAttemptRecord {
    paymentId: Types.ObjectId;
    sequence: number;
    stripePaymentIntentId: string | null;
    stripeStatus: PaymentIntentStatus | null;
    providerCreateKey: string;
    lastAttemptOutcome: AttemptOutcome | null;
    lastErrorCode: string | null;
    succeededAt: Date | null;
    cancelledAt: Date | null;
    revision: number;
}
export interface RefundPolicyBasis {
    policyVersion: number | null;
    remainingDays: number | null;
    refundPercentage: number;
    quotedAt: Date;
}
export interface RefundRecord {
    paymentId: Types.ObjectId;
    paymentIntentAttemptId: Types.ObjectId;
    bookingKind: BookingKind;
    bookingId: Types.ObjectId;
    recipientId: Types.ObjectId;
    operationKey: string;
    amountUsdMinor: number;
    currency: 'USD';
    reason: RefundReason;
    invalidationCause: HoldInvalidationCause | null;
    policyBasis: RefundPolicyBasis;
    status: RefundStatus;
    stripeRefundId: string | null;
    providerStatusVerifiedAt: Date | null;
    lastErrorCode: string | null;
    completedAt: Date | null;
    revision: number;
}
export interface StripeEventReceiptRecord {
    stripeEventId: string;
    eventType: string;
    providerObjectId: string;
    providerEventOccurredAt: Date;
    receivedAt: Date;
    processedAt: Date | null;
    state: StripeReceiptState;
    attemptCount: number;
    nextAttemptAt: Date | null;
    leaseToken: string | null;
    leaseUntil: Date | null;
    leaseGeneration: number;
    lastErrorCode: string | null;
    correlationId: string;
}
export interface PendingPaymentActionRecord {
    paymentId: Types.ObjectId;
    paymentIntentAttemptId: Types.ObjectId;
    refundId: Types.ObjectId | null;
    kind: PaymentActionKind;
    operationKey: string;
    state: PaymentActionState;
    attemptCount: number;
    nextAttemptAt: Date | null;
    leaseToken: string | null;
    leaseUntil: Date | null;
    leaseGeneration: number;
    lastErrorCode: string | null;
    correlationId: string;
    firstSubmittedAt: Date | null;
    lastAttemptAt: Date | null;
    reconciliationRequired: boolean;
}
