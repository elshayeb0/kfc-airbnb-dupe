
import type { TransactionScope } from '../../database/transaction';
import type { Actor } from '../accounts/actor';
import type {
    MediaTargetKind,
    BookingNotificationMessage,
    FlightScheduleMessage,
    RefundNotificationMessage,
    StatusNotificationMessage,
    IntegrationTaskPayload,
} from './shared.types';

export interface AccountAuditEntry {
    readonly actorId: string;
    readonly targetId: string;
    readonly action: 'AccountCreated' | 'TemporaryPasswordIssued';
    readonly occurredAt: Date;
    readonly correlationId: string;
}
/** GEN-07: write sanitized account audit evidence in the caller's active transaction. */
export interface AccountAuditOperations {
    append(entry: AccountAuditEntry, scope: TransactionScope): Promise<void>;
}

export interface MediaTarget {
    kind: MediaTargetKind;
    id: string;
}

/**
 * Implemented by the feature modules that own media targets.
 * Shared must never modify another module's target records directly.
 */
export interface MediaTargetOperations {
    assertCanAttach(actor: Actor, target: MediaTarget): Promise<void>;
    assertCanRead(actor: Actor | null, target: MediaTarget): Promise<void>;
    assertCanRemove(actor: Actor, target: MediaTarget): Promise<void>;
    attachAsset(
        target: MediaTarget,
        assetId: string,
        scope: TransactionScope,
    ): Promise<void>;
    detachAsset(
        target: MediaTarget,
        assetId: string,
        scope: TransactionScope,
    ): Promise<void>;
}

export interface UploadMediaRequest {
    actor: Actor;
    target: MediaTarget;
    bytes: Buffer;
    declaredMimeType: 'image/jpeg' | 'image/png';
}



export interface AuthorizedMediaRead {
    actor: Actor | null;
    target: MediaTarget;
    assetId: string;
}

export interface MediaAttachmentRead {
    assetId: string;
    url: string;
    mimeType: 'image/jpeg' | 'image/png';
    byteSize: number;
}

/** GEN-08: future operations validate bytes and target authorization; persistence registration alone does neither. */
export interface MediaOperations {
    uploadAndAttach(request: UploadMediaRequest): Promise<MediaAttachmentRead>;
    readAuthorizedMedia(
        request: AuthorizedMediaRead,
    ): Promise<{
        bytes: Buffer;
        mimeType: 'image/jpeg' | 'image/png';
    }>;
    removeAttachment(request: AuthorizedMediaRead): Promise<void>;
}

export interface NotificationRead {
    id: string;
    message:
        | BookingNotificationMessage
        | FlightScheduleMessage
        | StatusNotificationMessage
        | (
            Omit<RefundNotificationMessage, 'bookingId' | 'refundId'> & {
                bookingId: string;
                refundId: string;
            }
        );
    createdAt: Date;
    readAt: Date | null;
}

export interface NotificationPageRequest {
    recipientId: string;
    page: number;
}

/** Catalog `Notification` kinds, as the HTTP contract names them. */
export type NotificationViewKind =
    | 'BookingConfirmed'
    | 'BookingCancelled'
    | 'RefundStatus'
    | 'FlightScheduleChanged'
    | 'AccountStatusChanged'
    | 'ProviderStatusChanged';

/** Catalog `Notification`: one recipient notice with its rendered text message. */
export interface NotificationView {
    id: string;
    kind: NotificationViewKind;
    subjectKind: 'FlightBooking' | 'HotelBooking' | 'Flight' | 'Account' | 'Airline' | 'Hotel';
    subjectId: string;
    message: string;
    createdAt: string;
    readAt: string | null;
}

/** Catalog `NotificationPage`: newest first, ten per page. */
export interface NotificationPage {
    items: NotificationView[];
    page: number;
    pageSize: 10;
    total: number;
}

