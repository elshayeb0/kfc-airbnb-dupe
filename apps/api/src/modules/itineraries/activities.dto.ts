import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, TransformFnParams, Type } from 'class-transformer';
import { IsObject, IsString, Matches, MinLength, Validate, ValidateIf, ValidateNested, ValidatorConstraint, ValidatorConstraintInterface } from 'class-validator';
import { isStorableDecimal, maximumDecimalDigits } from './budget-math';

function trimText({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

/** An omitted field is allowed, but an explicit null still fails the type checks. */
function isSupplied(_object: object, value: unknown): boolean {
  return value !== undefined;
}

/** Omitted and explicit null are both allowed; any other value is validated. */
function isPresent(_object: object, value: unknown): boolean {
  return value !== undefined && value !== null;
}

/** ITN-14: a nonnegative contract Decimal with at most 34 digits, so it is stored exactly. */
@ValidatorConstraint({ name: 'storableDecimal' })
export class StorableDecimalConstraint implements ValidatorConstraintInterface {
  validate(value: unknown): boolean {
    return typeof value === 'string' && isStorableDecimal(value);
  }

  defaultMessage(): string {
    return `amount must be a nonnegative decimal such as 12.50, with at most ${maximumDecimalDigits} digits`;
  }
}

export const currencyPattern: RegExp = /^[A-Z]{3}$/;
export const localTimePattern: RegExp = /^([01][0-9]|2[0-3]):[0-5][0-9]$/;

/** ITN-10/14: an original amount and its currency; whether the currency is supported is checked by the owning operation. */
export class CostDto {
  @ApiProperty({ example: '12.50', pattern: '^(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?$' }) @Validate(StorableDecimalConstraint) amount!: string;
  @ApiProperty({ example: 'EUR', pattern: '^[A-Z]{3}$' }) @IsString() @Matches(currencyPattern) currency!: string;
}

/** ITN-10: body of POST /api/itineraries/:id/days/:dayId/activities. */
export class CreateActivityDto {
  @ApiProperty({ minLength: 1, description: 'Plain text' }) @Transform(trimText) @IsString() @MinLength(1) name!: string;
  @ApiProperty({ minLength: 1, description: 'Plain text; required by ITN-10 and by the stored activity' }) @Transform(trimText) @IsString() @MinLength(1) description!: string;
  @ApiPropertyOptional({ type: String, nullable: true, pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$', example: '09:30' }) @ValidateIf(isPresent) @IsString() @Matches(localTimePattern) time?: string | null;
  @ApiPropertyOptional({ type: CostDto, nullable: true }) @ValidateIf(isPresent) @IsObject() @ValidateNested() @Type(() => CostDto) cost?: CostDto | null;
  @ApiPropertyOptional({ type: String, nullable: true, description: 'An attraction in the day\'s city' }) @ValidateIf(isPresent) @IsString() @MinLength(1) attractionId?: string | null;
}

/** ITN-10: body of PATCH /api/activities/:id. An omitted field stays as it is; explicit null clears time, cost or attraction. */
export class UpdateActivityDto {
  @ApiPropertyOptional({ minLength: 1 }) @ValidateIf(isSupplied) @Transform(trimText) @IsString() @MinLength(1) name?: string;
  @ApiPropertyOptional({ minLength: 1 }) @ValidateIf(isSupplied) @Transform(trimText) @IsString() @MinLength(1) description?: string;
  @ApiPropertyOptional({ type: String, nullable: true, pattern: '^([01][0-9]|2[0-3]):[0-5][0-9]$' }) @ValidateIf(isPresent) @IsString() @Matches(localTimePattern) time?: string | null;
  @ApiPropertyOptional({ type: CostDto, nullable: true }) @ValidateIf(isPresent) @IsObject() @ValidateNested() @Type(() => CostDto) cost?: CostDto | null;
  @ApiPropertyOptional({ type: String, nullable: true }) @ValidateIf(isPresent) @IsString() @MinLength(1) attractionId?: string | null;
}

/** Path parameter of the activity routes: an opaque 24-character identifier. */
export class ActivityIdParamDto {
  @ApiProperty({ pattern: '^[a-fA-F0-9]{24}$' }) @Matches(/^[a-fA-F0-9]{24}$/) id!: string;
}
