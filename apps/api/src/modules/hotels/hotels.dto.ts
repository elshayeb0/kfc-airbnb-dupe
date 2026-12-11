import { MediaDto } from '../shared/media.dto';
import { applyDecorators } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import {
  ArrayMinSize, ArrayUnique, Equals, IsArray, IsDefined, IsIn, IsInt, IsNotEmpty, IsNumber, IsOptional, IsString, Matches, Max, Min,
  ValidateBy, ValidateIf, ValidateNested,
} from 'class-validator';
import { isLocalDate } from './hotel-availability';
import { isSupportedRefundPercentage } from './hotel-policy-rules';

const LOCAL_TIME: RegExp = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;
const MAX_INTEGER: number = Number.MAX_SAFE_INTEGER;
export const roomStatuses = ['Active', 'Deactivated'] as const;
export type RoomStatus = typeof roomStatuses[number];
export const hotelSorts = ['PriceAsc', 'PriceDesc', 'RatingDesc'] as const;
export type HotelSort = typeof hotelSorts[number];

/** A real calendar date in strict YYYY-MM-DD form (2026-02-30 is rejected). */
export function IsLocalDate(): PropertyDecorator {
  return ValidateBy({
    name: 'isLocalDate',
    validator: {
      validate: (value: unknown): boolean => typeof value === 'string' && isLocalDate(value),
      defaultMessage: (): string => '$property must be a real calendar date in YYYY-MM-DD form',
    },
  });
}

/** A whole number from a query string (`?guests=2`); query values always arrive as text. */
function QueryInteger(minimum: number): PropertyDecorator {
  return applyDecorators(Type(() => Number), IsInt(), Min(minimum), Max(MAX_INTEGER));
}

/**
 * A PATCH field that may be left out but never set to null. (IsOptional, which PartialType uses, also skips null,
 * which would let { "description": null } through.) Leaving the field out skips its validators; null fails them.
 */
function OmittableNotNull(): PropertyDecorator {
  return ValidateIf((_object: object, value: unknown): boolean => value !== undefined);
}

/** True when either stay date was supplied, so both become required. */
function hasStayDate(query: { checkInDate?: string; checkOutDate?: string }): boolean {
  return query.checkInDate !== undefined || query.checkOutDate !== undefined;
}

function trimText({ value }: { value: unknown }): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

/** Required text that must not be blank; surrounding spaces are removed before validation. */
function NonBlankText(): PropertyDecorator {
  return applyDecorators(Transform(trimText), IsString(), IsNotEmpty());
}

/** HTL-01: administrator input for a new hotel profile. Photos and policies are configured separately. */
export class HotelInputDto {
  @ApiProperty() @NonBlankText() name!: string;
  @ApiProperty() @NonBlankText() address!: string;
  @ApiProperty({ description: 'May be empty, as the catalog HotelInput allows' }) @Transform(trimText) @IsString() description!: string;
  @ApiProperty() @NonBlankText() cityId!: string;
  @ApiProperty() @NonBlankText() countryCode!: string;
  @ApiProperty({ minimum: 1, maximum: 5 }) @IsInt() @Min(1) @Max(5) starClass!: number;
  @ApiProperty({ type: [String] }) @IsArray() @ArrayUnique() @IsString({ each: true }) @IsNotEmpty({ each: true }) amenities!: string[];
}

/** HTL-01: moderator edit of the assigned hotel; every field is optional but the service requires at least one. */
export class HotelPatchDto {
  @ApiPropertyOptional() @OmittableNotNull() @NonBlankText() name?: string;
  @ApiPropertyOptional() @OmittableNotNull() @NonBlankText() address?: string;
  @ApiPropertyOptional({ description: 'May be empty, but not null' }) @OmittableNotNull() @Transform(trimText) @IsString() description?: string;
  @ApiPropertyOptional() @OmittableNotNull() @NonBlankText() cityId?: string;
  @ApiPropertyOptional() @OmittableNotNull() @NonBlankText() countryCode?: string;
  @ApiPropertyOptional({ minimum: 1, maximum: 5 }) @OmittableNotNull() @IsInt() @Min(1) @Max(5) starClass?: number;
  @ApiPropertyOptional({ type: [String] }) @OmittableNotNull() @IsArray() @ArrayUnique() @IsString({ each: true }) @IsNotEmpty({ each: true }) amenities?: string[];
}

