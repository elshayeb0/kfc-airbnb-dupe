import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, TransformFnParams, Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, ArrayUnique, Equals, IsArray, IsIn, IsInt, IsISO8601, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { maximumItineraryDays } from './persistence/itineraries.schemas';


export const itineraryVisibilities = ['Private', 'Public'] as const;
export type ItineraryVisibility = typeof itineraryVisibilities[number];

/** Highest list page accepted; keeps the skip arithmetic within 32 bits, as the reference reads do. */
export const maximumListPage: number = 214748364;

function trimText({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.trim() : value;
}

/** An omitted field is allowed, but an explicit null still fails the type checks. */
function isSupplied(_object: object, value: unknown): boolean {
  return value !== undefined;
}

/** Day IDs are opaque lowercase hexadecimal identifiers; normalize the case so comparison with stored IDs is exact. */
function lowercaseIds({ value }: TransformFnParams): unknown {
  return Array.isArray(value) ? value.map((item: unknown): unknown => (typeof item === 'string' ? item.toLowerCase() : item)) : value;
}

/** ITN-01: body of POST /api/itineraries. Whether each country exists is checked by the owning operation. */
export class CreateItineraryDto {
  @ApiProperty({ minLength: 1, maxLength: 100 }) @Transform(trimText) @IsString() @MinLength(1) @MaxLength(100) title!: string;
  @ApiProperty({ type: [String], minItems: 1, uniqueItems: true, example: ['EG'] }) @IsArray() @ArrayMinSize(1) @ArrayUnique() @IsString({ each: true }) @MinLength(1, { each: true }) countryCodes!: string[];
  @ApiProperty({ format: 'date', example: '2026-12-01' }) @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsISO8601({ strict: true }) startDate!: string;
}

/** ITN-01/ITN-20: body of PATCH /api/itineraries/:id. Every field is optional; the owning operation requires at least one. */
export class UpdateItineraryDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: 100 }) @ValidateIf(isSupplied) @Transform(trimText) @IsString() @MinLength(1) @MaxLength(100) title?: string;
  @ApiPropertyOptional({ type: [String], minItems: 1, uniqueItems: true }) @ValidateIf(isSupplied) @IsArray() @ArrayMinSize(1) @ArrayUnique() @IsString({ each: true }) @MinLength(1, { each: true }) countryCodes?: string[];
  @ApiPropertyOptional({ format: 'date' }) @ValidateIf(isSupplied) @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsISO8601({ strict: true }) startDate?: string;
  @ApiPropertyOptional({ enum: itineraryVisibilities }) @ValidateIf(isSupplied) @IsIn(itineraryVisibilities) visibility?: ItineraryVisibility;
}

/** ITN-01: delete confirmation body; the contract accepts exactly { "confirmed": true }. */
export class ConfirmedActionDto {
  @ApiProperty({ enum: [true] }) @Equals(true) confirmed!: true;
}

/** Path parameter of the itinerary routes: an opaque 24-character identifier. */
export class ItineraryIdParamDto {
  @ApiProperty({ pattern: '^[a-fA-F0-9]{24}$' }) @Matches(/^[a-fA-F0-9]{24}$/) id!: string;
}

/** ITN-03: query of GET /api/itineraries. The page size is fixed at ten by the contract. */
export class ListItinerariesQueryDto {
  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: maximumListPage }) @ValidateIf(isSupplied) @Type(() => Number) @IsInt() @Min(1) @Max(maximumListPage) page?: number;
}

/** ITN-08: body of PATCH /api/itineraries/:id/days/reorder. The owning operation checks it is an exact permutation of the current days. */
export class ReorderDaysDto {
  @ApiProperty({ type: [String], maxItems: maximumItineraryDays, uniqueItems: true }) @Transform(lowercaseIds) @IsArray() @ArrayMaxSize(maximumItineraryDays) @ArrayUnique() @Matches(/^[a-f0-9]{24}$/, { each: true }) dayIds!: string[];
}

/** ITN-05: the contract allows at most 1000 characters of notes on a day. */
export const maximumDayNotesLength: number = 1000;

/** Path parameters of the day routes: two opaque 24-character identifiers. */
export class ItineraryDayParamDto {
  @ApiProperty({ pattern: '^[a-fA-F0-9]{24}$' }) @Matches(/^[a-fA-F0-9]{24}$/) id!: string;
  @ApiProperty({ pattern: '^[a-fA-F0-9]{24}$' }) @Matches(/^[a-fA-F0-9]{24}$/) dayId!: string;
}

/** ITN-05: body of PATCH /api/itineraries/:id/days/:dayId. Every field is optional; the owning operation requires at least one and checks the city. */
export class UpdateDayDto {
  @ApiPropertyOptional({ minLength: 1, description: 'A city reference ID that belongs to one of the itinerary countries' }) @ValidateIf(isSupplied) @IsString() @MinLength(1) cityId?: string;
  @ApiPropertyOptional({ maxLength: maximumDayNotesLength, description: 'Plain text. An empty string clears the notes; leaving the field out keeps them.' }) @ValidateIf(isSupplied) @Transform(trimText) @IsString() @MaxLength(maximumDayNotesLength) notes?: string;
}


/** ITN-05: the body for adding a day; the city is required, notes are optional and empty notes are not stored. */
export class CreateDayDto {
  @ApiProperty({ minLength: 1, description: 'A city from the supported reference list, in one of the selected countries' })
  @IsString()
  @MinLength(1)
  cityId!: string;

  @ApiPropertyOptional({ maxLength: maximumDayNotesLength, description: 'Optional notes; empty notes are not stored' })
  @ValidateIf(isSupplied)
  @Transform(trimText)
  @IsString()
  @MaxLength(maximumDayNotesLength)
  notes?: string;
}