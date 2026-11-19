import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, TransformFnParams } from 'class-transformer';
import { IsIn, IsString, Matches, MaxLength, MinLength, Validate, ValidateIf } from 'class-validator';
import { currencyPattern, StorableDecimalConstraint } from './activities.dto';

export const budgetCategories = ['Food', 'Accommodation', 'LocalTransport', 'Activities'] as const;

/** ITN-14: budget descriptions share the day-notes limit so a single entry cannot grow without bound. */
export const maximumBudgetDescriptionLength: number = 1000;

function trimText({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

function lowercaseId({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.toLowerCase() : value;
}

/** An omitted field is allowed, but an explicit null still fails the type checks. */
function isSupplied(_object: object, value: unknown): boolean {
  return value !== undefined;
}

const decimalDoc = { example: '25.00', pattern: '^(?:0|[1-9][0-9]*)(?:\\.[0-9]+)?$', description: 'Exact nonnegative original amount, at most 34 digits' } as const;

/** ITN-14: body of POST /api/itineraries/:id/days/:dayId/budgets. Whether the currency is supported is checked by the owning operation. */
export class CreateBudgetDto {
  @ApiProperty({ enum: budgetCategories }) @IsIn(budgetCategories) category!: typeof budgetCategories[number];
  @ApiProperty(decimalDoc) @Validate(StorableDecimalConstraint) amount!: string;
  @ApiProperty({ example: 'EUR', pattern: '^[A-Z]{3}$' }) @IsString() @Matches(currencyPattern) currency!: string;
  @ApiPropertyOptional({ maxLength: maximumBudgetDescriptionLength, description: 'Plain text; empty is not stored' }) @ValidateIf(isSupplied) @Transform(trimText) @IsString() @MaxLength(maximumBudgetDescriptionLength) description?: string;
}

/** ITN-14: body of PATCH /api/budgets/:id. Omitted fields stay; an empty description clears it. */
export class UpdateBudgetDto {
  @ApiPropertyOptional({ enum: budgetCategories }) @ValidateIf(isSupplied) @IsIn(budgetCategories) category?: typeof budgetCategories[number];
  @ApiPropertyOptional(decimalDoc) @ValidateIf(isSupplied) @Validate(StorableDecimalConstraint) amount?: string;
  @ApiPropertyOptional({ pattern: '^[A-Z]{3}$' }) @ValidateIf(isSupplied) @IsString() @Matches(currencyPattern) currency?: string;
  @ApiPropertyOptional({ maxLength: maximumBudgetDescriptionLength }) @ValidateIf(isSupplied) @Transform(trimText) @IsString() @MaxLength(maximumBudgetDescriptionLength) description?: string;
}

/** ITN-16: body of POST /api/itineraries/:id/transport-costs. The day must belong to the itinerary; the cities must exist. */
export class CreateTransportDto {
  @ApiProperty({ pattern: '^[a-f0-9]{24}$' }) @Transform(lowercaseId) @IsString() @Matches(/^[a-f0-9]{24}$/) dayId!: string;
  @ApiProperty({ minLength: 1, example: 'Train', description: 'Plain text' }) @Transform(trimText) @IsString() @MinLength(1) mode!: string;
  @ApiProperty({ minLength: 1 }) @IsString() @MinLength(1) fromCityId!: string;
  @ApiProperty({ minLength: 1 }) @IsString() @MinLength(1) toCityId!: string;
  @ApiProperty(decimalDoc) @Validate(StorableDecimalConstraint) amount!: string;
  @ApiProperty({ example: 'EUR', pattern: '^[A-Z]{3}$' }) @IsString() @Matches(currencyPattern) currency!: string;
}

/** ITN-16: body of PATCH /api/transport-costs/:id. Omitted fields stay; a new day must belong to the same itinerary. */
export class UpdateTransportDto {
  @ApiPropertyOptional({ pattern: '^[a-f0-9]{24}$' }) @ValidateIf(isSupplied) @Transform(lowercaseId) @IsString() @Matches(/^[a-f0-9]{24}$/) dayId?: string;
  @ApiPropertyOptional({ minLength: 1 }) @ValidateIf(isSupplied) @Transform(trimText) @IsString() @MinLength(1) mode?: string;
  @ApiPropertyOptional({ minLength: 1 }) @ValidateIf(isSupplied) @IsString() @MinLength(1) fromCityId?: string;
  @ApiPropertyOptional({ minLength: 1 }) @ValidateIf(isSupplied) @IsString() @MinLength(1) toCityId?: string;
  @ApiPropertyOptional(decimalDoc) @ValidateIf(isSupplied) @Validate(StorableDecimalConstraint) amount?: string;
  @ApiPropertyOptional({ pattern: '^[A-Z]{3}$' }) @ValidateIf(isSupplied) @IsString() @Matches(currencyPattern) currency?: string;
}

/** Path parameter of the budget and transport-cost routes: an opaque 24-character identifier. */
export class ExpenseIdParamDto {
  @ApiProperty({ pattern: '^[a-fA-F0-9]{24}$' }) @Matches(/^[a-fA-F0-9]{24}$/) id!: string;
}