/** HTL-10: one cancellation tier. */
export class CancellationTierDto {
  @ApiProperty({ minimum: 0 }) @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) daysBefore!: number;
  @ApiProperty({ minimum: 0, maximum: 100, description: 'Percentage with at most two decimal places' })
  @ValidateBy({ name: 'refundPercentage', validator: { validate: isSupportedRefundPercentage, defaultMessage: (): string => '$property must be between 0 and 100 with at most two decimal places' } })
  refundPercentage!: number;
}

/** HTL-09/10: check-in/out times and cancellation tiers are configured together. */
export class HotelPoliciesInputDto {
  @ApiProperty({ example: '14:00' }) @Matches(LOCAL_TIME, { message: 'checkInTime must be a 24-hour HH:mm time' }) checkInTime!: string;
  @ApiProperty({ example: '11:00' }) @Matches(LOCAL_TIME, { message: 'checkOutTime must be a 24-hour HH:mm time' }) checkOutTime!: string;
  @ApiProperty({ type: [CancellationTierDto] })
  @IsArray() @ValidateNested({ each: true }) @Type(() => CancellationTierDto)
  @ArrayUnique((tier: CancellationTierDto): number => tier.daysBefore, { message: 'Cancellation thresholds must be unique' })
  tiers!: CancellationTierDto[];
}

/** HTL-10: cancellation tier as exposed by the API (the database field is daysBeforeCheckIn). */
export class HotelTierView {
  @ApiProperty() daysBefore!: number;
  @ApiProperty() refundPercentage!: number;
}

/** HTL-09/10: configured policies of a hotel, with the zone derived from its reference city. */
export class HotelPoliciesView {
  @ApiProperty() version!: number;
  @ApiProperty() timeZone!: string;
  @ApiProperty() checkInTime!: string;
  @ApiProperty() checkOutTime!: string;
  @ApiProperty({ type: [HotelTierView] }) tiers!: HotelTierView[];
}

/** HTL-01/02: hotel representation. Photos, ratings and prices arrive with later slices and stay empty until then. */
export class HotelView {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() address!: string;
  @ApiProperty() cityId!: string;
  @ApiProperty() countryCode!: string;
  @ApiProperty() description!: string;
  @ApiProperty({ minimum: 1, maximum: 5 }) starClass!: number;
  @ApiProperty({ type: [String] }) amenities!: string[];
  @ApiProperty({ type: [MediaDto], maxItems: 5 }) photos!: MediaDto[];
  @ApiProperty({ enum: ['Active', 'Deactivated'] }) status!: 'Active' | 'Deactivated';
  @ApiProperty({ type: HotelPoliciesView, nullable: true }) policies!: HotelPoliciesView | null;
  @ApiProperty({ type: Number, nullable: true }) averageRating!: number | null;
  @ApiProperty() ratingCount!: number;
  @ApiProperty({ type: Number, nullable: true, description: 'Only computed when a stay is searched' }) cheapestQualifyingNightlyPriceUsdMinor!: number | null;
  @ApiProperty() bookable!: boolean;
}

/** HTL-03: a physical, individually bookable room. */
export class RoomInputDto {
  @ApiProperty({ description: 'Room number or name, unique within the hotel' }) @NonBlankText() roomNumber!: string;
  @ApiProperty() @NonBlankText() type!: string;
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) @Max(MAX_INTEGER) bedCount!: number;
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) @Max(MAX_INTEGER) maxOccupancy!: number;
  @ApiProperty({ minimum: 1, description: 'Nightly price in USD cents' }) @IsInt() @Min(1) @Max(MAX_INTEGER) nightlyPriceUsdMinor!: number;
}

/** HTL-05/06: edit a room or (de)activate it; every field is optional but the service requires at least one. */
export class RoomPatchDto {
  @ApiPropertyOptional({ description: 'Room number or name, unique within the hotel' }) @OmittableNotNull() @NonBlankText() roomNumber?: string;
  @ApiPropertyOptional() @OmittableNotNull() @NonBlankText() type?: string;
  @ApiPropertyOptional({ minimum: 1 }) @OmittableNotNull() @IsInt() @Min(1) @Max(MAX_INTEGER) bedCount?: number;
  @ApiPropertyOptional({ minimum: 1 }) @OmittableNotNull() @IsInt() @Min(1) @Max(MAX_INTEGER) maxOccupancy?: number;
  @ApiPropertyOptional({ minimum: 1, description: 'Nightly price in USD cents' }) @OmittableNotNull() @IsInt() @Min(1) @Max(MAX_INTEGER) nightlyPriceUsdMinor?: number;
  @ApiPropertyOptional({ enum: roomStatuses }) @OmittableNotNull() @IsIn(roomStatuses) status?: RoomStatus;
}

