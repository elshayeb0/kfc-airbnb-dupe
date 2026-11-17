import { applyDecorators } from '@nestjs/common';
import { ApiProperty, PartialType } from '@nestjs/swagger';
import { Transform, Type } from 'class-transformer';
import { ArrayUnique, IsArray, IsInt, IsNotEmpty, IsNumber, IsString, Matches, Max, Min, ValidateNested } from 'class-validator';

const LOCAL_TIME: RegExp = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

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
  @ApiProperty() @NonBlankText() description!: string;
  @ApiProperty() @NonBlankText() cityId!: string;
  @ApiProperty() @NonBlankText() countryCode!: string;
  @ApiProperty({ minimum: 1, maximum: 5 }) @IsInt() @Min(1) @Max(5) starClass!: number;
  @ApiProperty({ type: [String] }) @IsArray() @ArrayUnique() @IsString({ each: true }) @IsNotEmpty({ each: true }) amenities!: string[];
}

/** HTL-01: moderator edit of the assigned hotel; every field is optional but the service requires at least one. */
export class HotelPatchDto extends PartialType(HotelInputDto) {}

/** HTL-10: one cancellation tier. */
export class CancellationTierDto {
  @ApiProperty({ minimum: 0 }) @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) daysBefore!: number;
  @ApiProperty({ minimum: 0, maximum: 100 }) @IsNumber() @Min(0) @Max(100) refundPercentage!: number;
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
  @ApiProperty({ type: [Object] }) photos!: unknown[];
  @ApiProperty({ enum: ['Active', 'Deactivated'] }) status!: 'Active' | 'Deactivated';
  @ApiProperty({ type: HotelPoliciesView, nullable: true }) policies!: HotelPoliciesView | null;
  @ApiProperty({ type: Number, nullable: true }) averageRating!: number | null;
  @ApiProperty() ratingCount!: number;
  @ApiProperty({ type: Number, nullable: true }) cheapestQualifyingNightlyPriceUsdMinor!: number | null;
  @ApiProperty() bookable!: boolean;
}