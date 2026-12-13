import { PLATFORM_CURRENCY } from '../../../platform/money';
import { eligibilityFields } from '../../../database/eligibility';
import { bookingEvidenceFields, bookingClockExpression, hasValidHoldClock } from '../../../database/booking-evidence';
import { ModelDefinition } from '@nestjs/mongoose';
import { InferSchemaType, Schema, Types } from 'mongoose';
import { isSupportedRefundPercentage } from '../flights.rules';
import { maximumSeatLetters, maximumSeatRow } from '../flight-seat.rules';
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
        type: Number, required: true, min: 0, max: 100, validate: isSupportedRefundPercentage
    } }, { _id: false, strict: 'throw' });
const cancellationSchema = new Schema({ version: integer, tiers: {
        type: [tierSchema], required: true, default: undefined, validate: (tiers: {
            daysBeforeDeparture: number;
        }[]): boolean => new Set(tiers.map(tier => tier.daysBeforeDeparture)).size === tiers.length
    } }, { _id: false, strict: 'throw' });
const baggageSchema = new Schema({
    version: integer, extraBagUnitPriceMinor: positiveInteger, maxExtraBagCount: integer
}, { _id: false, strict: 'throw' });
/** FLT-28: optional seat grid of a cabin; seat numbers are row + letter (for example `12C`). */
const seatLayoutSchema = new Schema({
    firstRow: { ...positiveInteger, max: maximumSeatRow }, lastRow: { ...positiveInteger, max: maximumSeatRow },
    letters: {
        type: [{ type: String, match: /^[A-Z]$/ }], required: true, default: undefined,
        validate: (letters: string[]): boolean => letters.length >= 1 && letters.length <= maximumSeatLetters && new Set(letters).size === letters.length
    }
}, { _id: false, strict: 'throw' });
const cabinSchema = new Schema({
    cabinClass: { ...text, enum: ['Economy', 'PremiumEconomy', 'Business', 'First'] },
    capacity: positiveInteger, heldSeats: integer, bookedSeats: integer, fareMinor: positiveInteger,
    freeBagCount: integer, maxBagWeightKg: {
        type: Number, required: true, min: Number.MIN_VALUE, validate: Number.isFinite
    }, priceVersion: integer, seatLayout: { type: seatLayoutSchema, default: undefined }
}, { _id: false, strict: 'throw' });
type Cabin = InferSchemaType<typeof cabinSchema>;
const airlineSchema = new Schema({
    ...eligibilityFields,
    name: text, code: { ...text, uppercase: true }, logoAssetId: { type: Schema.Types.ObjectId, default: undefined }, status: { ...text, enum: ['Active', 'Deactivated'] }, extraBaggagePolicy: { type: baggageSchema, default: null }, cancellationPolicy: { type: cancellationSchema, default: null }, revision: integer
}, {
    collection: 'airlines', timestamps: true, strict: 'throw'
});
airlineSchema.index({ code: 1 }, { unique: true });
const flightSchema = new Schema({
    ...eligibilityFields,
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
    }, fareMinor: integer, extraBagWeightsKg: {
        type: [{
                type: Number, min: Number.MIN_VALUE, validate: Number.isFinite
            }], required: true, default: undefined
    }, extraBaggageMinor: integer
}, { _id: false, strict: 'throw' });
const segmentBaggageSchema = new Schema({
    version: integer, freeBagCount: integer, maxBagWeightKg: {
        type: Number, required: true, min: Number.MIN_VALUE, validate: Number.isFinite
    }, extraBagUnitPriceMinor: positiveInteger, maxExtraBagCount: integer
}, { _id: false, strict: 'throw' });
const segmentSchema = new Schema({
    flightId: objectId, airlineId: objectId, airlineEligibilityEpoch: integer, flightEligibilityEpoch: integer, flightRevision: integer, cabinClass: { ...text, enum: ['Economy', 'PremiumEconomy', 'Business', 'First'] }, flightNumber: text, departureAirportCode: text, arrivalAirportCode: text, selectedDepartureAt: { type: Date, required: true }, selectedArrivalAt: {
        type: Date, required: true, validate: function (this: {
            selectedDepartureAt: Date;
        }, value: Date): boolean { return value > this.selectedDepartureAt; }
    }, cabinFareMinor: positiveInteger, priceVersion: integer, passengerCharges: {
        type: [chargeSchema], required: true, default: undefined, validate: (charges: {
            passengerId: Types.ObjectId;
        }[]): boolean => charges.length > 0 && new Set(charges.map(charge => charge.passengerId.toString())).size === charges.length
    }, seatCount: positiveInteger, totalMinor: positiveInteger, baggagePolicy: { type: segmentBaggageSchema, required: true }
}, { _id: false, strict: 'throw' });
type SegmentSnapshot = InferSchemaType<typeof segmentSchema>;
/** FLT-19/21: local snapshot arithmetic only; live eligibility and atomic inventory effects remain owning-operation work. */
function hasConsistentSegmentAmounts(segment: SegmentSnapshot): boolean {
    const charges = segment.passengerCharges;
    return segment.seatCount === charges.filter(charge => charge.occupiesSeat).length
        && segment.totalMinor === charges.reduce((sum, charge) => sum + charge.fareMinor + charge.extraBaggageMinor, 0)
        && charges.every(charge => charge.extraBagWeightsKg.length <= segment.baggagePolicy.maxExtraBagCount
            && charge.extraBagWeightsKg.every(weight => weight <= segment.baggagePolicy.maxBagWeightKg));
}
const cancellationSnapshotSchema = new Schema({
    actorId: objectId, cause: text, refundMinor: integer, policyVersion: integer, occurredAt: { type: Date, required: true }
}, { _id: false, strict: 'throw' });
const inventoryClaimSchema = new Schema({
    flightId: objectId, cabinClass: { ...text, enum: ['Economy', 'PremiumEconomy', 'Business', 'First'] }, seatCount: positiveInteger,
    disposition: { ...text, enum: ['Held', 'Booked', 'Released', 'Consumed'] }, releasedAt: { type: Date, default: null }, consumedAt: { type: Date, default: null },
}, { _id: false, strict: 'throw' });
const membershipSchema = new Schema({
    flightId: objectId, heldFromRevision: integer, heldUntilRevision: { type: Number, min: 0, max: Number.MAX_SAFE_INTEGER, validate: (value: number | null): boolean => value === null || Number.isSafeInteger(value), default: null },
    confirmedFromRevision: { type: Number, min: 0, max: Number.MAX_SAFE_INTEGER, validate: (value: number | null): boolean => value === null || Number.isSafeInteger(value), default: null }, confirmedUntilRevision: { type: Number, min: 0, max: Number.MAX_SAFE_INTEGER, validate: (value: number | null): boolean => value === null || Number.isSafeInteger(value), default: null },
}, { _id: false, strict: 'throw' });
const bookingSchema = new Schema({
    currency: { type: String, required: true, enum: [PLATFORM_CURRENCY], immutable: true },
    ...bookingEvidenceFields,
    flightMemberships: { type: [membershipSchema], required: true, default: undefined },
    inventoryClaims: { type: [inventoryClaimSchema], required: true, default: undefined },
    ownerId: objectId, reference: {
        type: String, match: /^FLT-\S+$/, default: undefined
    }, status: { ...text, enum: ['PendingPayment', 'Confirmed', 'Completed', 'Expired', 'Cancelled'] }, segments: {
        // Active segments may change only through the owning FLT-27 settlement transaction; the journal retains prior evidence.
        type: [segmentSchema], required: true, default: undefined, validate: (segments: SegmentSnapshot[]): boolean => segments.length >= 1 && segments.length <= 2 && new Set(segments.map(segment => segment.flightId.toString())).size === segments.length && segments.every(hasConsistentSegmentAmounts)
    }, passengers: {
        type: [passengerSchema], required: true, default: undefined, immutable: true, validate: (passengers: {
            passengerId: Types.ObjectId;
        }[]): boolean => passengers.length > 0 && new Set(passengers.map(passenger => passenger.passengerId.toString())).size === passengers.length
    // Active total is reconciled to active segments by the collection validator; the journal retains prior amounts.
    }, totalMinor: positiveInteger, policySnapshot: {
        // Only the owning modification settlement may replace accepted outbound terms;
        // the journal retains both immutable policy snapshots.
        type: cancellationSchema, required: true
    }, policyAcceptedAt: { type: Date, default: undefined }, holdExpiresAt: {
        type: Date, required: true, immutable: true
    }, clientRequestKey: text, requestFingerprint: text, confirmedAt: { type: Date, default: undefined }, completedAt: { type: Date, default: undefined }, expiredAt: { type: Date, default: undefined }, cancelledAt: { type: Date, default: undefined }, cancellation: { type: cancellationSnapshotSchema, default: undefined }, revision: integer
}, {
    collection: 'flightBookings', timestamps: true, strict: 'throw'
});
bookingSchema.pre('validate', function (): void {
    if (!hasValidHoldClock(this)) this.invalidate('holdExpiresAt', 'Hold timestamps must use UTC seconds and an exact 600-second duration.');
    if (this.invalidation && (!this.inventoryReleasedAt || !['PendingPayment', 'Expired'].includes(this.status) || this.inventoryReleasedAt < this.invalidation.effectiveAt)) this.invalidate('invalidation', 'Invalidated holds require release evidence and remain PendingPayment until timeout.');
    if (this.segments && this.inventoryClaims && this.flightMemberships) {
        const segments = this.segments;
        if (this.inventoryClaims.length !== segments.length || !segments.every(segment => this.inventoryClaims.filter(claim => claim.flightId.equals(segment.flightId) && claim.cabinClass === segment.cabinClass && claim.seatCount === segment.seatCount).length === 1)) this.invalidate('inventoryClaims', 'Each segment must retain exactly one matching inventory disposition.');
        if (this.flightMemberships.length !== segments.length || !segments.every(segment => this.flightMemberships.filter(membership => membership.flightId.equals(segment.flightId)).length === 1)) this.invalidate('flightMemberships', 'Each segment requires exactly one source revision membership interval.');
        if (!this.inventoryClaims.every(claim => claim.disposition === 'Released' ? claim.releasedAt instanceof Date && claim.consumedAt === null : claim.disposition === 'Consumed' ? claim.consumedAt instanceof Date && claim.releasedAt === null : claim.releasedAt === null && claim.consumedAt === null)) this.invalidate('inventoryClaims', 'Released and consumed claims require distinct evidence.');
        if (!this.flightMemberships.every(membership => {
            const heldUntil: number | null | undefined = membership.heldUntilRevision;
            const confirmedFrom: number | null | undefined = membership.confirmedFromRevision;
            const confirmedUntil: number | null | undefined = membership.confirmedUntilRevision;
            if (heldUntil !== null && (typeof heldUntil !== 'number' || heldUntil <= membership.heldFromRevision)) return false;
            if (confirmedFrom === null) return confirmedUntil === null;
            return typeof confirmedFrom === 'number' && typeof heldUntil === 'number' && confirmedFrom >= heldUntil
                && (confirmedUntil === null || typeof confirmedUntil === 'number' && confirmedUntil > confirmedFrom);
        })) this.invalidate('flightMemberships', 'Membership intervals must be ordered half-open source revision ranges.');
    }
    if (this.segments && this.passengers) {
        const passengerIds = new Set(this.passengers.map(passenger => passenger.passengerId.toString()));
        if (!this.segments.every(segment => segment.passengerCharges.length === passengerIds.size && segment.passengerCharges.every(charge => passengerIds.has(charge.passengerId.toString())))) {
            this.invalidate('segments', 'Each segment must capture exactly one charge for each booked passenger.');
        }
        if (this.totalMinor !== this.segments.reduce((sum, segment) => sum + segment.totalMinor, 0)) {
            this.invalidate('totalMinor', 'Booking total must equal the sum of captured segment totals.');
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
/** FLT-01/03/04/28: the catalog operations that carry an Idempotency-Key. */
export const flightRequestOperations = ['CreateAirline', 'CreateFlight', 'AddCabin', 'ChooseSeat'] as const;
/**
 * FLT-01/03/04: one record per actor, operation and Idempotency-Key. It stores only the canonical-input fingerprint and
 * the result id (the flight for AddCabin, the booking for ChooseSeat), never the request body. Records are kept, not TTL-deleted.
 */
const requestKeySchema = new Schema({
    actorId: { ...objectId, immutable: true }, operation: { ...text, enum: flightRequestOperations, immutable: true },
    requestKey: { type: String, required: true, minlength: 1, maxlength: 128, match: /^[\x21-\x7e]+$/, immutable: true },
    requestFingerprint: { type: String, required: true, match: /^[a-f0-9]{64}$/, immutable: true },
    resultId: { ...objectId, immutable: true }
}, {
    collection: 'flightRequestKeys', timestamps: true, strict: 'throw'
});
// The concurrency backstop: two requests with the same actor, operation and key can never both commit.
requestKeySchema.index({ actorId: 1, operation: 1, requestKey: 1 }, { unique: true });
/**
 * FLT-28: one chosen seat of one traveler on one booked flight. The unique (flight, cabin, seat) index makes concurrent
 * picks of the same seat commit at most once; the unique (booking, flight, traveler) index keeps one seat per traveler per
 * segment. Released seats are deleted (booking or flight cancellation); this is not booking history.
 */
const seatAssignmentSchema = new Schema({
    flightId: { ...objectId, immutable: true }, cabinClass: { ...text, enum: ['Economy', 'PremiumEconomy', 'Business', 'First'], immutable: true },
    seatCode: { type: String, required: true, match: /^[1-9]\d{0,2}[A-Z]$/, immutable: true },
    bookingId: { ...objectId, immutable: true }, passengerId: { ...objectId, immutable: true }, ownerId: { ...objectId, immutable: true }
}, {
    collection: 'flightSeatAssignments', timestamps: { createdAt: true, updatedAt: false }, strict: 'throw'
});
seatAssignmentSchema.index({ flightId: 1, cabinClass: 1, seatCode: 1 }, { unique: true });
seatAssignmentSchema.index({ bookingId: 1, flightId: 1, passengerId: 1 }, { unique: true });

/** FLT-27: isolated, durable replacement reservation and internal application evidence. */
const modificationApplicationSchema = new Schema({
    appliedAt: { type: Date, required: true }, priorBookingRevision: integer,
    originalMembership: { type: membershipSchema, required: true }, replacementConfirmedRevision: positiveInteger,
    financialKind: { ...text, enum: ['EqualFare', 'AdditionalPayment', 'FareRefund'] },
    financialAmountMinor: integer,
    paymentId: { type: Schema.Types.ObjectId, default: null },
    refundIds: { type: [Schema.Types.ObjectId], required: true, default: undefined },
}, { _id: false, strict: 'throw' });
const modificationPaymentAcceptanceSchema = new Schema({
    acceptedAt: { type: Date, required: true }, paymentId: objectId,
}, { _id: false, strict: 'throw' });
const modificationSchema = new Schema({
    bookingId: { ...objectId, immutable: true }, ownerId: { ...objectId, immutable: true },
    requestKey: { type: String, required: true, match: /^[\x21-\x7e]{1,128}$/, immutable: true },
    requestFingerprint: { type: String, required: true, match: /^[a-f0-9]{64}$/, immutable: true },
    quoteFingerprint: { type: String, required: true, match: /^[a-f0-9]{64}$/, immutable: true },
    sourceBookingRevision: { ...integer, immutable: true },
    ownerEligibilityEpoch: { ...integer, immutable: true },
    segmentIndex: { ...integer, max: 1, immutable: true },
    revenueAirlineId: { ...objectId, immutable: true },
    original: { type: segmentSchema, required: true, immutable: true },
    replacement: { type: segmentSchema, required: true, immutable: true },
    originalPolicy: { type: cancellationSchema, required: true, immutable: true },
    replacementPolicy: { type: cancellationSchema, required: true, immutable: true },
    originalTotalMinor: { ...positiveInteger, immutable: true },
    replacementTotalMinor: { ...positiveInteger, immutable: true },
    originalDepartureAt: { type: Date, required: true, immutable: true },
    heldAt: { type: Date, required: true, immutable: true },
    deadline: { type: Date, required: true, immutable: true },
    status: { ...text, enum: ['Held', 'Released', 'Applied'] },
    application: { type: modificationApplicationSchema, default: null },
    paymentAcceptance: { type: modificationPaymentAcceptanceSchema, default: null },
    releasedAt: { type: Date, default: null },
    releaseReason: { type: String, enum: ['Expired', 'BookingClosed', 'FlightChanged', 'AccountInvalidated', 'ProviderInvalidated', 'SettlementRejected', null], default: null },
    revision: integer
}, { collection: 'flightModifications', timestamps: true, strict: 'throw' });
modificationSchema.pre('validate', function (): void {
    const original = this.original, replacement = this.replacement;
    if (original && replacement) {
        if (original.flightId.equals(replacement.flightId) || original.cabinClass !== replacement.cabinClass ||
            original.departureAirportCode !== replacement.departureAirportCode || original.arrivalAirportCode !== replacement.arrivalAirportCode) this.invalidate('replacement', 'Replacement requires a different flight on the same route and cabin.');
        if (!hasConsistentSegmentAmounts(original) || !hasConsistentSegmentAmounts(replacement) ||
            this.replacementTotalMinor !== this.originalTotalMinor - original.totalMinor + replacement.totalMinor) this.invalidate('replacementTotalMinor', 'Modification totals must reconcile.');
        const sourceIds = original.passengerCharges.map(charge => charge.passengerId.toString()).sort();
        const targetIds = replacement.passengerCharges.map(charge => charge.passengerId.toString()).sort();
        if (JSON.stringify(sourceIds) !== JSON.stringify(targetIds)) this.invalidate('replacement', 'Passenger identity must be preserved.');
        if (this.deadline > replacement.selectedDepartureAt) this.invalidate('deadline', 'Hold cannot extend beyond replacement departure.');
    }
    if (this.deadline <= this.heldAt || this.deadline.getTime() - this.heldAt.getTime() > 600000 || this.deadline > this.originalDepartureAt) this.invalidate('deadline', 'Invalid modification deadline.');
    if (this.status === 'Released' ? !(this.releasedAt instanceof Date) || this.releasedAt < this.heldAt || !this.releaseReason || (this.releaseReason === 'Expired' && this.releasedAt < this.deadline) : this.releasedAt !== null || this.releaseReason !== null) this.invalidate('releasedAt', 'Release evidence must match the lifecycle.');
    const acceptance = this.paymentAcceptance;
    const delta: number = this.replacementTotalMinor - this.originalTotalMinor;
    if (acceptance && (delta <= 0 || acceptance.acceptedAt < this.heldAt || acceptance.acceptedAt >= this.deadline)) this.invalidate('paymentAcceptance', 'Invalid additional-payment acceptance.');
    const application = this.application;
    if (this.status === 'Applied') {
        if (!application || application.appliedAt < this.heldAt || application.appliedAt >= this.deadline ||
            application.priorBookingRevision !== this.sourceBookingRevision + 1 ||
            !application.originalMembership.flightId.equals(this.original.flightId) ||
            typeof application.originalMembership.confirmedFromRevision !== 'number' || typeof application.originalMembership.confirmedUntilRevision !== 'number' ||
            application.originalMembership.confirmedUntilRevision <= application.originalMembership.confirmedFromRevision ||
            application.replacementConfirmedRevision <= this.replacement.flightRevision ||
            application.financialAmountMinor !== Math.abs(delta) ||
            (delta === 0 ? application.financialKind !== 'EqualFare' || application.paymentId !== null || application.refundIds.length !== 0 || acceptance !== null
                : delta > 0 ? application.financialKind !== 'AdditionalPayment' || !acceptance || !application.paymentId?.equals(acceptance.paymentId) || application.appliedAt < acceptance.acceptedAt || application.refundIds.length !== 0
                : application.financialKind !== 'FareRefund' || application.paymentId !== null || application.refundIds.length === 0 || new Set(application.refundIds.map(id => id.toHexString())).size !== application.refundIds.length || acceptance !== null)) this.invalidate('application', 'Invalid modification application evidence.');
    } else if (application !== null) this.invalidate('application', 'Only Applied modifications carry application evidence.');
});
modificationSchema.index({ ownerId: 1, requestKey: 1 }, { unique: true });
modificationSchema.index({ bookingId: 1 }, { unique: true, partialFilterExpression: { status: 'Held' } });
modificationSchema.index({ status: 1, deadline: 1, _id: 1 });
modificationSchema.index({ status: 1, 'replacement.flightId': 1 });
modificationSchema.index({ status: 1, 'replacement.airlineId': 1 });
modificationSchema.index({ status: 1, ownerId: 1 });
modificationSchema.index({ bookingId: 1, status: 1, segmentIndex: 1, sourceBookingRevision: 1 });

/** FLT-01/03/04/05/08/09/22/28: private catalog, booking, request-key and seat schemas; indexes are applied by the reviewed setup commands. */
export const flightDefinitions: ModelDefinition[] = [{ name: 'Airline', schema: airlineSchema }, { name: 'Flight', schema: flightSchema }, { name: 'FlightBooking', schema: bookingSchema }, { name: 'FlightRequestKey', schema: requestKeySchema }, { name: 'FlightSeatAssignment', schema: seatAssignmentSchema }, { name: 'FlightModification', schema: modificationSchema }];

/** FLT-03/04/05: database backstops for raw writes; transactions and live eligibility remain operations. */
export const flightCollectionRules: Readonly<Record<string, Record<string, unknown>>> = {
    FlightModification: { $expr: { $and: [
        { $ne: ['$original.flightId', '$replacement.flightId'] },
        { $or: [{ $ne: ['$segmentIndex', 0] }, { $eq: ['$revenueAirlineId', '$replacement.airlineId'] }] },
        { $eq: ['$original.cabinClass', '$replacement.cabinClass'] },
        { $eq: ['$original.departureAirportCode', '$replacement.departureAirportCode'] },
        { $eq: ['$original.arrivalAirportCode', '$replacement.arrivalAirportCode'] },
        { $setEquals: ['$original.passengerCharges.passengerId', '$replacement.passengerCharges.passengerId'] },
        { $eq: ['$replacementTotalMinor', { $add: [{ $subtract: ['$originalTotalMinor', '$original.totalMinor'] }, '$replacement.totalMinor'] }] },
        { $allElementsTrue: { $map: { input: ['$original', '$replacement'], as: 'segment', in: { $and: [
            { $gt: ['$$segment.selectedArrivalAt', '$$segment.selectedDepartureAt'] },
            { $eq: [{ $size: '$$segment.passengerCharges' }, { $size: { $setUnion: ['$$segment.passengerCharges.passengerId', []] } }] },
            { $eq: ['$$segment.seatCount', { $size: { $filter: { input: '$$segment.passengerCharges', as: 'charge', cond: '$$charge.occupiesSeat' } } }] },
            { $eq: ['$$segment.totalMinor', { $sum: { $map: { input: '$$segment.passengerCharges', as: 'charge', in: { $add: ['$$charge.fareMinor', '$$charge.extraBaggageMinor'] } } } }] },
            { $allElementsTrue: { $map: { input: '$$segment.passengerCharges', as: 'charge', in: { $and: [
                { $eq: ['$$charge.occupiesSeat', { $ne: ['$$charge.category', 'Infant'] }] },
                { $lte: [{ $size: '$$charge.extraBagWeightsKg' }, '$$segment.baggagePolicy.maxExtraBagCount'] },
                { $allElementsTrue: { $map: { input: '$$charge.extraBagWeightsKg', as: 'weight', in: { $lte: ['$$weight', '$$segment.baggagePolicy.maxBagWeightKg'] } } } },
            ] } } } },
        ] } } } },
        { $gt: ['$deadline', '$heldAt'] },
        { $lte: [{ $subtract: ['$deadline', '$heldAt'] }, 600000] },
        { $lte: ['$deadline', '$originalDepartureAt'] },
        { $lte: ['$deadline', '$replacement.selectedDepartureAt'] },
        { $cond: [{ $eq: ['$status', 'Released'] }, { $and: [{ $eq: [{ $type: '$releasedAt' }, 'date'] }, { $gte: ['$releasedAt', '$heldAt'] }, { $ne: ['$releaseReason', null] }, { $or: [{ $ne: ['$releaseReason', 'Expired'] }, { $gte: ['$releasedAt', '$deadline'] }] }] }, { $and: [{ $eq: ['$releasedAt', null] }, { $eq: ['$releaseReason', null] }] }] },
        { $cond: [{ $eq: ['$paymentAcceptance', null] }, true, { $and: [
            { $gt: ['$replacementTotalMinor', '$originalTotalMinor'] },
            { $gte: ['$paymentAcceptance.acceptedAt', '$heldAt'] }, { $lt: ['$paymentAcceptance.acceptedAt', '$deadline'] },
            { $eq: [{ $type: '$paymentAcceptance.paymentId' }, 'objectId'] },
        ] }] },
        { $cond: [{ $eq: ['$status', 'Applied'] }, { $and: [
            { $eq: [{ $type: '$application' }, 'object'] },
            { $gte: ['$application.appliedAt', '$heldAt'] }, { $lt: ['$application.appliedAt', '$deadline'] },
            { $eq: ['$application.priorBookingRevision', { $add: ['$sourceBookingRevision', 1] }] },
            { $eq: ['$application.originalMembership.flightId', '$original.flightId'] },
            { $ne: ['$application.originalMembership.heldUntilRevision', null] },
            { $gt: ['$application.originalMembership.heldUntilRevision', '$application.originalMembership.heldFromRevision'] },
            { $gte: ['$application.originalMembership.confirmedFromRevision', '$application.originalMembership.heldUntilRevision'] },
            { $ne: ['$application.originalMembership.confirmedFromRevision', null] },
            { $gt: ['$application.originalMembership.confirmedUntilRevision', '$application.originalMembership.confirmedFromRevision'] },
            { $gt: ['$application.replacementConfirmedRevision', '$replacement.flightRevision'] },
            { $eq: ['$application.financialAmountMinor', { $abs: { $subtract: ['$replacementTotalMinor', '$originalTotalMinor'] } }] },
            { $switch: { branches: [
                { case: { $eq: ['$replacementTotalMinor', '$originalTotalMinor'] }, then: { $and: [
                    { $eq: ['$application.financialKind', 'EqualFare'] }, { $eq: ['$application.paymentId', null] },
                    { $eq: ['$paymentAcceptance', null] }, { $eq: [{ $size: '$application.refundIds' }, 0] },
                ] } },
                { case: { $gt: ['$replacementTotalMinor', '$originalTotalMinor'] }, then: { $and: [
                    { $eq: ['$application.financialKind', 'AdditionalPayment'] }, { $eq: [{ $type: '$paymentAcceptance' }, 'object'] },
                    { $eq: ['$application.paymentId', '$paymentAcceptance.paymentId'] },
                    { $gte: ['$application.appliedAt', '$paymentAcceptance.acceptedAt'] }, { $eq: [{ $size: '$application.refundIds' }, 0] },
                ] } },
            ], default: { $and: [
                { $eq: ['$application.financialKind', 'FareRefund'] }, { $eq: ['$application.paymentId', null] },
                { $eq: ['$paymentAcceptance', null] }, { $gt: [{ $size: '$application.refundIds' }, 0] },
                { $eq: [{ $size: '$application.refundIds' }, { $size: { $setUnion: ['$application.refundIds', []] } }] },
            ] } } },
        ] }, { $eq: ['$application', null] }] },
    ] } },
    FlightBooking: { $expr: { $and: [bookingClockExpression(),
        { $gt: [{ $size: '$passengers' }, 0] },
        { $eq: [{ $size: '$passengers' }, { $size: { $setUnion: ['$passengers.passengerId', []] } }] },
        { $eq: ['$totalMinor', { $sum: '$segments.totalMinor' }] },
        { $allElementsTrue: { $map: { input: '$segments', as: 'segment', in: { $and: [
            { $eq: ['$$segment.seatCount', { $size: { $filter: { input: '$$segment.passengerCharges', as: 'charge', cond: '$$charge.occupiesSeat' } } }] },
            { $eq: ['$$segment.totalMinor', { $sum: { $map: { input: '$$segment.passengerCharges', as: 'charge', in: { $add: ['$$charge.fareMinor', '$$charge.extraBaggageMinor'] } } } }] },
            { $eq: [{ $size: '$$segment.passengerCharges' }, { $size: '$passengers' }] },
            { $setEquals: ['$$segment.passengerCharges.passengerId', '$passengers.passengerId'] },
            { $gt: ['$$segment.selectedArrivalAt', '$$segment.selectedDepartureAt'] },
            { $allElementsTrue: { $map: { input: '$$segment.passengerCharges', as: 'charge', in: { $and: [
                { $eq: ['$$charge.occupiesSeat', { $ne: ['$$charge.category', 'Infant'] }] },
                { $lte: [{ $size: '$$charge.extraBagWeightsKg' }, '$$segment.baggagePolicy.maxExtraBagCount'] },
                { $allElementsTrue: { $map: { input: '$$charge.extraBagWeightsKg', as: 'weight', in: { $lte: ['$$weight', '$$segment.baggagePolicy.maxBagWeightKg'] } } } },
            ] } } } },
            { $anyElementTrue: { $map: { input: '$inventoryClaims', as: 'claim', in: { $and: [
                { $eq: ['$$claim.flightId', '$$segment.flightId'] }, { $eq: ['$$claim.cabinClass', '$$segment.cabinClass'] }, { $eq: ['$$claim.seatCount', '$$segment.seatCount'] },
            ] } } } },
        ] } } } },
        { $gte: [{ $size: '$segments' }, 1] }, { $lte: [{ $size: '$segments' }, 2] },
        { $eq: [{ $size: '$segments' }, { $size: { $setUnion: ['$segments.flightId', []] } }] },
        { $eq: [{ $size: '$inventoryClaims' }, { $size: '$segments' }] }, { $eq: [{ $size: '$flightMemberships' }, { $size: '$segments' }] },
        { $eq: [{ $size: '$inventoryClaims' }, { $size: { $setUnion: ['$inventoryClaims.flightId', []] } }] },
        { $eq: [{ $size: '$flightMemberships' }, { $size: { $setUnion: ['$flightMemberships.flightId', []] } }] },
        { $setEquals: ['$segments.flightId', '$inventoryClaims.flightId'] }, { $setEquals: ['$segments.flightId', '$flightMemberships.flightId'] },
        { $allElementsTrue: { $map: { input: '$flightMemberships', as: 'membership', in: { $and: [
            { $or: [{ $eq: ['$$membership.heldUntilRevision', null] }, { $eq: [{ $mod: ['$$membership.heldUntilRevision', 1] }, 0] }] },
            { $or: [{ $eq: ['$$membership.confirmedFromRevision', null] }, { $eq: [{ $mod: ['$$membership.confirmedFromRevision', 1] }, 0] }] },
            { $or: [{ $eq: ['$$membership.confirmedUntilRevision', null] }, { $eq: [{ $mod: ['$$membership.confirmedUntilRevision', 1] }, 0] }] },
            { $or: [{ $eq: ['$$membership.heldUntilRevision', null] }, { $gt: ['$$membership.heldUntilRevision', '$$membership.heldFromRevision'] }] },
            { $cond: [{ $eq: ['$$membership.confirmedFromRevision', null] }, { $eq: ['$$membership.confirmedUntilRevision', null] }, { $and: [
                { $ne: ['$$membership.heldUntilRevision', null] }, { $gte: ['$$membership.confirmedFromRevision', '$$membership.heldUntilRevision'] },
                { $or: [{ $eq: ['$$membership.confirmedUntilRevision', null] }, { $gt: ['$$membership.confirmedUntilRevision', '$$membership.confirmedFromRevision'] }] },
            ] }] },
        ] } } } },
        { $allElementsTrue: { $map: { input: '$inventoryClaims', as: 'claim', in: { $switch: { branches: [
            { case: { $eq: ['$$claim.disposition', 'Released'] }, then: { $and: [{ $eq: [{ $type: '$$claim.releasedAt' }, 'date'] }, { $eq: [{ $type: '$$claim.consumedAt' }, 'null'] }] } },
            { case: { $eq: ['$$claim.disposition', 'Consumed'] }, then: { $and: [{ $eq: [{ $type: '$$claim.consumedAt' }, 'date'] }, { $eq: [{ $type: '$$claim.releasedAt' }, 'null'] }] } },
        ], default: { $and: [{ $eq: [{ $type: '$$claim.releasedAt' }, 'null'] }, { $eq: [{ $type: '$$claim.consumedAt' }, 'null'] }] } } } } } },
    ] } },
    Airline: { $expr: { $and: [
        { $eq: [{ $type: '$extraBaggagePolicy' }, { $cond: [{ $eq: ['$extraBaggagePolicy', null] }, 'null', 'object'] }] },
        { $eq: [{ $type: '$cancellationPolicy' }, { $cond: [{ $eq: ['$cancellationPolicy', null] }, 'null', 'object'] }] },
        { $cond: [{ $eq: ['$cancellationPolicy', null] }, true, { $eq: [{ $size: '$cancellationPolicy.tiers' }, { $size: { $setUnion: ['$cancellationPolicy.tiers.daysBeforeDeparture', []] } }] }] },
        // FLT-09/PAY-03: at most two decimal places, the precision Payments re-checks refunds with.
        { $cond: [{ $eq: ['$cancellationPolicy', null] }, true, { $allElementsTrue: { $map: { input: '$cancellationPolicy.tiers', as: 'tier', in: { $regexMatch: { input: { $toString: '$$tier.refundPercentage' }, regex: '^(0|[1-9][0-9]?|100)(\\.[0-9]{1,2})?$' } } } } }] },
    ] } },
    Flight: { $expr: { $and: [
        { $lte: [{ $size: '$cabins' }, maximumCabinClasses] },
        { $eq: [{ $size: '$cabins' }, { $size: { $setUnion: ['$cabins.cabinClass', []] } }] },
        { $allElementsTrue: { $map: { input: '$cabins', as: 'cabin', in: { $lte: [{ $add: ['$$cabin.heldSeats', '$$cabin.bookedSeats'] }, '$$cabin.capacity'] } } } },
        { $ne: ['$departureAirportCode', '$arrivalAirportCode'] },
        { $gt: ['$arrivalAt', '$departureAt'] },
    ] } },
};
