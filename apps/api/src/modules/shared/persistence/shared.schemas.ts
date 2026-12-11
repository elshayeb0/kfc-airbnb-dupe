import { ModelDefinition } from '@nestjs/mongoose';
import { Schema } from 'mongoose';
import { IntegrationTaskRecord, MediaAssetRecord, MediaFileRecord, NotificationMessage } from '../shared.types';
import { EmailOutboxSchema } from './email-outbox.schema';

export type { NotificationMessage } from '../shared.types';
export const maximumMediaBytes: number = 5_000_000;
const text = { type: String, required: true, trim: true, minlength: 1 } as const;
const safeText = { ...text, maxlength: 250 } as const;
const objectId = { type: Schema.Types.ObjectId, required: true } as const;
const integer = { type: Number, required: true, min: 0, max: Number.MAX_SAFE_INTEGER, validate: Number.isSafeInteger } as const;
const instant = { type: Date, required: true } as const;
const nullableDate = { type: Date, default: null } as const;
const nullableText = { type: String, default: null, trim: true, minlength: 1, maxlength: 250 } as const;
const mimeType = { ...safeText, enum: ['image/jpeg', 'image/png'], immutable: true } as const;
const byteSize = { ...integer, min: 1, max: maximumMediaBytes, immutable: true } as const;
const fileSchema = new Schema<MediaFileRecord>({
    uploadedBy: { ...objectId, immutable: true }, bytes: { type: Buffer, required: true, immutable: true, validate: (bytes: Buffer): boolean => bytes.length > 0 && bytes.length <= maximumMediaBytes },
    mimeType, byteSize, contentHash: { ...safeText, immutable: true, match: /^[a-f0-9]{64}$/ }
}, { collection: 'mediaFiles', timestamps: { createdAt: true, updatedAt: false }, strict: 'throw' });
fileSchema.pre('validate', function (): void {
    if (this.bytes && this.byteSize !== this.bytes.length) this.invalidate('byteSize', 'Media byteSize must equal the immutable binary length.');
});
fileSchema.index({ uploadedBy: 1, createdAt: -1, _id: -1 });
const mediaSchema = new Schema<MediaAssetRecord>({
    uploadedBy: { ...objectId, immutable: true }, uploadTargetKind: { ...safeText, immutable: true, enum: ['Post', 'Activity', 'Hotel', 'Airline'] },
    uploadTargetId: { ...objectId, immutable: true }, fileId: { type: Schema.Types.ObjectId, immutable: true, default: null },
    storageKey: { ...safeText, immutable: true, match: /^[A-Za-z0-9][A-Za-z0-9_-]*(?:\.(?:jpg|jpeg|png))?$/ },
    mimeType, byteSize, contentHash: { ...safeText, immutable: true }
}, { collection: 'mediaAssets', timestamps: { createdAt: true, updatedAt: false }, strict: 'throw' });
mediaSchema.index({ storageKey: 1 }, { unique: true });
mediaSchema.index({ fileId: 1 });
mediaSchema.index({ uploadTargetKind: 1, uploadTargetId: 1, _id: 1 });