export interface RequiredNotification {
    recipientId: string;
    sourceEventId: string;
    subjectKind:
        | 'FlightBooking'
        | 'HotelBooking'
        | 'Flight'
        | 'User'
        | 'Airline'
        | 'Hotel';
    subjectId: string;
    message: NotificationRead['message'];
}

/** GEN-01: required notifications share the owning state-change transaction and originating event identity. */
export interface NotificationWriter {
    append(
        request: RequiredNotification,
        scope: TransactionScope,
    ): Promise<string>;
}

/** GEN-01: recipient identity comes from authentication, never another recipient selected by the caller. */
export interface NotificationOperations {
    list(request: NotificationPageRequest): Promise<NotificationPage>;
    unreadCount(recipientId: string): Promise<number>;
    markRead(
        recipientId: string,
        notificationId: string,
        readAt: Date,
    ): Promise<NotificationView>;
}

export interface TaskLease {
    taskId: string;
    leaseToken: string;
    leaseGeneration: number;
    leaseUntil: Date;
}

export interface TaskCheckpoint {
    lease: TaskLease;
    processedThroughId: string | null;
    committedAt: Date;
}

export interface IntegrationTaskRequest {
    operationKey: string;
    subjectId: string;
    sourceRevision: number;
    payload: IntegrationTaskPayload;
    occurredAt: Date;
    correlationId: string;
}

/** GEN-11/13: enqueue immutable source facts with their source mutation, without provider calls in that transaction. */
export interface IntegrationTaskWriter {
    enqueue(request: IntegrationTaskRequest, scope: TransactionScope): Promise<string>;
}

export interface BuyerRevocationQuery {
    buyerId: string;
    capturedEligibilityEpoch: number;
    heldAt: Date;
}

export interface ProviderRevocationQuery {
    providerKind: 'Airline' | 'Hotel';
    providerId: string;
    capturedEligibilityEpoch: number;
    heldAt: Date;
}

export interface EligibilityRevocationEvidence {
    taskId: string;
    eligibilityEpoch: number;
    effectiveAt: Date;
    reason: 'TravellerIneligible' | 'ProviderDeactivated';
}

/** GEN-11/13: read durable source-time invalidation facts even after reactivation or worker completion. */
export interface HoldInvalidationEvidenceReader {
    earliestBuyerRevocation(
        query: BuyerRevocationQuery,
    ): Promise<EligibilityRevocationEvidence | null>;
    earliestProviderRevocation(
        query: ProviderRevocationQuery,
    ): Promise<EligibilityRevocationEvidence | null>;
}

/** Checkpoints and effects commit together; every acknowledgement matches both lease token and generation. */
export interface IntegrationTaskCheckpoints {
    checkpoint(request: TaskCheckpoint): Promise<void>;
    complete(lease: TaskLease, completedAt: Date): Promise<void>;
}

import type {
    AuditAction,
    AuditTargetKind,
    AuditContext,
} from './shared.types';

/**
 * Shared transaction-scoped audit entry.
 * Compatible with the contract used by Community.
 */
export interface AuditEntry {
    actorId: string;
    action: AuditAction;
    targetKind: AuditTargetKind;
    targetId: string;
    occurredAt: Date;
    correlationId: string;
    reason: string;
}




export interface AuditPageRequest {
    beforeId: string | null;
    limit: number;
    action?: AuditAction;
    targetKind?: AuditTargetKind;
    actorId?: string;
    from?: Date;
    to?: Date;
}

export interface AuditRead {
    id: string;
    actorId: string;
    action: AuditAction;
    targetKind: AuditTargetKind;
    targetId: string;
    occurredAt: Date;
    correlationId: string;
    context: AuditContext;
}

/** Audit records are append-only and written in the source mutation transaction. */
export interface AuditWriter {
    append(entry: AuditEntry, scope: TransactionScope): Promise<string>;
}

/** Audit history is restricted to administrators. */
export interface AuditOperations {
    list(request: AuditPageRequest): Promise<readonly AuditRead[]>;
}