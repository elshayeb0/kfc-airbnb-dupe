import { Types } from 'mongoose';
import { BookingKind, HoldInvalidationCause, RefundReason, RefundStatus } from '../payments/payment.types';

export type MediaTargetKind = 'Post' | 'Activity' | 'Hotel' | 'Airline';
export interface MediaFileRecord {
    uploadedBy: Types.ObjectId;
    bytes: Buffer;
    mimeType: 'image/jpeg' | 'image/png';
    byteSize: number;
    contentHash: string;
}
export interface MediaAssetRecord {
    uploadedBy: Types.ObjectId;
    uploadTargetKind: MediaTargetKind;
    uploadTargetId: Types.ObjectId;
    fileId: Types.ObjectId | null;
    storageKey: string;
    mimeType: 'image/jpeg' | 'image/png';
    byteSize: number;
    contentHash: string;
}
export interface BookingNotificationMessage {
    kind: 'BookingConfirmation' | 'BookingCancellation';
    bookingReference: string;
}
export interface RefundNotificationMessage {
    kind: 'Refund';
    bookingKind: BookingKind;
    bookingId: Types.ObjectId;
    bookingReference: string | null;
    refundId: Types.ObjectId;
    amountUsdMinor: number;
    status: Exclude<RefundStatus, 'Pending'>;
    reason: RefundReason;
    invalidationCause: HoldInvalidationCause | null;
    providerStatusVerifiedAt: Date;
}
export interface FlightScheduleMessage {
    kind: 'FlightScheduleChange';
    flightNumber: string;
    departureAt: Date;
    arrivalAt: Date;
}
export interface StatusNotificationMessage {
    kind: 'AccountStatusChange' | 'ProviderStatusChange';
    status: 'Active' | 'Suspended' | 'Deactivated';
    reason: string;
}
export type NotificationMessage = BookingNotificationMessage | RefundNotificationMessage | FlightScheduleMessage | StatusNotificationMessage;

export interface FlightScheduleTaskPayload {
    kind: 'FlightScheduleNotification';
    flightNumber: string;
    departureAt: Date;
    arrivalAt: Date;
    effectiveAt: Date;
}
export interface FlightCancellationTaskPayload {
    kind: 'FlightCancellationSettlement';
    flightNumber: string;
    effectiveAt: Date;
    reason: 'ProviderCancellation';
}
export interface ProviderStatusTaskPayload {
    kind: 'ProviderStatusNotification';
    providerKind: 'Airline' | 'Hotel';
    status: 'Active' | 'Deactivated';
    effectiveAt: Date;
    reason: string;
}
export interface BuyerHoldInvalidationPayload {
    kind: 'BuyerHoldInvalidation';
    eligibilityEpoch: number;
    effectiveAt: Date;
    reason: 'TravellerIneligible';
}
export interface ProviderHoldInvalidationPayload {
    kind: 'ProviderHoldInvalidation';
    providerKind: 'Airline' | 'Hotel';
    eligibilityEpoch: number;
    effectiveAt: Date;
    reason: 'ProviderDeactivated';
}
export type IntegrationTaskPayload = FlightScheduleTaskPayload | FlightCancellationTaskPayload | ProviderStatusTaskPayload | BuyerHoldInvalidationPayload | ProviderHoldInvalidationPayload;
export type IntegrationTaskKind = IntegrationTaskPayload['kind'];
export interface IntegrationTaskRecord {
    operationKey: string;
    kind: IntegrationTaskKind;
    subjectId: Types.ObjectId;
    sourceRevision: number;
    payload: IntegrationTaskPayload;
    occurredAt: Date;
    state: 'Pending' | 'Processing' | 'Completed' | 'Failed';
    processedThroughId: Types.ObjectId | null;
    attemptCount: number;
    nextAttemptAt: Date | null;
    leaseToken: string | null;
    leaseUntil: Date | null;
    leaseGeneration: number;
    lastErrorCode: string | null;
    correlationId: string;
}