const bookingMessageSchema = new Schema({ bookingReference: safeText }, { _id: false, strict: 'throw' });
const refundMessageSchema = new Schema({
    bookingKind: { ...safeText, enum: ['Flight', 'Hotel'] }, bookingId: objectId,
    bookingReference: nullableText, refundId: objectId, amountUsdMinor: { ...integer, min: 1 },
    status: { ...safeText, enum: ['Refunded', 'Failed'] },
    reason: { ...safeText, enum: ['UserCancellation', 'ProviderCancellation', 'ExpiredBookingPayment', 'InvalidatedBookingPayment', 'UnconfirmableBookingPayment', 'FlightFareDifference', 'UnappliedFlightModification'] },
    invalidationCause: { ...nullableText, enum: ['FlightCancelled', 'TravellerIneligible', 'ProviderDeactivated', null] }, providerStatusVerifiedAt: instant
}, { _id: false, strict: 'throw' });
const modificationMessageSchema = new Schema({ bookingReference: safeText, originalFlightNumber: safeText, replacementFlightNumber: safeText,
    departureAt: instant, arrivalAt: instant, originalTotalUsdMinor: { ...integer, min: 1 }, replacementTotalUsdMinor: { ...integer, min: 1 }
}, { _id: false, strict: 'throw' });
const scheduleMessageSchema = new Schema({ flightNumber: safeText, departureAt: instant, arrivalAt: instant }, { _id: false, strict: 'throw' });
const statusMessageSchema = new Schema({ status: { ...safeText, enum: ['Active', 'Suspended', 'Deactivated'] }, reason: safeText }, { _id: false, strict: 'throw' });
const notificationKinds: readonly string[] = ['BookingConfirmation', 'BookingCancellation', 'Refund', 'FlightScheduleChange', 'FlightModification', 'AccountStatusChange', 'ProviderStatusChange'];
const messageSchema = new Schema({ kind: { ...safeText, enum: notificationKinds } }, { _id: false, discriminatorKey: 'kind', strict: 'throw' });
const notificationSchema = new Schema({
    recipientId: objectId, sourceEventId: safeText,
    kind: { ...safeText, enum: notificationKinds, validate: function (this: { messageData: NotificationMessage }, value: string): boolean { return value === this.messageData?.kind; } },
    subjectKind: { ...safeText, enum: ['FlightBooking', 'HotelBooking', 'Flight', 'User', 'Airline', 'Hotel'] }, subjectId: objectId,
    messageData: { type: messageSchema, required: true }, readAt: { type: Date, default: undefined }
}, { collection: 'notifications', timestamps: { createdAt: true, updatedAt: false }, strict: 'throw' });
const messagePath: Schema.Types.Subdocument = notificationSchema.path<Schema.Types.Subdocument>('messageData');
messagePath.discriminator('BookingConfirmation', bookingMessageSchema);
messagePath.discriminator('BookingCancellation', bookingMessageSchema);
messagePath.discriminator('Refund', refundMessageSchema);
messagePath.discriminator('FlightScheduleChange', scheduleMessageSchema);
messagePath.discriminator('FlightModification', modificationMessageSchema);
messagePath.discriminator('AccountStatusChange', statusMessageSchema);
messagePath.discriminator('ProviderStatusChange', statusMessageSchema);
notificationSchema.index({ recipientId: 1, sourceEventId: 1 }, { unique: true });
notificationSchema.index({ recipientId: 1, readAt: 1, createdAt: -1, _id: -1 });

const contextSchema = new Schema({
    reason: safeText, previousStatus: { type: String, default: undefined }, nextStatus: { type: String, default: undefined },
    sourceRevision: { ...integer, required: false, default: undefined }, eligibilityEpoch: { ...integer, required: false, default: undefined }
}, { _id: false, strict: 'throw' });
const auditSchema = new Schema({
    actorId: objectId,
    action: { ...safeText, enum: ['AccountCreated', 'AccountUpdated', 'TemporaryPasswordIssued', 'AccountSuspended', 'AccountReactivated', 'AccountDeactivated', 'ProviderCreated', 'ProviderStatusChanged', 'ProviderPoliciesChanged', 'ContentHidden', 'ContentDeleted', 'ReportDismissed', 'FlightCancelled', 'FlightScheduleChanged', 'RoomBlocked', 'RoomDeleted'] },
    targetKind: { ...safeText, enum: ['User', 'Airline', 'Hotel', 'Flight', 'FlightBooking', 'HotelBooking', 'Room', 'Post', 'Comment', 'Review', 'Itinerary', 'Activity', 'Report'] },
    targetId: objectId, occurredAt: instant, correlationId: safeText, context: { type: contextSchema, required: true }
}, { collection: 'auditRecords', timestamps: { createdAt: true, updatedAt: false }, strict: 'throw' });
auditSchema.index({ occurredAt: -1, _id: -1 });
auditSchema.index({ actorId: 1, occurredAt: -1, _id: -1 });
auditSchema.index({ action: 1, occurredAt: -1, _id: -1 });
auditSchema.index({ targetKind: 1, targetId: 1, occurredAt: -1, _id: -1 });

