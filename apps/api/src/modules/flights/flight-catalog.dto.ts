import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { Type } from 'class-transformer';
import { ArrayMaxSize, ArrayMinSize, IsArray, IsDefined, IsISO8601, IsIn, IsInt, IsNumber, IsOptional, IsPositive, IsString, Matches, Max, MaxLength, Min, MinLength, ValidateNested } from 'class-validator';
import type { FlightCabinClass } from './contracts';
import { AirlineResponseDto, CancellationPolicyViewDto } from './flights.dto';
import { cabinClasses } from './flight-catalog.rules';

/** FLT-03: airport-local date and time; the offset is needed only when the local time occurs twice. */
export class LocalFlightTimeDto {
  @ApiProperty({ example: '2030-01-15' }) @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsISO8601({ strict: true }, { message: '$property must be a real calendar date (YYYY-MM-DD)' }) date!: string;
  @ApiProperty({ example: '10:00' }) @Matches(/^\d{2}:\d{2}$/) time!: string;
  @ApiPropertyOptional({ example: '+02:00' }) @IsOptional() @Matches(/^[+-]\d{2}:\d{2}$/) utcOffset?: string;
}

/** FLT-03: flight creation. The airline is derived from the moderator assignment, never supplied. */
export class FlightCreateDto {
  @ApiProperty({ example: 'MS777' }) @IsString() @MinLength(1) @MaxLength(20) flightNumber!: string;
  @ApiProperty({ example: 'CAI' }) @IsString() @MinLength(1) @MaxLength(20) departureAirportCode!: string;
  @ApiProperty({ example: 'LHR' }) @IsString() @MinLength(1) @MaxLength(20) arrivalAirportCode!: string;
  @ApiProperty({ type: () => LocalFlightTimeDto }) @IsDefined() @ValidateNested() @Type(() => LocalFlightTimeDto) departureLocal!: LocalFlightTimeDto;
  @ApiProperty({ type: () => LocalFlightTimeDto }) @IsDefined() @ValidateNested() @Type(() => LocalFlightTimeDto) arrivalLocal!: LocalFlightTimeDto;
}

/** FLT-28: a cabin seat grid, rows firstRow..lastRow × seat letters (seat numbers like `12C`). */
export class SeatLayoutDto {
  @ApiProperty({ minimum: 1, maximum: 999 }) @IsInt() @Min(1) @Max(999) firstRow!: number;
  @ApiProperty({ minimum: 1, maximum: 999 }) @IsInt() @Min(1) @Max(999) lastRow!: number;
  @ApiProperty({ type: [String], minItems: 1, maxItems: 10, example: ['A', 'B', 'C', 'D', 'E', 'F'] }) @IsArray() @ArrayMinSize(1) @ArrayMaxSize(10) @IsString({ each: true }) @Matches(/^[A-Z]$/, { each: true }) letters!: string[];
}

/** FLT-04: one cabin category for a flight. */
export class CabinInputDto {
  @ApiProperty({ enum: cabinClasses }) @IsIn(cabinClasses) cabinClass!: FlightCabinClass;
  @ApiProperty({ minimum: 1 }) @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) capacity!: number;
  @ApiProperty({ minimum: 1, description: 'Fare in USD cents' }) @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) fareUsdMinor!: number;
  @ApiProperty({ minimum: 0 }) @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) freeBagCount!: number;
  @ApiProperty({ description: 'Maximum weight per bag in kg' }) @IsNumber() @IsPositive() maxBagWeightKg!: number;
  @ApiPropertyOptional({ type: () => SeatLayoutDto, description: 'FLT-28: optional seat grid; without it the cabin offers no seat choice' }) @IsOptional() @ValidateNested() @Type(() => SeatLayoutDto) seatLayout?: SeatLayoutDto;
}

