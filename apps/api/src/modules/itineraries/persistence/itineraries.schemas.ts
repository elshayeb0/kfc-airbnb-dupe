import { ModelDefinition } from '@nestjs/mongoose';
import { Schema, Types } from 'mongoose';
export const maximumItineraryDays: number = 60;
const integer = {
    type: Number, required: true, min: 0, max: Number.MAX_SAFE_INTEGER, validate: Number.isSafeInteger
} as const;
const text = {
    type: String, required: true, trim: true
} as const;
const objectId = { type: Schema.Types.ObjectId, required: true } as const;
const localDate = { ...text, validate: (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value } as const;
const currency = { ...text, match: /^[A-Z]{3}$/ } as const;
/** ITN-14: inspect the decimal representation directly so tiny negatives cannot underflow to zero. */
function isNonnegativeDecimal(value: Types.Decimal128): boolean {
    const representation: string = value.toString();
    return /^\+?(?:\d+(?:\.\d*)?|\.\d+)(?:E[+-]?\d+)?$/i.test(representation);
}
const amount = {
    type: Schema.Types.Decimal128, required: true, min: 0, validate: isNonnegativeDecimal
} as const;
const daySchema = new Schema({
    _id: objectId, cityId: text, notes: { type: String }
}, { _id: false, strict: 'throw' });
/** ITN-21: root creator and immediate source of a clone; sourceAuthorId keeps the immediate source credit even after that source is deleted. */
const attributionSchema = new Schema({
    originalItineraryId: objectId, originalAuthorId: objectId, sourceItineraryId: objectId, sourceAuthorId: objectId, authorName: text
}, { _id: false, strict: 'throw' });
const itinerarySchema = new Schema({
    ownerId: objectId, title: { ...text, maxlength: 100 }, countryCodes: {
        type: [String], required: true, default: undefined, validate: (values: string[]): boolean => values.length > 0 && values.every(value => value.trim().length > 0) && new Set(values).size === values.length
    },
    startDate: localDate, days: {
        type: [daySchema], required: true, default: undefined, validate: (days: {
            _id: Types.ObjectId;
        }[]): boolean => days.length <= maximumItineraryDays && new Set(days.map(day => day._id.toString())).size === days.length
    },
    visibility: { ...text, enum: ['Private', 'Public'] }, moderationState: { ...text, enum: ['Visible', 'Hidden'] }, cloneAttribution: { type: attributionSchema, default: null, immutable: true }, revision: integer
}, {
    collection: 'itineraries', timestamps: true, strict: 'throw'
});
itinerarySchema.index({
    ownerId: 1, updatedAt: -1, _id: -1
});
const costSchema = new Schema({ amount, currency }, { _id: false, strict: 'throw' });
const activitySchema = new Schema({
    itineraryId: objectId, dayId: objectId, name: text, description: text, time: {
        type: String, match: /^([01]\d|2[0-3]):[0-5]\d$/, default: undefined
    }, cost: { type: costSchema, default: undefined }, imageAssetIds: {
        type: [Schema.Types.ObjectId], required: true, default: undefined, validate: (values: Types.ObjectId[]): boolean => values.length <= 5 && new Set(values.map(value => value.toString())).size === values.length
    }, attractionId: { type: String, default: undefined }
}, {
    collection: 'activities', timestamps: true, strict: 'throw'
});
activitySchema.index({ itineraryId: 1, dayId: 1 });
const budgetSchema = new Schema({
    itineraryId: objectId, dayId: objectId, category: { ...text, enum: ['Food', 'Accommodation', 'LocalTransport', 'Activities'] }, amount, currency, description: { type: String, default: undefined }
}, {
    collection: 'budgetEntries', timestamps: true, strict: 'throw'
});
budgetSchema.index({ itineraryId: 1, dayId: 1 });
const transportSchema = new Schema({
    itineraryId: objectId, dayId: objectId, mode: text, fromCityId: text, toCityId: text, amount, currency
}, {
    collection: 'transportCosts', timestamps: true, strict: 'throw'
});
transportSchema.index({ itineraryId: 1, dayId: 1 });
const snapshotSchema = new Schema({
    baseCurrency: { ...text, enum: ['USD'] }, cacheDay: localDate, rateDate: { type: Date, required: true }, rates: {
        type: Map, of: { type: Schema.Types.Decimal128, min: 0, exclusiveMinimum: true, validate: (value: Types.Decimal128): boolean => isNonnegativeDecimal(value) && !/^0(?:\.0*)?(?:E[+-]?\d+)?$/i.test(value.toString()) }, required: true, validate: (rates: Map<string, Types.Decimal128>): boolean => rates.size > 0 && [...rates.keys()].every(key => /^[A-Z]{3}$/.test(key)) && /^1(?:\.0*)?$/.test(rates.get('USD')?.toString() ?? '')
    }, fetchedAt: { type: Date, required: true }, provider: { ...text, enum: ['FXRatesAPI'] }
}, {
    collection: 'exchangeRateSnapshots', timestamps: { createdAt: true, updatedAt: false }, strict: 'throw'
});
snapshotSchema.index({ baseCurrency: 1, cacheDay: 1 }, { unique: true });
snapshotSchema.index({ baseCurrency: 1, fetchedAt: -1 });
const claimSchema = new Schema({
    _id: { ...text, match: /^FXRatesAPI:USD:\d{4}-\d{2}-\d{2}$/ }, state: { ...text, enum: ['Ready', 'Refreshing', 'Succeeded', 'Failed'] }, leaseToken: { type: String, default: undefined }, leaseUntil: { type: Date, default: undefined }, attemptCount: integer, nextAttemptAt: { type: Date, default: undefined }, snapshotId: { type: Schema.Types.ObjectId, default: undefined }, lastErrorCode: { type: String, default: undefined }
}, {
    collection: 'fxRefreshClaims', timestamps: true, strict: 'throw'
});
claimSchema.index({
    state: 1, nextAttemptAt: 1, leaseUntil: 1
});
/** ITN-01: one record per owner and Idempotency-Key; it survives itinerary deletion and keeps no response body. */
const creationRecordSchema = new Schema({
    ownerId: objectId, idempotencyKey: { ...text, maxlength: 128 }, fingerprint: { ...text, match: /^[0-9a-f]{64}$/ }, itineraryId: objectId, expiresAt: { type: Date, required: true }
}, {
    collection: 'itineraryCreationRecords', timestamps: { createdAt: true, updatedAt: false }, strict: 'throw'
});
creationRecordSchema.index({ ownerId: 1, idempotencyKey: 1 }, { unique: true });
/** Housekeeping only: the service compares expiresAt itself, because database TTL cleanup can run late. */
creationRecordSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
/** ITN-05: one record per owner and Idempotency-Key for adding a day; it survives day deletion and keeps no response body. */
const dayCreationRecordSchema = new Schema({
    ownerId: objectId, idempotencyKey: { ...text, maxlength: 128 }, fingerprint: { ...text, match: /^[0-9a-f]{64}$/ }, itineraryId: objectId, dayId: objectId, expiresAt: { type: Date, required: true }
}, {
    collection: 'itineraryDayCreationRecords', timestamps: { createdAt: true, updatedAt: false }, strict: 'throw'
});
dayCreationRecordSchema.index({ ownerId: 1, idempotencyKey: 1 }, { unique: true });
/** Housekeeping only: the service compares expiresAt itself, because database TTL cleanup can run late. */
dayCreationRecordSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
/** The kinds of itinerary child that are created with an Idempotency-Key. */
export const itineraryChildKinds = ['Activity', 'Budget', 'Transport', 'Clone', 'BookingLink'] as const;
/** ITN-10/14/16/21: one record per owner, kind (child or clone) and Idempotency-Key; it survives child deletion and keeps no response body. */
const childCreationRecordSchema = new Schema({
    ownerId: objectId, kind: { ...text, enum: itineraryChildKinds }, idempotencyKey: { ...text, maxlength: 128 }, fingerprint: { ...text, match: /^[0-9a-f]{64}$/ }, itineraryId: objectId, childId: objectId, expiresAt: { type: Date, required: true }
}, {
    collection: 'itineraryChildCreationRecords', timestamps: { createdAt: true, updatedAt: false }, strict: 'throw'
});
childCreationRecordSchema.index({ ownerId: 1, kind: 1, idempotencyKey: 1 }, { unique: true });
/** Housekeeping only: the service compares expiresAt itself, because database TTL cleanup can run late. */
childCreationRecordSchema.index({ expiresAt: 1 }, { expireAfterSeconds: 0 });
/**
 * ITN-27: one owner link from an itinerary day to a booking held by Flights or Hotels. Only the reference is stored; the
 * booking itself, its status and its USD total stay with the owning domain and are read when needed. One booking can be
 * linked at most once per itinerary, so the budget never counts it twice.
 */
const bookingLinkSchema = new Schema({
    itineraryId: objectId, dayId: objectId, ownerId: objectId, bookingKind: { ...text, enum: ['Flight', 'Hotel'] }, bookingId: objectId
}, {
    collection: 'itineraryBookingLinks', timestamps: { createdAt: true, updatedAt: false }, strict: 'throw'
});
bookingLinkSchema.index({ itineraryId: 1, bookingKind: 1, bookingId: 1 }, { unique: true });
bookingLinkSchema.index({ itineraryId: 1, dayId: 1 });
/** ITN-01/05/10/14/16/18/27: setup definitions; no cloning, access, conversion or FX refresh operations. */
export const itineraryDefinitions: ModelDefinition[] = [{ name: 'Itinerary', schema: itinerarySchema }, { name: 'Activity', schema: activitySchema }, { name: 'BudgetEntry', schema: budgetSchema }, { name: 'TransportCost', schema: transportSchema }, { name: 'ExchangeRateSnapshot', schema: snapshotSchema }, { name: 'FxRefreshClaim', schema: claimSchema }, { name: 'ItineraryCreationRecord', schema: creationRecordSchema }, { name: 'ItineraryDayCreationRecord', schema: dayCreationRecordSchema }, { name: 'ItineraryChildCreationRecord', schema: childCreationRecordSchema }, { name: 'ItineraryBookingLink', schema: bookingLinkSchema }];

/** ITN-01/05: stable bounded day identities and explicit country choices also hold for raw writes. */
export const itineraryCollectionRules: Readonly<Record<string, Record<string, unknown>>> = {
    Activity: { $expr: { $and: [{ $lte: [{ $size: '$imageAssetIds' }, 5] }, { $eq: [{ $size: '$imageAssetIds' }, { $size: { $setUnion: ['$imageAssetIds', []] } }] }] } },
    Itinerary: { $expr: { $and: [
        { $in: [{ $type: '$cloneAttribution' }, ['object', 'null']] },
        { $allElementsTrue: { $map: { input: '$countryCodes', as: 'country', in: { $gt: [{ $strLenCP: { $trim: { input: '$$country' } } }, 0] } } } },
        { $lte: [{ $size: '$days' }, maximumItineraryDays] },
        { $eq: [{ $size: '$days' }, { $size: { $setUnion: ['$days._id', []] } }] },
        { $gt: [{ $size: '$countryCodes' }, 0] },
        { $eq: [{ $size: '$countryCodes' }, { $size: { $setUnion: ['$countryCodes', []] } }] },
    ] } },
};
