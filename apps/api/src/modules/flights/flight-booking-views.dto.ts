import { PLATFORM_CURRENCY } from '../../platform/money';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { BookingRefundSummaryDto } from '../payments/payments.dto';
import type { FlightBookingStatus, FlightCabinClass } from './contracts';
import { FlightSelectionDto } from './flight-booking.dto';
import { cabinClasses } from './flight-catalog.rules';
import { FlightResponseDto } from './flight-catalog.dto';
import { CancellationPolicyViewDto } from './flights.dto';

const bookingStatuses: readonly FlightBookingStatus[] = ['PendingPayment', 'Confirmed', 'Completed', 'Expired', 'Cancelled'];

/** Swagger documentation of one passenger's charge on one segment (catalog `PassengerCharge`). */
export class FlightPassengerChargeDto {
  @ApiProperty({ minimum: 0 }) passengerIndex!: number;
  @ApiProperty({ enum: ['Adult', 'Child', 'Infant'] }) category!: 'Adult' | 'Child' | 'Infant';
  @ApiProperty({ minimum: 0, maximum: 1, description: 'Infants take no seat' }) seatCount!: number;
  @ApiProperty({ description: 'EGP cents' }) fareMinor!: number;
  @ApiProperty({ description: 'EGP cents' }) baggageMinor!: number;
  @ApiProperty({ description: 'EGP cents' }) totalMinor!: number;
}

/** Swagger documentation of a segment's extra-baggage terms (catalog `BaggagePolicy`). */
export class FlightSegmentBaggagePolicyDto {
  @ApiProperty() version!: number;
  @ApiProperty({ description: 'EGP cents per extra bag' }) extraBagUnitPriceMinor!: number;
  @ApiProperty() maxExtraBagCount!: number;
}

/** Swagger documentation of one priced segment (catalog `FlightSegmentQuote`); the flight shows only the selected cabin. */
export class FlightSegmentQuoteDto {
  @ApiProperty({ type: FlightResponseDto }) flight!: FlightResponseDto;
  @ApiProperty({ enum: cabinClasses }) cabinClass!: FlightCabinClass;
  @ApiProperty({ type: FlightPassengerChargeDto, isArray: true }) charges!: FlightPassengerChargeDto[];
  @ApiProperty({ minimum: 1 }) seatCount!: number;
  @ApiProperty({ description: 'EGP cents' }) totalMinor!: number;
  @ApiProperty({ type: FlightSegmentBaggagePolicyDto }) baggagePolicy!: FlightSegmentBaggagePolicyDto;
}

/** Swagger documentation of the non-reserving booking summary (catalog `FlightPreview`). */
export class FlightPreviewDto {
  @ApiProperty({ type: FlightSelectionDto }) selection!: FlightSelectionDto;
  @ApiProperty({ type: FlightSegmentQuoteDto, isArray: true }) segments!: FlightSegmentQuoteDto[];
  @ApiProperty({ description: 'EGP cents' }) totalMinor!: number;
  @ApiProperty({ enum: [PLATFORM_CURRENCY] }) currency!: 'EGP';
  @ApiProperty({ type: CancellationPolicyViewDto }) cancellationPolicy!: CancellationPolicyViewDto;
  @ApiProperty({ description: 'Pass to POST /flight-bookings/hold as expectedPreviewFingerprint' }) fingerprint!: string;
  @ApiProperty({ description: 'UTC instant' }) computedAt!: string;
  @ApiProperty({ enum: [false] }) reservesInventory!: false;
}

/** Swagger documentation of a booking owner (catalog `Author`); id is null for a deleted account. */
export class FlightBookingOwnerDto {
  @ApiProperty({ type: String, nullable: true }) id!: string | null;
  @ApiProperty() name!: string;
}

/** Swagger documentation of a booking refund (catalog `Refund`); status comes from Payments' verified provider state. */
export class FlightRefundViewDto {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: ['Flight', 'Hotel'] }) bookingKind!: 'Flight' | 'Hotel';
  @ApiProperty() bookingId!: string;
  @ApiProperty({ description: 'EGP cents' }) amountMinor!: number;
  @ApiProperty({ enum: [PLATFORM_CURRENCY] }) currency!: 'EGP';
  @ApiProperty({ enum: ['Pending', 'Refunded', 'Failed'] }) status!: 'Pending' | 'Refunded' | 'Failed';
  @ApiProperty({ description: 'UTC instant' }) updatedAt!: string;
}

