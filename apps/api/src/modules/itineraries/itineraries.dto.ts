import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, TransformFnParams } from 'class-transformer';
import { ArrayMinSize, ArrayUnique, Equals, IsArray, IsISO8601, IsString, Matches, MaxLength, MinLength, ValidateIf } from 'class-validator';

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

/** ITN-01: body of PATCH /api/itineraries/:id. Every field is optional; the owning operation requires at least one. */
export class UpdateItineraryDto {
  @ApiPropertyOptional({ minLength: 1, maxLength: 100 }) @ValidateIf(isSupplied) @Transform(trimText) @IsString() @MinLength(1) @MaxLength(100) title?: string;
  @ApiPropertyOptional({ type: [String], minItems: 1, uniqueItems: true }) @ValidateIf(isSupplied) @IsArray() @ArrayMinSize(1) @ArrayUnique() @IsString({ each: true }) @MinLength(1, { each: true }) countryCodes?: string[];
  @ApiPropertyOptional({ format: 'date' }) @ValidateIf(isSupplied) @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsISO8601({ strict: true }) startDate?: string;
}

/** ITN-01: delete confirmation body; the contract accepts exactly { "confirmed": true }. */
export class ConfirmedActionDto {
  @ApiProperty({ enum: [true] }) @Equals(true) confirmed!: true;
}