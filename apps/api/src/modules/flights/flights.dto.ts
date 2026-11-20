import { MediaDto } from '../shared/media.dto';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateBy, ValidateNested } from 'class-validator';
import { isSupportedRefundPercentage } from './flights.rules';

/** FLT-01: airline profile created by an administrator. Policies stay unconfigured until the moderator sets them. */
export class AirlineInputDto {
  @ApiProperty({ maxLength: 100 }) @IsString() @MinLength(1) @MaxLength(100) @Matches(/\S/)
  name!: string;

  @ApiProperty({ maxLength: 10, description: 'Airline code, stored in uppercase' }) @IsString() @MinLength(1) @MaxLength(10) @Matches(/\S/)
  code!: string;
}

/** FLT-01: moderator profile edit; at least one field is required (checked by the owning operation). */
export class AirlinePatchDto {
  @ApiPropertyOptional({ maxLength: 100 }) @IsOptional() @IsString() @MinLength(1) @MaxLength(100) @Matches(/\S/)
  name?: string;

  @ApiPropertyOptional({ maxLength: 10 }) @IsOptional() @IsString() @MinLength(1) @MaxLength(10) @Matches(/\S/)
  code?: string;
}

/** FLT-08: complete extra-baggage policy input. The version is server-owned and never client-supplied. */
export class BaggagePolicyInputDto {
  @ApiProperty({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER, description: 'Price per extra bag in USD cents' })
  @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER)
  extraBagUnitPriceUsdMinor!: number;

  @ApiProperty({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })
  @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER)
  maxExtraBagCount!: number;
}

/** FLT-09: one cancellation tier, as named in the API contract. */
export class CancellationTierDto {
  @ApiProperty({ minimum: 0, maximum: Number.MAX_SAFE_INTEGER })
  @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER)
  daysBefore!: number;

  @ApiProperty({ minimum: 0, maximum: 100, description: 'Percentage with at most two decimal places; never rounded' })
  @ValidateBy({ name: 'refundPercentage', validator: { validate: isSupportedRefundPercentage, defaultMessage: (): string => '$property must be between 0 and 100 with at most two decimal places' } })
  refundPercentage!: number;
}

/** FLT-09: complete cancellation policy input. Tier uniqueness is enforced by the owning operation. */
export class CancellationPolicyInputDto {
  @ApiProperty({ type: () => CancellationTierDto, isArray: true })
  @IsArray() @ValidateNested({ each: true }) @Type(() => CancellationTierDto)
  tiers!: CancellationTierDto[];
}

/** Swagger documentation of the stored extra-baggage policy. */
export class BaggagePolicyViewDto {
  @ApiProperty() version!: number;
  @ApiProperty() extraBagUnitPriceUsdMinor!: number;
  @ApiProperty() maxExtraBagCount!: number;
}

/** Swagger documentation of the stored cancellation policy. */
export class CancellationPolicyViewDto {
  @ApiProperty() version!: number;
  @ApiProperty({ type: () => CancellationTierDto, isArray: true }) tiers!: CancellationTierDto[];
}

/** Swagger documentation of the airline response contract. */
export class AirlineResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() code!: string;
  @ApiProperty({ type: MediaDto, nullable: true }) logo!: MediaDto | null;
  @ApiProperty({ enum: ['Active', 'Deactivated'] }) status!: 'Active' | 'Deactivated';
  @ApiProperty({ type: BaggagePolicyViewDto, nullable: true }) baggagePolicy!: BaggagePolicyViewDto | null;
  @ApiProperty({ type: CancellationPolicyViewDto, nullable: true }) cancellationPolicy!: CancellationPolicyViewDto | null;
  @ApiProperty({ description: 'True only for an Active airline with both policies configured' }) bookable!: boolean;
}