/** Swagger documentation of a booking summary (catalog `BookingSummary`). */
export class FlightBookingSummaryDto {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: ['Flight', 'Hotel'] }) kind!: 'Flight' | 'Hotel';
  @ApiProperty({ type: String, nullable: true, description: 'FLT- reference once Confirmed' }) reference!: string | null;
  @ApiProperty({ type: FlightBookingOwnerDto }) owner!: FlightBookingOwnerDto;
  @ApiProperty() providerName!: string;
  @ApiProperty({ description: 'Departure-local date of the first leg' }) travelStartDate!: string;
  @ApiProperty({ description: 'Arrival-local date of the last leg' }) travelEndDate!: string;
  @ApiProperty({ description: 'EGP cents' }) totalMinor!: number;
  @ApiProperty({ enum: [PLATFORM_CURRENCY] }) currency!: 'EGP';
  @ApiProperty({ enum: bookingStatuses }) status!: FlightBookingStatus;
  @ApiProperty({ type: String, nullable: true, description: 'Fixed hold deadline while PendingPayment' }) holdExpiresAt!: string | null;
  @ApiProperty({ type: String, nullable: true }) invalidationReason!: string | null;
  @ApiProperty({ type: FlightRefundViewDto, nullable: true, description: 'Null when unavailable, multiple cancellation allocations exist, or hidden from airline moderators' }) refund!: FlightRefundViewDto | null;
  @ApiPropertyOptional({ type: BookingRefundSummaryDto, description: 'All refund obligations for an adjusted or multi-refund booking; absent for airline moderators' }) refundSummary?: BookingRefundSummaryDto;
}

/** Swagger documentation of a booking cancellation (catalog `BookingCancellation`). */
export class FlightBookingCancellationDto {
  @ApiProperty({ enum: ['User', 'Provider'] }) cause!: 'User' | 'Provider';
  @ApiProperty({ type: Number, nullable: true, description: 'EGP cents; null for airline moderators' }) refundMinor!: number | null;
  @ApiProperty({ description: 'UTC instant' }) occurredAt!: string;
}

/** FLT-28: a traveler's chosen seat on one segment. */
export class PassengerSeatDto {
  @ApiProperty({ minimum: 0, maximum: 1 }) segmentIndex!: number;
  @ApiProperty({ example: '12C' }) seatNumber!: string;
}

/** Swagger documentation of a booked passenger (catalog `Passenger`) with chosen seats. */
export class PassengerViewDto {
  @ApiProperty() fullName!: string;
  @ApiProperty({ example: '1990-05-01' }) birthDate!: string;
  @ApiProperty({ description: 'Passport or ID number; masked for staff' }) documentNumber!: string;
  @ApiProperty({ minimum: 0 }) extraBags!: number;
  @ApiProperty({ minimum: 0 }) bagWeightKg!: number;
  @ApiProperty({ type: PassengerSeatDto, isArray: true, description: 'FLT-28: chosen seats, one per segment at most; empty when none' }) seats!: PassengerSeatDto[];
}

/** Swagger documentation of a flight booking (catalog `FlightBooking`); staff views mask document numbers. */
export class FlightBookingDto {
  @ApiProperty({ type: FlightBookingSummaryDto }) summary!: FlightBookingSummaryDto;
  @ApiProperty({ type: FlightSegmentQuoteDto, isArray: true }) segments!: FlightSegmentQuoteDto[];
  @ApiProperty({ type: PassengerViewDto, isArray: true }) passengers!: PassengerViewDto[];
  @ApiProperty({ type: String, nullable: true }) policyAcceptedAt!: string | null;
  @ApiProperty({ type: FlightBookingCancellationDto, nullable: true }) cancellation!: FlightBookingCancellationDto | null;
}

/** Swagger documentation of one page of flight bookings (catalog `FlightBookingPage`). */
export class FlightBookingPageDto {
  @ApiProperty({ type: FlightBookingDto, isArray: true }) items!: FlightBookingDto[];
  @ApiProperty() page!: number;
  @ApiProperty({ example: 10 }) pageSize!: number;
  @ApiProperty() total!: number;
}

/** Swagger documentation of a cancellation quote (catalog `CancellationQuote`). */
export class FlightCancellationQuoteDto {
  @ApiProperty() bookingId!: string;
  @ApiProperty({ enum: bookingStatuses }) status!: FlightBookingStatus;
  @ApiProperty({ description: 'EGP cents' }) refundMinor!: number;
  @ApiProperty({ enum: [PLATFORM_CURRENCY] }) currency!: 'EGP';
  @ApiProperty() policyVersion!: number;
  @ApiProperty({ description: 'The quoted refund applies until this instant' }) eligibleUntil!: string;
  @ApiProperty({ description: 'Pass to POST /flight-bookings/:id/cancel as quoteFingerprint' }) fingerprint!: string;
  @ApiProperty({ description: 'UTC instant' }) computedAt!: string;
}
