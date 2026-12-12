import { PLATFORM_CURRENCY } from '../../../platform/money';
import { eligibilityFields } from '../../../database/eligibility';
import { bookingEvidenceFields, bookingClockExpression, hasValidHoldClock } from '../../../database/booking-evidence';
import { ModelDefinition } from '@nestjs/mongoose';
import { InferSchemaType, Schema, Types } from 'mongoose';
import { isSupportedRefundPercentage } from '../hotel-policy-rules';
const integer = {
    type: Number, required: true, min: 0, max: Number.MAX_SAFE_INTEGER, validate: Number.isSafeInteger
} as const;
const positiveInteger = { ...integer, min: 1 } as const;
const text = {
    type: String, required: true, trim: true
} as const;
const objectId = { type: Schema.Types.ObjectId, required: true } as const;
/** HTL-01: text that must be present but may be empty (the catalog allows an empty hotel description). */
const optionalText = {
    type: String, trim: true, required: function (this: { description?: unknown }): boolean { return typeof this.description !== 'string'; }
} as const;
const status = { ...text, enum: ['Active', 'Deactivated'] } as const;
const localDate = { ...text, validate: (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value } as const;
const localTime = { ...text, match: /^([01]\d|2[0-3]):[0-5]\d$/ } as const;
const tierSchema = new Schema({ daysBeforeCheckIn: integer, refundPercentage: {
        type: Number, required: true, min: 0, max: 100, validate: isSupportedRefundPercentage
    } }, { _id: false, strict: 'throw' });
const policySchema = new Schema({ version: integer, tiers: {
        type: [tierSchema], required: true, default: undefined, validate: (tiers: {
            daysBeforeCheckIn: number;
        }[]): boolean => new Set(tiers.map(tier => tier.daysBeforeCheckIn)).size === tiers.length
    } }, { _id: false, strict: 'throw' });
const hotelSchema = new Schema({
    ...eligibilityFields,
    name: text, address: text, description: optionalText, cityId: text, countryCode: text,
    timeZone: { ...text, validate: (value: string): boolean => {
            try {
                new Intl.DateTimeFormat('en', { timeZone: value });
                return true;
            }
            catch (error: unknown) {
                if (error instanceof RangeError)
                    return false;
                throw error;
            }
        } },
    starClass: { ...positiveInteger, max: 5 }, amenities: {
        type: [String], required: true, default: undefined
    },
    photoAssetIds: {
        type: [Schema.Types.ObjectId], required: true, default: undefined, validate: (ids: Types.ObjectId[]): boolean => ids.length <= 5 && new Set(ids.map(id => id.toString())).size === ids.length
    },
    status, checkInTime: { type: String, match: localTime.match, default: null }, checkOutTime: { type: String, match: localTime.match, default: null }, cancellationPolicy: { type: policySchema, default: null }, revision: integer
}, {
    collection: 'hotels', timestamps: true, strict: 'throw'
});
const roomSchema = new Schema({
    hotelId: objectId, roomNumber: text, type: text, bedCount: positiveInteger, maxOccupancy: positiveInteger, nightlyPriceMinor: positiveInteger, status, priceVersion: integer, hasReservationHistory: { type: Boolean, required: true }, revision: integer
}, {
    collection: 'rooms', timestamps: true, strict: 'throw'
});
roomSchema.index({ hotelId: 1, roomNumber: 1 }, { unique: true });
roomSchema.index({
    hotelId: 1, status: 1, nightlyPriceMinor: 1, _id: 1
});
const rangeSchema = new Schema({
    roomId: objectId, kind: { ...text, enum: ['Bookable', 'Blocked'] }, startDate: localDate, endDate: { ...localDate, validate: [{ validator: localDate.validate }, { validator: function (this: {
                    startDate: string;
                }, value: string): boolean { return value > this.startDate; } }] }, revision: integer
}, {
    collection: 'roomAvailabilityRanges', timestamps: true, strict: 'throw'
});
rangeSchema.index({
    roomId: 1, kind: 1, startDate: 1, endDate: 1
});
const inventorySchema = new Schema({
    roomId: objectId, bookingId: objectId, stayDate: localDate, state: { ...text, enum: ['Held', 'Booked'] }, holdExpiresAt: {
        type: Date, default: undefined, validate: function (this: {
            state: string;
        }, value: Date | null): boolean { return this.state === 'Held' ? value instanceof Date : value === null; }, required: function (this: {
            state: string;
        }): boolean { return this.state === 'Held'; }
    }
}, {
    collection: 'roomNightInventory', timestamps: true, strict: 'throw'
});
inventorySchema.pre('validate', function (): void {
    if (this.holdExpiresAt === undefined)
        this.invalidate('holdExpiresAt', 'Held claims require a deadline; Booked claims require an explicit null deadline.');
});
inventorySchema.index({ roomId: 1, stayDate: 1 }, { unique: true });
inventorySchema.index({ bookingId: 1, _id: 1 });
/**
 * HTL-26: the hotel's single reply to a review. Only body and timestamps are public; the replying moderator id is
 * kept for audit and never exposed. Idempotency-Key records live in hotelRequestKeys (operation ReplyToReview).
 */
const reviewReplySchema = new Schema({
    body: { type: String, required: true, minlength: 1, maxlength: 1000 }, authorId: objectId,
    createdAt: { type: Date, required: true }, updatedAt: { type: Date, required: true }
}, { _id: false, strict: 'throw' });
const reviewSchema = new Schema({
    deletedAt: { type: Date, default: null }, hotelBookingId: objectId, hotelId: objectId, authorId: objectId, rating: { ...positiveInteger, max: 5 }, body: {
        type: String, maxlength: 1000, default: undefined
    }, moderationState: { ...text, enum: ['Visible', 'Hidden'] }, reply: { type: reviewReplySchema, default: null }
}, {
    collection: 'reviews', timestamps: true, strict: 'throw'
});
reviewSchema.index({ hotelBookingId: 1 }, { unique: true });
reviewSchema.index({
    hotelId: 1, moderationState: 1, createdAt: -1, _id: -1
});
const roomSnapshotSchema = new Schema({
    roomId: objectId, roomNumber: text, type: text, bedCount: positiveInteger, maxOccupancy: positiveInteger, adultCount: integer, childrenAges: {
        type: [{
                type: Number, min: 0, max: 17, validate: Number.isSafeInteger
            }], required: true, default: undefined
    }, nightlyPriceMinor: positiveInteger, priceVersion: integer, stayTotalMinor: positiveInteger
}, { _id: false, strict: 'throw' });
type RoomSnapshot = InferSchemaType<typeof roomSnapshotSchema>;
const acceptedPolicySchema = new Schema({
    version: integer, timeZone: hotelSchema.obj.timeZone, checkInTime: localTime, checkOutTime: localTime, tiers: policySchema.obj.tiers
}, { _id: false, strict: 'throw' });
const cancellationSnapshotSchema = new Schema({
    actorId: objectId, cause: text, refundMinor: integer, policyVersion: integer, occurredAt: { type: Date, required: true }
}, { _id: false, strict: 'throw' });
const bookingSchema = new Schema({
    currency: { type: String, required: true, enum: [PLATFORM_CURRENCY], immutable: true },
    ...bookingEvidenceFields,
    ownerId: objectId, hotelId: objectId, hotelEligibilityEpoch: { ...integer, immutable: true }, reference: {
        type: String, match: /^HTL-\S+$/, default: undefined
    }, status: { ...text, enum: ['PendingPayment', 'Confirmed', 'Completed', 'Expired', 'Cancelled'] }, checkInDate: { ...localDate, immutable: true }, checkOutDate: {
        ...localDate, immutable: true, validate: [{ validator: localDate.validate }, { validator: function (this: {
                    checkInDate: string;
                }, value: string): boolean { return value > this.checkInDate; } }]
    }, rooms: {
        type: [roomSnapshotSchema], required: true, default: undefined, immutable: true, validate: (rooms: RoomSnapshot[]): boolean => rooms.length > 0 && new Set(rooms.map(room => room.roomId.toString())).size === rooms.length && rooms.reduce((sum, room) => sum + room.adultCount, 0) >= 1 && rooms.every(room => room.adultCount + room.childrenAges.length <= room.maxOccupancy)
    }, nightCount: { ...positiveInteger, immutable: true }, totalMinor: { ...positiveInteger, immutable: true }, policySnapshot: {
        type: acceptedPolicySchema, required: true, immutable: true
    }, policyAcceptedAt: { type: Date, default: undefined }, holdExpiresAt: {
        type: Date, required: true, immutable: true
    }, effectiveCheckInAt: {
        type: Date, required: true, immutable: true
    }, effectiveCompletionAt: {
        type: Date, required: true, immutable: true
    }, clientRequestKey: text, requestFingerprint: text, confirmedAt: { type: Date, default: undefined }, completedAt: { type: Date, default: undefined }, expiredAt: { type: Date, default: undefined }, cancelledAt: { type: Date, default: undefined }, cancellation: { type: cancellationSnapshotSchema, default: undefined }, revision: integer
}, {
    collection: 'hotelBookings', timestamps: true, strict: 'throw'
});
bookingSchema.pre('validate', function (): void {
    if (!hasValidHoldClock(this)) this.invalidate('holdExpiresAt', 'Hold timestamps must use UTC seconds and an exact 600-second duration.');
    if (this.invalidation && (!this.inventoryReleasedAt || !['PendingPayment', 'Expired'].includes(this.status) || this.inventoryReleasedAt < this.invalidation.effectiveAt)) this.invalidate('invalidation', 'Invalidated holds require release evidence and remain PendingPayment until timeout.');
    if (this.checkInDate && this.checkOutDate && this.rooms) {
        const expectedNights = (Date.parse(`${this.checkOutDate}T00:00:00Z`) - Date.parse(`${this.checkInDate}T00:00:00Z`)) / 86400000;
        if (this.nightCount !== expectedNights) this.invalidate('nightCount', 'Night count must equal the half-open local-date stay duration.');
        if (!this.rooms.every(room => room.stayTotalMinor === room.nightlyPriceMinor * this.nightCount)) this.invalidate('rooms', 'Each captured room total must equal nightly price multiplied by night count.');
        if (this.totalMinor !== this.rooms.reduce((sum, room) => sum + room.stayTotalMinor, 0)) this.invalidate('totalMinor', 'Booking total must equal the sum of captured room totals.');
    }
    if (this.effectiveCheckInAt && this.effectiveCompletionAt && this.effectiveCompletionAt <= this.effectiveCheckInAt) this.invalidate('effectiveCompletionAt', 'Completion instant must be after check-in.');
});
bookingSchema.index({ ownerId: 1, clientRequestKey: 1 }, { unique: true });
bookingSchema.index({ reference: 1 }, { unique: true, partialFilterExpression: { reference: { $type: 'string' } } });
bookingSchema.index({
    ownerId: 1, status: 1, checkInDate: 1, _id: 1
});
bookingSchema.index({
    hotelId: 1, status: 1, checkInDate: 1, _id: 1
});
bookingSchema.index({
    status: 1, holdExpiresAt: 1, _id: 1
});
/**
 * HTL-01/03/04: catalog Idempotency-Key records for the hotel, room and availability POSTs. One record per actor,
 * operation and key; it stores only the canonical-input fingerprint and the created resource id, never the input.
 */
const requestKeySchema = new Schema({
    actorId: { ...objectId, immutable: true }, operation: { ...text, enum: ['CreateHotel', 'CreateRoom', 'AddAvailability', 'CreateReview', 'CancelBooking', 'ReplyToReview'], immutable: true },
    requestKey: { type: String, required: true, minlength: 1, maxlength: 128, match: /^[\x21-\x7e]+$/, immutable: true },
    requestFingerprint: { type: String, required: true, minlength: 64, maxlength: 64, match: /^[a-f0-9]{64}$/, immutable: true },
    resultId: { ...objectId, immutable: true }
}, {
    collection: 'hotelRequestKeys', timestamps: true, strict: 'throw'
});
// The concurrency backstop: two requests with the same actor, operation and key can never both commit.
requestKeySchema.index({ actorId: 1, operation: 1, requestKey: 1 }, { unique: true });
/** HTL-01/03/04/18/23: local structures and uniqueness only; availability and review eligibility require future owning operations. */
export const hotelDefinitions: ModelDefinition[] = [{ name: 'Hotel', schema: hotelSchema }, { name: 'Room', schema: roomSchema }, { name: 'RoomAvailabilityRange', schema: rangeSchema }, { name: 'RoomNightInventory', schema: inventorySchema }, { name: 'Review', schema: reviewSchema }, { name: 'HotelBooking', schema: bookingSchema }, { name: 'HotelRequestKey', schema: requestKeySchema }];

/** HTL-04/18: local date ordering and claim-state deadlines are server-enforced; overlap needs guarded operations. */
export const hotelCollectionRules: Readonly<Record<string, Record<string, unknown>>> = {
    Hotel: { $expr: { $and: [
        // HTL-01: description is always present and may be empty; the generated schema cannot express that.
        { $eq: [{ $type: '$description' }, 'string'] },
        { $lte: [{ $size: '$photoAssetIds' }, 5] }, { $eq: [{ $size: '$photoAssetIds' }, { $size: { $setUnion: ['$photoAssetIds', []] } }] },
        { $in: [{ $type: '$checkInTime' }, ['string', 'null']] }, { $in: [{ $type: '$checkOutTime' }, ['string', 'null']] },
        { $in: [{ $type: '$cancellationPolicy' }, ['object', 'null']] },
        { $cond: [{ $eq: ['$cancellationPolicy', null] }, true, { $allElementsTrue: { $map: { input: '$cancellationPolicy.tiers', as: 'tier', in: { $regexMatch: { input: { $toString: '$$tier.refundPercentage' }, regex: '^(0|[1-9][0-9]?|100)(\\.[0-9]{1,2})?$' } } } } }] },
        { $cond: [{ $eq: ['$cancellationPolicy', null] }, true, { $eq: [{ $size: '$cancellationPolicy.tiers' }, { $size: { $setUnion: ['$cancellationPolicy.tiers.daysBeforeCheckIn', []] } }] }] },
    ] } },
    Review: { $expr: { $in: [{ $type: '$deletedAt' }, ['date', 'null']] } },
    RoomAvailabilityRange: { $expr: { $gt: ['$endDate', '$startDate'] } },
    HotelBooking: { $expr: { $and: [bookingClockExpression(),
        { $gt: ['$checkOutDate', '$checkInDate'] },
        { $eq: ['$nightCount', { $divide: [{ $subtract: [{ $dateFromString: { dateString: '$checkOutDate', format: '%Y-%m-%d', timezone: 'UTC' } }, { $dateFromString: { dateString: '$checkInDate', format: '%Y-%m-%d', timezone: 'UTC' } }] }, 86400000] }] },
        { $gt: [{ $size: '$rooms' }, 0] }, { $eq: [{ $size: '$rooms' }, { $size: { $setUnion: ['$rooms.roomId', []] } }] },
        { $gte: [{ $sum: '$rooms.adultCount' }, 1] }, { $eq: ['$totalMinor', { $sum: '$rooms.stayTotalMinor' }] },
        { $allElementsTrue: { $map: { input: '$rooms', as: 'room', in: { $and: [
            { $lte: [{ $add: ['$$room.adultCount', { $size: '$$room.childrenAges' }] }, '$$room.maxOccupancy'] },
            { $eq: ['$$room.stayTotalMinor', { $multiply: ['$$room.nightlyPriceMinor', '$nightCount'] }] },
        ] } } } },
        { $gt: ['$effectiveCompletionAt', '$effectiveCheckInAt'] },
    ] } },
    RoomNightInventory: { $expr: { $or: [
        { $and: [{ $eq: ['$state', 'Held'] }, { $eq: [{ $type: '$holdExpiresAt' }, 'date'] }] },
        { $and: [{ $eq: ['$state', 'Booked'] }, { $eq: [{ $type: '$holdExpiresAt' }, 'null'] }] },
    ] } },
};