/** HTL-06: deleting a room requires an explicit confirmation (named apart from the itinerary DTO for Swagger). */
export class RoomDeleteDto {
  @ApiProperty({ enum: [true], description: 'Must be exactly true' }) @Equals(true) confirmed!: true;
}

/** HTL-04: a half-open local-date range [startDate, endDate); endDate is excluded. */
export class DateRangeDto {
  @ApiProperty({ example: '2027-01-01' }) @IsLocalDate() startDate!: string;
  @ApiProperty({ example: '2027-01-15', description: 'Exclusive end date' }) @IsLocalDate() endDate!: string;
}

/** HTL-04: add bookable ranges to a room. */
export class AvailabilityInputDto {
  @ApiProperty({ type: [DateRangeDto] }) @IsArray() @ArrayMinSize(1) @ValidateNested({ each: true }) @Type(() => DateRangeDto) ranges!: DateRangeDto[];
}

/** HTL-05/06: replace all bookable and blocked ranges of a room in one step. */
export class AvailabilityChangeDto {
  @ApiProperty({ type: [DateRangeDto] }) @IsArray() @ValidateNested({ each: true }) @Type(() => DateRangeDto) bookableRanges!: DateRangeDto[];
  @ApiProperty({ type: [DateRangeDto] }) @IsArray() @ValidateNested({ each: true }) @Type(() => DateRangeDto) blockedRanges!: DateRangeDto[];
}

/** HTL-08: calendar window [startDate, endDate) for the assigned moderator. */
export class CalendarQueryDto {
  @ApiProperty() @IsLocalDate() startDate!: string;
  @ApiProperty({ description: 'Exclusive end date' }) @IsLocalDate() endDate!: string;
  @ApiPropertyOptional({ minimum: 1, default: 1 }) @IsOptional() @QueryInteger(1) page?: number;
}

/** HTL-15: the searched stay for listing a hotel's free rooms. */
export class HotelDateQueryDto {
  @ApiProperty() @IsLocalDate() checkInDate!: string;
  @ApiProperty({ description: 'Checkout date, excluded from the stay' }) @IsLocalDate() checkOutDate!: string;
  @ApiPropertyOptional({ minimum: 1, description: 'Carried over from search; does not filter individual rooms' }) @IsOptional() @QueryInteger(1) guests?: number;
  @ApiPropertyOptional({ minimum: 1, description: 'Carried over from search; does not filter individual rooms' }) @IsOptional() @QueryInteger(1) rooms?: number;
  @ApiPropertyOptional({ minimum: 1, default: 1 }) @IsOptional() @QueryInteger(1) page?: number;
}

/** HTL-02: optional stay on the details page; when given, the cheapest qualifying nightly price is computed. */
export class HotelDetailQueryDto {
  @ApiPropertyOptional() @ValidateIf(hasStayDate) @IsDefined() @IsLocalDate() checkInDate?: string;
  @ApiPropertyOptional({ description: 'Checkout date, excluded from the stay' }) @ValidateIf(hasStayDate) @IsDefined() @IsLocalDate() checkOutDate?: string;
  @ApiPropertyOptional({ minimum: 1, default: 1 }) @IsOptional() @QueryInteger(1) guests?: number;
  @ApiPropertyOptional({ minimum: 1, default: 1 }) @IsOptional() @QueryInteger(1) rooms?: number;
}

