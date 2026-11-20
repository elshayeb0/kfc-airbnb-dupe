import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Transform, TransformFnParams, Type } from 'class-transformer';
import { IsIn, IsInt, IsISO8601, IsString, Matches, Max, Min, MinLength, ValidateIf } from 'class-validator';
import { maximumListPage } from './itineraries.dto';
import type { FlightCabinClass } from '../flights/contracts';
import { cabinClasses } from '../flights/flight-catalog.rules';

/** An omitted field is allowed, but an explicit empty value still fails the checks. */
function isSupplied(_object: object, value: unknown): boolean {
  return value !== undefined;
}

function lowercaseId({ value }: TransformFnParams): unknown {
  return typeof value === 'string' ? value.toLowerCase() : value;
}

/** ITN-25: query of GET /api/itineraries/:id/hotels. Rooms default to one; the dates come from the city group. */
export class ItineraryHotelQueryDto {
  @ApiProperty({ pattern: '^[a-f0-9]{24}$', description: 'The first day of a group of consecutive days in one city' })
  @Transform(lowercaseId) @IsString() @Matches(/^[a-f0-9]{24}$/) groupFirstDayId!: string;

  @ApiProperty({ minimum: 1 }) @Type(() => Number) @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) guests!: number;

  @ApiPropertyOptional({ minimum: 1, description: 'Defaults to 1' })
  @ValidateIf(isSupplied) @Type(() => Number) @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) rooms?: number;

  @ApiPropertyOptional({ minimum: 1, maximum: maximumListPage })
  @ValidateIf(isSupplied) @Type(() => Number) @IsInt() @Min(1) @Max(maximumListPage) page?: number;
}

/** ITN-26: query of GET /api/itineraries/:id/flights. Dates default from the itinerary when omitted. */
export class ItineraryFlightQueryDto {
  @ApiProperty({ minLength: 1, example: 'CAI', description: 'A reference airport to fly from' })
  @IsString() @MinLength(1) originAirportCode!: string;

  @ApiProperty({ enum: ['OneWay', 'RoundTrip'] }) @IsIn(['OneWay', 'RoundTrip']) trip!: 'OneWay' | 'RoundTrip';

  @ApiPropertyOptional({ format: 'date', description: 'Defaults to the itinerary start date' })
  @ValidateIf(isSupplied) @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsISO8601({ strict: true }) outboundDate?: string;

  @ApiPropertyOptional({ format: 'date', description: 'Round trip only; defaults to the last day\'s date' })
  @ValidateIf(isSupplied) @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsISO8601({ strict: true }) returnDate?: string;

  @ApiProperty({ minimum: 1 }) @Type(() => Number) @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) passengerCount!: number;

  @ApiPropertyOptional({ enum: cabinClasses }) @ValidateIf(isSupplied) @IsIn(cabinClasses) cabinClass?: FlightCabinClass;

  @ApiPropertyOptional({ minimum: 1, maximum: maximumListPage })
  @ValidateIf(isSupplied) @Type(() => Number) @IsInt() @Min(1) @Max(maximumListPage) page?: number;
}
