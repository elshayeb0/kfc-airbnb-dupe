import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { IsISO8601, IsIn, IsInt, IsOptional, IsString, Matches, Max, MaxLength, Min, MinLength } from 'class-validator';
import type { FlightCabinClass } from './contracts';
import { FlightResponseDto } from './flight-catalog.dto';
import { cabinClasses } from './flight-catalog.rules';
import { FlightSort, flightSorts } from './flight-search.rules';

/** FLT-11/12/15: query string of GET /flights/search. Cross-field rules are enforced by the owning operation. */
export class FlightSearchQueryDto {
  @ApiProperty({ example: 'CAI' }) @IsString() @MinLength(1) @MaxLength(20) departureAirportCode!: string;
  @ApiProperty({ example: 'LHR' }) @IsString() @MinLength(1) @MaxLength(20) arrivalAirportCode!: string;
  @ApiProperty({ example: '2030-01-20', description: 'Local date at the departure airport' }) @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsISO8601({ strict: true }, { message: '$property must be a real calendar date (YYYY-MM-DD)' }) departureDate!: string;
  @ApiProperty({ minimum: 1 }) @Type(() => Number) @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) passengerCount!: number;
  @ApiPropertyOptional({ example: '2030-01-27', description: 'Round trip: local date at the return departure airport' }) @IsOptional() @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsISO8601({ strict: true }, { message: '$property must be a real calendar date (YYYY-MM-DD)' }) returnDate?: string;
  @ApiPropertyOptional({ enum: cabinClasses }) @IsOptional() @IsIn(cabinClasses) cabinClass?: FlightCabinClass;
  @ApiPropertyOptional({ minimum: 0, description: 'Inclusive minimum adult fare in USD cents' }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) minPriceUsdMinor?: number;
  @ApiPropertyOptional({ minimum: 0, description: 'Inclusive maximum adult fare in USD cents' }) @IsOptional() @Type(() => Number) @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) maxPriceUsdMinor?: number;
  @ApiPropertyOptional({ enum: flightSorts, description: 'Defaults to DepartureAsc' }) @IsOptional() @IsIn(flightSorts) sort?: FlightSort;
  @ApiPropertyOptional({ minimum: 1, description: 'Defaults to 1; applies to the outbound and the return page' }) @IsOptional() @Type(() => Number) @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) page?: number;
}

/** Swagger documentation of one page of flights. */
export class FlightPageDto {
  @ApiProperty({ type: FlightResponseDto, isArray: true }) items!: FlightResponseDto[];
  @ApiProperty() page!: number;
  @ApiProperty({ example: 10 }) pageSize!: number;
  @ApiProperty() total!: number;
}

/** Swagger documentation of the search result: return is null for a one-way search. */
export class FlightSearchResultDto {
  @ApiProperty({ type: FlightPageDto }) outbound!: FlightPageDto;
  @ApiProperty({ type: FlightPageDto, nullable: true }) return!: FlightPageDto | null;
}
