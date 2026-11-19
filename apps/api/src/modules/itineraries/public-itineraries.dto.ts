import { ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, TransformFnParams, Type } from 'class-transformer';
import { IsInt, IsString, Max, MaxLength, Min, MinLength, ValidateIf } from 'class-validator';
import { maximumListPage } from './itineraries.dto';
import { maximumItineraryDays } from './persistence/itineraries.schemas';

/** An omitted field is allowed, but an explicit empty value still fails the checks. */
function isSupplied(_object: object, value: unknown): boolean {
  return value !== undefined;
}

/** ITN-21: the keyword is matched as normalized, trimmed literal text. */
function normalizeKeyword({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.normalize('NFC').trim() : value;
}

/** ITN-21: query of GET /api/itineraries/public/search; every filter applies before paging. */
export class PublicSearchQueryDto {
  @ApiPropertyOptional({ maxLength: 100, description: 'Case-insensitive literal text matched against the title and the names or codes of the countries and cities' })
  @ValidateIf(isSupplied) @Transform(normalizeKeyword) @IsString() @MinLength(1) @MaxLength(100) keyword?: string;

  @ApiPropertyOptional({ type: Number, minimum: 0, maximum: maximumItineraryDays, description: 'Inclusive minimum number of days' })
  @ValidateIf(isSupplied) @Type(() => Number) @IsInt() @Min(0) @Max(maximumItineraryDays) minDays?: number;

  @ApiPropertyOptional({ type: Number, minimum: 0, maximum: maximumItineraryDays, description: 'Inclusive maximum number of days' })
  @ValidateIf(isSupplied) @Type(() => Number) @IsInt() @Min(0) @Max(maximumItineraryDays) maxDays?: number;

  @ApiPropertyOptional({ minLength: 1, description: 'Only itineraries that include this reference country' })
  @ValidateIf(isSupplied) @IsString() @MinLength(1) countryCode?: string;

  @ApiPropertyOptional({ minLength: 1, description: 'Only itineraries with at least one day in this reference city' })
  @ValidateIf(isSupplied) @IsString() @MinLength(1) cityId?: string;

  @ApiPropertyOptional({ type: Number, minimum: 1, maximum: maximumListPage })
  @ValidateIf(isSupplied) @Type(() => Number) @IsInt() @Min(1) @Max(maximumListPage) page?: number;
}
