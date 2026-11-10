import { ModelDefinition } from '@nestjs/mongoose';
import { InferSchemaType, Schema, Types } from 'mongoose';
export const maximumCabinClasses: number = 4;
const integer = {
    type: Number, required: true, min: 0, max: Number.MAX_SAFE_INTEGER, validate: Number.isSafeInteger
} as const;
const positiveInteger = { ...integer, min: 1 } as const;
const text = {
    type: String, required: true, trim: true
} as const;
const localDate = { ...text, validate: (value: string): boolean => /^\d{4}-\d{2}-\d{2}$/.test(value) && Number.isFinite(Date.parse(value)) && new Date(`${value}T00:00:00Z`).toISOString().slice(0, 10) === value } as const;
const tierSchema = new Schema({ daysBeforeDeparture: integer, refundPercentage: {
        type: Number, required: true, min: 0, max: 100
    } }, { _id: false, strict: 'throw' });
const cancellationSchema = new Schema({ version: integer, tiers: {
        type: [tierSchema], required: true, default: undefined, validate: (tiers: {
            daysBeforeDeparture: number;
        }[]): boolean => new Set(tiers.map(tier => tier.daysBeforeDeparture)).size === tiers.length
    } }, { _id: false, strict: 'throw' });
const baggageSchema = new Schema({
    version: integer, extraBagUnitPriceUsdMinor: positiveInteger, maxExtraBagCount: integer
}, { _id: false, strict: 'throw' });
const cabinSchema = new Schema({
    cabinClass: { ...text, enum: ['Economy', 'PremiumEconomy', 'Business', 'First'] },
    capacity: positiveInteger, heldSeats: integer, bookedSeats: integer, fareUsdMinor: positiveInteger,
    freeBagCount: integer, maxBagWeightKg: {
        type: Number, required: true, min: Number.MIN_VALUE, validate: Number.isFinite
    }, priceVersion: integer
}, { _id: false, strict: 'throw' });
type Cabin = InferSchemaType<typeof cabinSchema>;
const airlineSchema = new Schema({
    name: text, code: { ...text, uppercase: true }, logoAssetId: { type: Schema.Types.ObjectId, default: undefined }, status: { ...text, enum: ['Active', 'Deactivated'] }, extraBaggagePolicy: { type: baggageSchema, required: true }, cancellationPolicy: { type: cancellationSchema, required: true }, revision: integer
}, {
    collection: 'airlines', timestamps: true, strict: 'throw'
});
const flightSchema = new Schema({
    airlineId: { type: Schema.Types.ObjectId, required: true }, flightNumber: { ...text, uppercase: true }, departureAirportCode: text,
    arrivalAirportCode: { ...text, validate: function (this: {
            departureAirportCode: string;
        }, value: string): boolean { return value !== this.departureAirportCode; } },
    departureAt: { type: Date, required: true }, arrivalAt: {
        type: Date, required: true, validate: function (this: {
            departureAt: Date;
        }, value: Date): boolean { return value > this.departureAt; }
    },
    departureLocalDate: localDate, status: { ...text, enum: ['Scheduled', 'Cancelled', 'Departed'] },
    cabins: {
        type: [cabinSchema], required: true, default: undefined, validate: { validator: (cabins: Cabin[]): boolean => cabins.length <= maximumCabinClasses && new Set(cabins.map(cabin => cabin.cabinClass)).size === cabins.length && cabins.every(cabin => cabin.heldSeats + cabin.bookedSeats <= cabin.capacity), message: 'Flight cabins require unique classes, at most four entries, and held plus booked seats within capacity.' }
    }, revision: integer
}, {
    collection: 'flights', timestamps: true, strict: 'throw'
});
flightSchema.index({
    airlineId: 1, flightNumber: 1, departureLocalDate: 1
}, { unique: true });
flightSchema.index({
    departureAirportCode: 1, arrivalAirportCode: 1, departureLocalDate: 1, status: 1, departureAt: 1, _id: 1
});
flightSchema.index({
    status: 1, departureAt: 1, _id: 1
});
const objectId = { type: Schema.Types.ObjectId, required: true } as const;
const passengerSchema = new Schema({
    passengerId: objectId, fullName: text, dateOfBirth: localDate, passportOrIdNumber: text
}, { _id: false, strict: 'throw' });
const chargeSchema = new Schema({
    passengerId: objectId, category: { ...text, enum: ['Adult', 'Child', 'Infant'] }, occupiesSeat: {
        type: Boolean, required: true, validate: function (this: {
            category: string;
        }, value: boolean): boolean { return value === (this.category !== 'Infant'); }
    }, fareUsdMinor: integer, extraBagWeightsKg: {
        type: [{
                type: Number, min: Number.MIN_VALUE, validate: Number.isFinite
            }], required: true, default: undefined
    }, extraBaggageUsdMinor: integer
}, { _id: false, strict: 'throw' });
const segmentBaggageSchema = new Schema({
    version: integer, freeBagCount: integer, maxBagWeightKg: {
        type: Number, required: true, min: Number.MIN_VALUE, validate: Number.isFinite
    }, extraBagUnitPriceUsdMinor: positiveInteger, maxExtraBagCount: integer
}, { _id: false, strict: 'throw' });
const segmentSchema = new Schema({
    flightId: objectId, airlineId: objectId, cabinClass: { ...text, enum: ['Economy', 'PremiumEconomy', 'Business', 'First'] }, flightNumber: text, departureAirportCode: text, arrivalAirportCode: text, selectedDepartureAt: { type: Date, required: true }, selectedArrivalAt: {
        type: Date, required: true, validate: function (this: {
            selectedDepartureAt: Date;
        }, value: Date): boolean { return value > this.selectedDepartureAt; }
    }, cabinFareUsdMinor: positiveInteger, priceVersion: integer, passengerCharges: {
        type: [chargeSchema], required: true, default: undefined, validate: (charges: {
            passengerId: Types.ObjectId;
        }[]): boolean => charges.length > 0 && new Set(charges.map(charge => charge.passengerId.toString())).size === charges.length
    }, seatCount: positiveInteger, totalUsdMinor: positiveInteger, baggagePolicy: { type: segmentBaggageSchema, required: true }
}, { _id: false, strict: 'throw' });
type SegmentSnapshot = InferSchemaType<typeof segmentSchema>;
/** FLT-19/21: local snapshot arithmetic only; live eligibility and atomic inventory effects remain owning-operation work. */
function hasConsistentSegmentAmounts(segment: SegmentSnapshot): boolean {
    const charges = segment.passengerCharges;
    return segment.seatCount === charges.filter(charge => charge.occupiesSeat).length
        && segment.totalUsdMinor === charges.reduce((sum, charge) => sum + charge.fareUsdMinor + charge.extraBaggageUsdMinor, 0)
        && charges.every(charge => charge.extraBagWeightsKg.length <= segment.baggagePolicy.maxExtraBagCount
            && charge.extraBagWeightsKg.every(weight => weight <= segment.baggagePolicy.maxBagWeightKg));
}
const cancellationSnapshotSchema = new Schema({
    actorId: objectId, cause: text, refundUsdMinor: integer, policyVersion: integer, occurredAt: { type: Date, required: true }
}, { _id: false, strict: 'throw' });
const bookingSchema = new Schema({
    ownerId: objectId, reference: {
        type: String, match: /^FLT-\S+$/, default: undefined
    }, status: { ...text, enum: ['PendingPayment', 'Confirmed', 'Completed', 'Expired', 'Cancelled'] }, segments: {
        type: [segmentSchema], required: true, default: undefined, immutable: true, validate: (segments: SegmentSnapshot[]): boolean => segments.length >= 1 && segments.length <= 2 && segments.every(hasConsistentSegmentAmounts)
    }, passengers: {
        type: [passengerSchema], required: true, default: undefined, immutable: true, validate: (passengers: {
            passengerId: Types.ObjectId;
        }[]): boolean => passengers.length > 0 && new Set(passengers.map(passenger => passenger.passengerId.toString())).size === passengers.length
    }, totalUsdMinor: { ...positiveInteger, immutable: true }, policySnapshot: {
        type: cancellationSchema, required: true, immutable: true
    }, policyAcceptedAt: { type: Date, default: undefined }, holdExpiresAt: {
        type: Date, required: true, immutable: true
    }, clientRequestKey: text, requestFingerprint: text, confirmedAt: { type: Date, default: undefined }, completedAt: { type: Date, default: undefined }, expiredAt: { type: Date, default: undefined }, cancelledAt: { type: Date, default: undefined }, cancellation: { type: cancellationSnapshotSchema, default: undefined }, revision: integer
}, {
    collection: 'flightBookings', timestamps: true, strict: 'throw'
});
bookingSchema.pre('validate', function (): void {
    if (this.segments && this.passengers) {
        const passengerIds = new Set(this.passengers.map(passenger => passenger.passengerId.toString()));
        if (!this.segments.every(segment => segment.passengerCharges.length === passengerIds.size && segment.passengerCharges.every(charge => passengerIds.has(charge.passengerId.toString())))) {
            this.invalidate('segments', 'Each segment must capture exactly one charge for each booked passenger.');
        }
        if (this.totalUsdMinor !== this.segments.reduce((sum, segment) => sum + segment.totalUsdMinor, 0)) {
            this.invalidate('totalUsdMinor', 'Booking total must equal the sum of captured segment totals.');
        }
    }
});
bookingSchema.index({ ownerId: 1, clientRequestKey: 1 }, { unique: true });
bookingSchema.index({ reference: 1 }, { unique: true, partialFilterExpression: { reference: { $type: 'string' } } });
bookingSchema.index({
    ownerId: 1, status: 1, createdAt: -1, _id: -1
});
bookingSchema.index({
    'segments.flightId': 1, status: 1, _id: 1
});
bookingSchema.index({
    status: 1, holdExpiresAt: 1, _id: 1
});
/** FLT-01/03/04/05/08/09: private catalog schemas; setup tooling only. No booking operation is implemented. */
export const flightDefinitions: ModelDefinition[] = [{ name: 'Airline', schema: airlineSchema }, { name: 'Flight', schema: flightSchema }, { name: 'FlightBooking', schema: bookingSchema }];

/** FLT-03/04/05: database backstops for raw writes; transactions and live eligibility remain operations. */
export const flightCollectionRules: Readonly<Record<string, Record<string, unknown>>> = {
    Flight: { $expr: { $and: [
        { $lte: [{ $size: '$cabins' }, maximumCabinClasses] },
        { $eq: [{ $size: '$cabins' }, { $size: { $setUnion: ['$cabins.cabinClass', []] } }] },
        { $allElementsTrue: { $map: { input: '$cabins', as: 'cabin', in: { $lte: [{ $add: ['$$cabin.heldSeats', '$$cabin.bookedSeats'] }, '$$cabin.capacity'] } } } },
        { $ne: ['$departureAirportCode', '$arrivalAirportCode'] },
        { $gt: ['$arrivalAt', '$departureAt'] },
    ] } },
};
