import { PLATFORM_CURRENCY } from '../../platform/money';
import { ApiProperty } from '@nestjs/swagger';
import { Equals, IsInt, IsMongoId, IsString, Matches, Max, Min } from 'class-validator';
import type { SegmentQuoteView } from './flight-booking.presenter';
import type { TierView } from './flights.rules';
import type { FlightCabinClass } from './contracts';
import { FlightSegmentQuoteDto } from './flight-booking-views.dto';
import { CancellationPolicyViewDto } from './flights.dto';

/** FLT-27 preview: the owner, passengers, route, cabin and monetary amounts are derived on the server. */
export class FlightModificationQuoteInputDto {
  @ApiProperty({ minimum: 0, maximum: 1 }) @IsInt() @Min(0) @Max(1) segmentIndex!: number;
  @ApiProperty() @IsMongoId() replacementFlightId!: string;
}

export class FlightModificationQuoteDto {
  @ApiProperty() bookingId!: string;
  @ApiProperty() bookingRevision!: number;
  @ApiProperty() segmentIndex!: number;
  @ApiProperty() originalFlightId!: string;
  @ApiProperty({ type: FlightSegmentQuoteDto }) replacement!: FlightSegmentQuoteDto;
  @ApiProperty({ description: 'Original booking total in EGP cents' }) originalTotalMinor!: number;
  @ApiProperty({ description: 'New total in EGP cents, preserving unchanged legs' }) replacementTotalMinor!: number;
  @ApiProperty({ description: 'Signed price difference in EGP cents' }) differenceMinor!: number;
  @ApiProperty() additionalPaymentMinor!: number;
  @ApiProperty({ description: 'Proposed price-difference refund, not yet a refund obligation' }) refundMinor!: number;
  @ApiProperty({ enum: [PLATFORM_CURRENCY] }) currency!: 'EGP';
  @ApiProperty({ type: CancellationPolicyViewDto, description: 'Effective whole-booking cancellation policy after the replacement. Return-leg changes preserve the accepted outbound policy.' }) replacementCancellationPolicy!: CancellationPolicyViewDto;
  @ApiProperty() fingerprint!: string;
  @ApiProperty() computedAt!: string;
  @ApiProperty({ enum: [false] }) reservesInventory!: false;
}

/** Runtime domain view (Swagger classes describe the serialized representation). */
export interface FlightModificationQuoteView extends Omit<FlightModificationQuoteDto, 'replacement' | 'replacementCancellationPolicy'> {
  readonly replacement: SegmentQuoteView;
  readonly replacementCancellationPolicy: { readonly version: number; readonly tiers: readonly TierView[] };
}


/** Reservation binds the server's quote; clients cannot supply prices, passengers or policy. */
export class FlightModificationReserveDto extends FlightModificationQuoteInputDto {
  @ApiProperty() @IsString() @Matches(/^[a-f0-9]{64}$/) quoteFingerprint!: string;
}
export class FlightModificationConfirmDto {
  @ApiProperty() @IsMongoId() modificationId!: string;
  @ApiProperty() @IsString() @Matches(/^[a-f0-9]{64}$/) quoteFingerprint!: string;
  @ApiProperty({ enum: [true] }) @Equals(true) confirmed!: true;
}
/** Frozen segment facts, not the mutable current flight catalog. */
export class FlightModificationSegmentDto {
  @ApiProperty() flightId!: string;
  @ApiProperty() flightNumber!: string;
  @ApiProperty() departureAirportCode!: string;
  @ApiProperty() arrivalAirportCode!: string;
  @ApiProperty({ type: String, format: 'date-time' }) departureAt!: string;
  @ApiProperty({ type: String, format: 'date-time' }) arrivalAt!: string;
  @ApiProperty({ enum: ['Economy', 'PremiumEconomy', 'Business', 'First'] }) cabinClass!: FlightCabinClass;
  @ApiProperty() seatCount!: number;
}
export class FlightModificationViewDto {
  @ApiProperty() id!: string;
  @ApiProperty() bookingId!: string;
  @ApiProperty() segmentIndex!: number;
  @ApiProperty() originalFlightId!: string;
  @ApiProperty() replacementFlightId!: string;
  @ApiProperty({ type: FlightModificationSegmentDto }) original!: FlightModificationSegmentDto;
  @ApiProperty({ type: FlightModificationSegmentDto }) replacement!: FlightModificationSegmentDto;
  @ApiProperty() originalTotalMinor!: number;
  @ApiProperty() replacementTotalMinor!: number;
  @ApiProperty() differenceMinor!: number;
  @ApiProperty({ enum: [PLATFORM_CURRENCY] }) currency!: 'EGP';
  @ApiProperty({ enum: ['Held', 'Applied', 'Released'] }) status!: 'Held' | 'Applied' | 'Released';
  @ApiProperty({ type: String, format: 'date-time' }) deadline!: string;
  @ApiProperty({ type: String, nullable: true }) releaseReason!: string | null;
  @ApiProperty() quoteFingerprint!: string;
  @ApiProperty({ type: CancellationPolicyViewDto }) replacementCancellationPolicy!: CancellationPolicyViewDto;
  @ApiProperty({ type: String, nullable: true, description: 'Accepted additional logical payment; never a client secret' }) paymentId!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'date-time' }) appliedAt!: string | null;
}
export class EmptyModificationBodyDto {}

export class FlightModificationAvailabilityDto {
  @ApiProperty({ description: 'Whether settlement is enabled for this deployment' }) enabled!: boolean;
  @ApiProperty({ type: FlightModificationViewDto, nullable: true }) active!: FlightModificationViewDto | null;
}