const taskKinds: readonly string[] = ['FlightScheduleNotification', 'FlightCancellationSettlement', 'ProviderStatusNotification', 'BuyerHoldInvalidation', 'ProviderHoldInvalidation'];
const taskPayloadSchema = new Schema({ kind: { ...safeText, enum: taskKinds } }, { _id: false, discriminatorKey: 'kind', strict: 'throw' });
const integrationTaskSchema = new Schema<IntegrationTaskRecord>({
    operationKey: { ...safeText, immutable: true }, kind: { ...safeText, enum: taskKinds, immutable: true }, subjectId: { ...objectId, immutable: true },
    sourceRevision: { ...integer, immutable: true }, payload: { type: taskPayloadSchema, required: true, immutable: true }, occurredAt: { ...instant, immutable: true },
    state: { ...safeText, enum: ['Pending', 'Processing', 'Completed', 'Failed'] }, processedThroughId: { type: Schema.Types.ObjectId, default: null },
    attemptCount: integer, nextAttemptAt: nullableDate, leaseToken: nullableText, leaseUntil: nullableDate, leaseGeneration: integer,
    lastErrorCode: nullableText, correlationId: safeText
}, { collection: 'integrationTasks', timestamps: true, strict: 'throw' });
const payloadPath: Schema.Types.Subdocument = integrationTaskSchema.path<Schema.Types.Subdocument>('payload');
payloadPath.discriminator('FlightScheduleNotification', new Schema({ flightNumber: safeText, departureAt: instant, arrivalAt: instant, effectiveAt: instant }, { _id: false, strict: 'throw' }));
payloadPath.discriminator('FlightCancellationSettlement', new Schema({ flightNumber: safeText, effectiveAt: instant, reason: { ...safeText, enum: ['ProviderCancellation'] } }, { _id: false, strict: 'throw' }));
payloadPath.discriminator('ProviderStatusNotification', new Schema({ providerKind: { ...safeText, enum: ['Airline', 'Hotel'] }, status: { ...safeText, enum: ['Active', 'Deactivated'] }, effectiveAt: instant, reason: safeText }, { _id: false, strict: 'throw' }));
payloadPath.discriminator('BuyerHoldInvalidation', new Schema({ eligibilityEpoch: integer, effectiveAt: instant, reason: { ...safeText, enum: ['TravellerIneligible'] } }, { _id: false, strict: 'throw' }));
payloadPath.discriminator('ProviderHoldInvalidation', new Schema({ providerKind: { ...safeText, enum: ['Airline', 'Hotel'] }, eligibilityEpoch: integer, effectiveAt: instant, reason: { ...safeText, enum: ['ProviderDeactivated'] } }, { _id: false, strict: 'throw' }));
integrationTaskSchema.index({ operationKey: 1 }, { unique: true });
integrationTaskSchema.index({ state: 1, nextAttemptAt: 1, leaseUntil: 1, _id: 1 });
integrationTaskSchema.index({ kind: 1, subjectId: 1, 'payload.eligibilityEpoch': 1, 'payload.effectiveAt': 1 });
integrationTaskSchema.index({ kind: 1, subjectId: 1, sourceRevision: 1 });

/** GEN-01/07/08/13: private persistence only; byte serving, delivery, audit mutation and task workers remain sprint work. */
export const sharedDefinitions: ModelDefinition[] = [
    { name: 'MediaAsset', schema: mediaSchema }, { name: 'MediaFile', schema: fileSchema }, { name: 'Notification', schema: notificationSchema },
    { name: 'AuditRecord', schema: auditSchema }, { name: 'IntegrationTask', schema: integrationTaskSchema },
    { name: 'EmailOutbox', schema: EmailOutboxSchema },
];
/** GEN-01/08/13: byte integrity, safe outcome notifications and fenced work shapes are database backstops. */
export const sharedCollectionRules: Readonly<Record<string, Record<string, unknown>>> = {
    MediaFile: { $expr: { $eq: ['$byteSize', { $binarySize: '$bytes' }] } },
    Notification: { $expr: { $and: [
        { $eq: ['$kind', '$messageData.kind'] },
        { $or: [{ $ne: ['$kind', 'FlightModification'] }, { $and: [
            { $eq: ['$subjectKind', 'FlightBooking'] }, { $lt: ['$messageData.departureAt', '$messageData.arrivalAt'] }
        ] }] },
        { $or: [{ $ne: ['$kind', 'Refund'] }, { $and: [
            { $eq: [{ $eq: ['$messageData.reason', 'InvalidatedBookingPayment'] }, { $ne: ['$messageData.invalidationCause', null] }] },
            { $eq: ['$subjectId', '$messageData.bookingId'] },
            { $eq: ['$subjectKind', { $cond: [{ $eq: ['$messageData.bookingKind', 'Flight'] }, 'FlightBooking', 'HotelBooking'] }] }
        ] }] }
    ] } },
    IntegrationTask: { $expr: { $and: [
        { $eq: ['$kind', '$payload.kind'] },
        { $eq: [{ $eq: ['$leaseToken', null] }, { $eq: ['$leaseUntil', null] }] },
        { $eq: [{ $eq: ['$state', 'Processing'] }, { $ne: ['$leaseToken', null] }] },
        { $lte: ['$payload.effectiveAt', '$occurredAt'] }
    ] } }
};
