import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, Equals, IsArray, IsDefined, IsISO8601, IsIn, IsInt, IsMongoId, IsNumber, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import type { FlightCabinClass } from './contracts';
import { cabinClasses } from './flight-catalog.rules';

/** FLT-19: one passenger. Extra bags are per passenger and each extra bag weighs `bagWeightKg`. */
export class PassengerDto {
  @ApiProperty({ maxLength: 120 }) @IsString() @MinLength(1) @MaxLength(120) @Matches(/\S/) fullName!: string;
  @ApiProperty({ example: '1990-05-01' }) @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsISO8601({ strict: true }, { message: '$property must be a real calendar date (YYYY-MM-DD)' }) birthDate!: string;
  @ApiProperty({ maxLength: 40, description: 'Passport or ID number' }) @IsString() @MinLength(1) @MaxLength(40) @Matches(/\S/) documentNumber!: string;
  @ApiProperty({ minimum: 0 }) @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) extraBags!: number;
  @ApiProperty({ minimum: 0, description: 'Weight of each extra bag in kg; 0 when there are no extra bags' }) @IsNumber() @Min(0) bagWeightKg!: number;
}

/** FLT-11/12: one chosen flight and cabin. */
export class SegmentSelectionDto {
  @ApiProperty() @IsMongoId() flightId!: string;
  @ApiProperty({ enum: cabinClasses }) @IsIn(cabinClasses) cabinClass!: FlightCabinClass;
}

/** FLT-12/19/21: one-way (one segment) or round trip (outbound then return). */
export class FlightSelectionDto {
  @ApiProperty({ type: () => SegmentSelectionDto, isArray: true, minItems: 1, maxItems: 2 })
  @IsArray() @ArrayMinSize(1) @ArrayMaxSize(2) @ValidateNested({ each: true }) @Type(() => SegmentSelectionDto) segments!: SegmentSelectionDto[];
  @ApiProperty({ type: () => PassengerDto, isArray: true, minItems: 1 })
  @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => PassengerDto) passengers!: PassengerDto[];
}

/** FLT-22: hold the previewed selection; the preview fingerprint proves the traveler saw the current prices and policies. */
export class FlightHoldDto {
  @ApiProperty({ type: () => FlightSelectionDto }) @IsDefined() @ValidateNested() @Type(() => FlightSelectionDto) selection!: FlightSelectionDto;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(128) expectedPreviewFingerprint!: string;
}

/** GEN-03: destructive actions are confirmed explicitly. */
export class FlightConfirmedActionDto {
  @ApiProperty({ enum: [true] }) @Equals(true) confirmed!: true;
}

/** FLT-26: confirm a cancellation against the quote the traveler saw. */
export class CancellationConfirmDto {
  @ApiProperty({ enum: [true] }) @Equals(true) confirmed!: true;
  @ApiProperty() @IsString() @MinLength(1) @MaxLength(128) quoteFingerprint!: string;
}

/** FLT-28 (catalog `PATCH /api/flight-bookings/:id/seat`): the traveler, segment and seat to choose. */
export class SeatChoiceDto {
  @ApiProperty({ minimum: 0, maximum: 1 }) @IsInt() @Min(0) @Max(1) segmentIndex!: number;
  @ApiProperty({ minimum: 0 }) @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) passengerIndex!: number;
  @ApiProperty({ example: '12C', description: 'Row number and seat letter from the cabin seat layout' }) @IsString() @Matches(/^[1-9]\d{0,2}[A-Z]$/) seatNumber!: string;
}

export const bookingGroups = ['Upcoming', 'Past', 'Cancelled', 'PendingPayment', 'Expired'] as const;
export type BookingGroup = typeof bookingGroups[number];

/** FLT-25: the traveler's own bookings, optionally one group, page of 10. */
export class BookingListQueryDto {
  @ApiPropertyOptional({ enum: bookingGroups }) @IsOptional() @IsIn(bookingGroups) group?: BookingGroup;
  @ApiPropertyOptional({ minimum: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) page?: number;
}

export const providerBookingStatuses = ['Confirmed', 'Cancelled'] as const;
export type ProviderBookingStatus = typeof providerBookingStatuses[number];

/** FLT-29: the assigned moderator's view of one flight's bookings. */
export class ProviderBookingQueryDto {
  @ApiPropertyOptional({ enum: providerBookingStatuses }) @IsOptional() @IsIn(providerBookingStatuses) status?: ProviderBookingStatus;
  @ApiPropertyOptional({ minimum: 1 }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) page?: number;
}