/** FLT-04/05: partial cabin edit; at least one field is required (checked by the owning operation). */
export class CabinPatchDto {
  @ApiPropertyOptional({ minimum: 1 }) @IsOptional() @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) capacity?: number;
  @ApiPropertyOptional({ minimum: 1 }) @IsOptional() @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) fareUsdMinor?: number;
  @ApiPropertyOptional({ minimum: 0 }) @IsOptional() @IsInt() @Min(0) @Max(Number.MAX_SAFE_INTEGER) freeBagCount?: number;
  @ApiPropertyOptional() @IsOptional() @IsNumber() @IsPositive() maxBagWeightKg?: number;
  @ApiPropertyOptional({ type: () => SeatLayoutDto, description: 'FLT-28: sets or replaces the seat grid; it must keep every assigned seat' }) @IsOptional() @ValidateNested() @Type(() => SeatLayoutDto) seatLayout?: SeatLayoutDto;
}

/** Swagger documentation of an airport in a flight response. */
export class AirportViewDto {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty() cityId!: string;
  @ApiProperty() countryCode!: string;
  @ApiProperty() timeZone!: string;
}

/** Swagger documentation of an airport-local time. */
export class LocalFlightTimeViewDto {
  @ApiProperty() date!: string;
  @ApiProperty() time!: string;
  @ApiProperty() utcOffset!: string;
}

/** Swagger documentation of a cabin in a flight response. */
export class CabinViewDto {
  @ApiProperty({ enum: cabinClasses }) cabinClass!: FlightCabinClass;
  @ApiProperty() capacity!: number;
  @ApiProperty() availableSeats!: number;
  @ApiProperty() fareUsdMinor!: number;
  @ApiProperty() freeBagCount!: number;
  @ApiProperty() maxBagWeightKg!: number;
  @ApiProperty({ type: () => SeatLayoutDto, nullable: true, description: 'FLT-28: null when the cabin offers no seat choice' }) seatLayout!: SeatLayoutDto | null;
}

/** Swagger documentation of the flight response contract. */
export class FlightResponseDto {
  @ApiProperty() id!: string;
  @ApiProperty({ type: AirlineResponseDto }) airline!: AirlineResponseDto;
  @ApiProperty() flightNumber!: string;
  @ApiProperty({ type: AirportViewDto }) departureAirport!: AirportViewDto;
  @ApiProperty({ type: AirportViewDto }) arrivalAirport!: AirportViewDto;
  @ApiProperty({ description: 'UTC instant' }) departureAt!: string;
  @ApiProperty({ description: 'UTC instant' }) arrivalAt!: string;
  @ApiProperty({ type: LocalFlightTimeViewDto }) departureLocal!: LocalFlightTimeViewDto;
  @ApiProperty({ type: LocalFlightTimeViewDto }) arrivalLocal!: LocalFlightTimeViewDto;
  @ApiProperty() durationMinutes!: number;
  @ApiProperty({ enum: ['Scheduled', 'Cancelled', 'Departed'] }) status!: 'Scheduled' | 'Cancelled' | 'Departed';
  @ApiProperty({ type: CabinViewDto, isArray: true }) cabins!: CabinViewDto[];
  @ApiProperty({ type: CancellationPolicyViewDto, nullable: true }) cancellationPolicy!: CancellationPolicyViewDto | null;
}
/** FLT-05: schedule edit; at least one field is required and airports lock once any booking exists (checked by the owning operation). */
export class FlightPatchDto {
  @ApiPropertyOptional({ type: () => LocalFlightTimeDto }) @IsOptional() @ValidateNested() @Type(() => LocalFlightTimeDto) departureLocal?: LocalFlightTimeDto;
  @ApiPropertyOptional({ type: () => LocalFlightTimeDto }) @IsOptional() @ValidateNested() @Type(() => LocalFlightTimeDto) arrivalLocal?: LocalFlightTimeDto;
  @ApiPropertyOptional({ example: 'CAI' }) @IsOptional() @IsString() @MinLength(1) @MaxLength(20) departureAirportCode?: string;
  @ApiPropertyOptional({ example: 'LHR' }) @IsOptional() @IsString() @MinLength(1) @MaxLength(20) arrivalAirportCode?: string;
}
