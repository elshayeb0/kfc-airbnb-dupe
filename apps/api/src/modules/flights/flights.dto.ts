import { ApiProperty } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsArray, IsInt, IsNumber, Max, Min, ValidateNested } from 'class-validator';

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

  @ApiProperty({ minimum: 0, maximum: 100 })
  @IsNumber() @Min(0) @Max(100)
  refundPercentage!: number;
}

/** FLT-09: complete cancellation policy input. Tier uniqueness is enforced by the owning operation. */
export class CancellationPolicyInputDto {
  @ApiProperty({ type: () => CancellationTierDto, isArray: true })
  @IsArray() @ValidateNested({ each: true }) @Type(() => CancellationTierDto)
  tiers!: CancellationTierDto[];
}