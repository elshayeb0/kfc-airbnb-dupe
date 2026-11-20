import type { TransactionScope } from '../../database/transaction';
import { MediaTargetKind, BookingNotificationMessage, FlightScheduleMessage, RefundNotificationMessage, StatusNotificationMessage, IntegrationTaskPayload } from './shared.types';

export interface AccountAuditEntry {
    readonly actorId: string;
    readonly targetId: string;
    readonly action: 'AccountCreated' | 'TemporaryPasswordIssued';
    readonly occurredAt: Date;
    readonly correlationId: string;
}
/** GEN-10: a sanitized content-moderation fact; the reason is the administrator's plain text, 1 to 250 characters. */
export interface ModerationAuditEntry {
    readonly actorId: string;
    readonly action: 'ContentHidden' | 'ContentDeleted' | 'ReportDismissed';
    readonly targetKind: 'Post' | 'Comment' | 'Report';
    readonly targetId: string;
    readonly occurredAt: Date;
    readonly correlationId: string;
    readonly reason: string;
}
export type AuditEntry = AccountAuditEntry | ModerationAuditEntry;
/**
 * GEN-07/10: the one append-only Shared audit writer. Every caller passes its active transaction scope, so the audited
 * change and its audit record commit or roll back together. Account and moderation entries use the same contract.
 */
export interface AuditWriter {
    append(entry: AuditEntry, scope: TransactionScope): Promise<void>;
}
/** GEN-07: Accounts' name for the same contract. */
export type AccountAuditOperations = AuditWriter;

export interface MediaTarget {
    kind: MediaTargetKind;
    id: string;
}
export interface UploadMediaRequest {
    actorId: string;
    target: MediaTarget;
    bytes: Buffer;
    declaredMimeType: 'image/jpeg' | 'image/png';
}
export interface AuthorizedMediaRead {
    actorId: string | null;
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
    readAuthorizedBytes(request: AuthorizedMediaRead): Promise<Buffer>;
    removeAttachment(request: AuthorizedMediaRead): Promise<void>;
}
export interface NotificationRead {
    id: string;
    message: BookingNotificationMessage | FlightScheduleMessage | StatusNotificationMessage | (Omit<RefundNotificationMessage, 'bookingId' | 'refundId'> & { bookingId: string; refundId: string });
    createdAt: Date;
    readAt: Date | null;
}
export interface NotificationPageRequest {
    recipientId: string;
    beforeId: string | null;
    limit: number;
}
export interface RequiredNotification {
    recipientId: string;
    sourceEventId: string;
    subjectKind: 'FlightBooking' | 'HotelBooking' | 'Flight' | 'User' | 'Airline' | 'Hotel';
    subjectId: string;
    message: NotificationRead['message'];
}
/** GEN-01: required notifications share the owning state-change transaction and originating event identity. */
export interface NotificationWriter {
    append(request: RequiredNotification, scope: TransactionScope): Promise<string>;
}
/** GEN-01: recipient identity comes from authentication, never another recipient selected by the caller. */
export interface NotificationOperations {
    list(request: NotificationPageRequest): Promise<readonly NotificationRead[]>;
    unreadCount(recipientId: string): Promise<number>;
    markRead(recipientId: string, notificationId: string, readAt: Date): Promise<void>;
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
    earliestBuyerRevocation(query: BuyerRevocationQuery): Promise<EligibilityRevocationEvidence | null>;
    earliestProviderRevocation(query: ProviderRevocationQuery): Promise<EligibilityRevocationEvidence | null>;
}
/** Checkpoints and effects commit together; every acknowledgement matches both lease token and generation. */
export interface IntegrationTaskCheckpoints {
    checkpoint(request: TaskCheckpoint): Promise<void>;
    complete(lease: TaskLease, completedAt: Date): Promise<void>;
}
