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
/** FLT-27: emitted only for an atomically applied replacement. */
export interface FlightModificationMessage {
    kind: 'FlightModification';
    bookingReference: string;
    originalFlightNumber: string;
    replacementFlightNumber: string;
    departureAt: Date;
    arrivalAt: Date;
    originalTotalUsdMinor: number;
    replacementTotalUsdMinor: number;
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
export type NotificationMessage = BookingNotificationMessage | RefundNotificationMessage | FlightScheduleMessage | FlightModificationMessage | StatusNotificationMessage;

export type NotificationSubjectKind =
    | 'FlightBooking'
    | 'HotelBooking'
    | 'Flight'
    | 'User'
    | 'Airline'
    | 'Hotel';

export interface NotificationRecord {
    _id: Types.ObjectId;
    recipientId: Types.ObjectId;
    sourceEventId: string;
    kind: NotificationMessage['kind'];
    subjectKind: NotificationSubjectKind;
    subjectId: Types.ObjectId;
    messageData: NotificationMessage;
    readAt?: Date;
    createdAt: Date;
}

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

export const auditActions = [
    'AccountCreated',
    'AccountUpdated',
    'TemporaryPasswordIssued',
    'AccountSuspended',
    'AccountReactivated',
    'AccountDeactivated',
    'ProviderCreated',
    'ProviderStatusChanged',
    'ProviderPoliciesChanged',
    'ContentHidden',
    'ContentDeleted',
    'ReportDismissed',
    'FlightCancelled',
    'FlightScheduleChanged',
    'RoomBlocked',
    'RoomDeleted',
] as const;

export type AuditAction = typeof auditActions[number];

export const auditTargetKinds = [
    'User',
    'Airline',
    'Hotel',
    'Flight',
    'FlightBooking',
    'HotelBooking',
    'Room',
    'Post',
    'Comment',
    'Review',
    'Itinerary',
    'Activity',
    'Report',
] as const;

export type AuditTargetKind = typeof auditTargetKinds[number];

export interface AuditContext {
    reason: string;
    previousStatus?: string;
    nextStatus?: string;
    sourceRevision?: number;
    eligibilityEpoch?: number;
}

export interface AuditRecord {
    actorId: Types.ObjectId;
    action: AuditAction;
    targetKind: AuditTargetKind;
    targetId: Types.ObjectId;
    occurredAt: Date;
    correlationId: string;
    context: AuditContext;
    createdAt: Date;
}