/** HTL-11/12: available-stay search with optional price/rating filters and sorting. */
export class HotelSearchQueryDto {
  @ApiPropertyOptional({ description: 'City or country is required' }) @IsOptional() @NonBlankText() cityId?: string;
  @ApiPropertyOptional({ description: 'City or country is required' }) @IsOptional() @NonBlankText() countryCode?: string;
  @ApiProperty() @IsLocalDate() checkInDate!: string;
  @ApiProperty({ description: 'Checkout date, excluded from the stay' }) @IsLocalDate() checkOutDate!: string;
  @ApiProperty({ minimum: 1 }) @QueryInteger(1) guests!: number;
  @ApiPropertyOptional({ minimum: 1, default: 1 }) @IsOptional() @QueryInteger(1) rooms?: number;
  @ApiPropertyOptional({ minimum: 0, description: 'Inclusive, USD cents' }) @IsOptional() @QueryInteger(0) minNightlyPriceUsdMinor?: number;
  @ApiPropertyOptional({ minimum: 0, description: 'Inclusive, USD cents' }) @IsOptional() @QueryInteger(0) maxNightlyPriceUsdMinor?: number;
  @ApiPropertyOptional({ minimum: 1, maximum: 5, description: 'Unrated hotels are excluded when set' }) @IsOptional() @Type(() => Number) @IsNumber() @Min(1) @Max(5) minRating?: number;
  @ApiPropertyOptional({ enum: hotelSorts, description: 'Without a sort, results are in stable hotel id order' }) @IsOptional() @IsIn(hotelSorts) sort?: HotelSort;
  @ApiPropertyOptional({ minimum: 1, default: 1 }) @IsOptional() @QueryInteger(1) page?: number;
}

/** HTL-03/05/15: room representation; the stay total appears only when a stay was searched. */
export class RoomView {
  @ApiProperty() id!: string;
  @ApiProperty() hotelId!: string;
  @ApiProperty() roomNumber!: string;
  @ApiProperty() type!: string;
  @ApiProperty({ minimum: 1 }) bedCount!: number;
  @ApiProperty({ minimum: 1 }) maxOccupancy!: number;
  @ApiProperty({ minimum: 1, description: 'USD cents' }) nightlyPriceUsdMinor!: number;
  @ApiProperty({ enum: roomStatuses }) status!: RoomStatus;
  @ApiPropertyOptional({ minimum: 1, description: 'USD cents for the searched stay' }) stayTotalUsdMinor?: number;
}

/** HTL-15: one page (ten rooms) of free rooms. */
export class RoomPage {
  @ApiProperty({ type: [RoomView] }) items!: RoomView[];
  @ApiProperty({ minimum: 1 }) page!: number;
  @ApiProperty({ enum: [10] }) pageSize!: 10;
  @ApiProperty({ minimum: 0 }) total!: number;
}

/** HTL-04/05/06: a stored range as returned by the API. */
export class DateRangeView {
  @ApiProperty() startDate!: string;
  @ApiProperty() endDate!: string;
}

/** HTL-04/05/06: all explicit calendar ranges of one room after a change. */
export class AvailabilityResultView {
  @ApiProperty() roomId!: string;
  @ApiProperty({ type: [DateRangeView] }) bookableRanges!: DateRangeView[];
  @ApiProperty({ type: [DateRangeView] }) blockedRanges!: DateRangeView[];
}

/** HTL-08: the status of one room on one date. */
export class CalendarCellView {
  @ApiProperty() roomId!: string;
  @ApiProperty() roomNumber!: string;
  @ApiProperty() date!: string;
  @ApiProperty({ enum: ['Available', 'Booked', 'Blocked', 'Held', 'Unavailable'] }) status!: 'Available' | 'Booked' | 'Blocked' | 'Held' | 'Unavailable';
  @ApiProperty({ type: String, nullable: true, description: 'Only Booked cells have a reservation reference' }) reservationReference!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'Only Held cells have a deadline (ISO instant)' }) holdExpiresAt!: string | null;
}

/** HTL-08: ten room-date cells per page, ordered by room number then date. */
export class CalendarPage {
  @ApiProperty({ type: [CalendarCellView] }) items!: CalendarCellView[];
  @ApiProperty({ minimum: 1 }) page!: number;
  @ApiProperty({ enum: [10] }) pageSize!: 10;
  @ApiProperty({ minimum: 0 }) total!: number;
}

/** HTL-11/12: one page (ten hotels) of search results. */
export class HotelPage {
  @ApiProperty({ type: [HotelView] }) items!: HotelView[];
  @ApiProperty({ minimum: 1 }) page!: number;
  @ApiProperty({ enum: [10] }) pageSize!: 10;
  @ApiProperty({ minimum: 0 }) total!: number;
}