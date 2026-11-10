import { ModelDefinition } from '@nestjs/mongoose';
import { Schema } from 'mongoose';
const text = {
    type: String, required: true, trim: true
} as const;
const objectId = { type: Schema.Types.ObjectId, required: true } as const;
const integer = {
    type: Number, required: true, min: 0, max: Number.MAX_SAFE_INTEGER, validate: Number.isSafeInteger
} as const;
const mediaSchema = new Schema({
    uploadedBy: objectId, uploadTargetKind: {
        ...text, immutable: true, enum: ['Post', 'Activity', 'Hotel', 'Airline']
    }, uploadTargetId: { ...objectId, immutable: true }, storageKey: {
        ...text, immutable: true, match: /^[A-Za-z0-9][A-Za-z0-9_-]*(?:\.(?:jpg|jpeg|png))?$/
    }, mimeType: { ...text, enum: ['image/jpeg', 'image/png'] }, byteSize: {
        ...integer, min: 1, max: 5 * 1024 * 1024
    }, contentHash: { ...text, immutable: true }
}, {
    collection: 'mediaAssets', timestamps: { createdAt: true, updatedAt: false }, strict: 'throw'
});
mediaSchema.index({ storageKey: 1 }, { unique: true });
const bookingMessageSchema = new Schema({ bookingReference: text }, { _id: false, strict: 'throw' });
const refundMessageSchema = new Schema({ bookingReference: text, refundedUsdMinor: integer }, { _id: false, strict: 'throw' });
const scheduleMessageSchema = new Schema({
    flightNumber: text, departureAt: { type: Date, required: true }, arrivalAt: { type: Date, required: true }
}, { _id: false, strict: 'throw' });
const statusMessageSchema = new Schema({ status: { ...text, enum: ['Active', 'Suspended', 'Deactivated'] }, reason: text }, { _id: false, strict: 'throw' });
const messageSchema = new Schema({ kind: { ...text, enum: ['BookingConfirmation', 'BookingCancellation', 'Refund', 'FlightScheduleChange', 'AccountStatusChange', 'ProviderStatusChange'] } }, {
    _id: false, discriminatorKey: 'kind', strict: 'throw'
});
const notificationSchema = new Schema({
    recipientId: objectId, sourceEventId: text, kind: {
        ...text, enum: ['BookingConfirmation', 'BookingCancellation', 'Refund', 'FlightScheduleChange', 'AccountStatusChange', 'ProviderStatusChange'], validate: function (this: {
            messageData: {
                kind: string;
            };
        }, value: string): boolean { return value === this.messageData?.kind; }
    }, subjectKind: { ...text, enum: ['FlightBooking', 'HotelBooking', 'Flight', 'User', 'Airline', 'Hotel'] }, subjectId: objectId, messageData: { type: messageSchema, required: true }, readAt: { type: Date, default: undefined }
}, {
    collection: 'notifications', timestamps: { createdAt: true, updatedAt: false }, strict: 'throw'
});
const messagePath = notificationSchema.path<Schema.Types.Subdocument>('messageData');
messagePath.discriminator('BookingConfirmation', bookingMessageSchema);
messagePath.discriminator('BookingCancellation', bookingMessageSchema);
messagePath.discriminator('Refund', refundMessageSchema);
messagePath.discriminator('FlightScheduleChange', scheduleMessageSchema);
messagePath.discriminator('AccountStatusChange', statusMessageSchema);
messagePath.discriminator('ProviderStatusChange', statusMessageSchema);
notificationSchema.index({ recipientId: 1, sourceEventId: 1 }, { unique: true });
notificationSchema.index({
    recipientId: 1, readAt: 1, createdAt: -1, _id: -1
});
const contextSchema = new Schema({
    reason: text, previousStatus: { type: String, default: undefined }, nextStatus: { type: String, default: undefined }
}, { _id: false, strict: 'throw' });
const auditSchema = new Schema({
    actorId: objectId, action: { ...text, enum: ['AccountSuspended', 'AccountReactivated', 'AccountDeactivated', 'ProviderStatusChanged', 'ContentHidden', 'ContentDeleted', 'ReportDismissed'] }, targetKind: { ...text, enum: ['User', 'Airline', 'Hotel', 'Post', 'Comment', 'Review', 'Itinerary', 'Report'] }, targetId: objectId, occurredAt: { type: Date, required: true }, correlationId: text, context: { type: contextSchema, required: true }
}, {
    collection: 'auditRecords', timestamps: { createdAt: true, updatedAt: false }, strict: 'throw'
});
auditSchema.index({ occurredAt: -1, _id: -1 });
export type NotificationMessage = {
    kind: 'BookingConfirmation' | 'BookingCancellation';
    bookingReference: string;
} | {
    kind: 'Refund';
    bookingReference: string;
    refundedUsdMinor: number;
} | {
    kind: 'FlightScheduleChange';
    flightNumber: string;
    departureAt: Date;
    arrivalAt: Date;
} | {
    kind: 'AccountStatusChange' | 'ProviderStatusChange';
    status: 'Active' | 'Suspended' | 'Deactivated';
    reason: string;
};
/** GEN-01/07/08: structural persistence only, without delivery, upload/access, or administrative operations. */
export const sharedDefinitions: ModelDefinition[] = [{ name: 'MediaAsset', schema: mediaSchema }, { name: 'Notification', schema: notificationSchema }, { name: 'AuditRecord', schema: auditSchema }];
