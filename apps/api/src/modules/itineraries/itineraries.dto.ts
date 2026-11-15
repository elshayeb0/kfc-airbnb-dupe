import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, TransformFnParams, Type } from 'class-transformer';
import { ArrayMinSize, ArrayUnique, Equals, IsArray, IsIn, IsInt, IsISO8601, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';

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