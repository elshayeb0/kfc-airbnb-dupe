import { BadRequestException } from '@nestjs/common';
import { ApiPropertyOptional } from '@nestjs/swagger';
import { plainToInstance, Type } from 'class-transformer';
import { IsIn, IsInt, IsISO8601, Matches, Max, Min, ValidateIf, validateSync, ValidationError } from 'class-validator';
import type { ApiFieldError } from '../../platform/http';

const bookingTypes = ['Flight', 'Hotel'] as const;
const bookingStatuses = ['PendingPayment', 'Confirmed', 'Completed', 'Expired', 'Cancelled'] as const;
type BookingType = typeof bookingTypes[number];
type BookingStatus = typeof bookingStatuses[number];

/** ACC-17: approved request filters; dates refer to local travel-start calendar dates. */
export class AdminBookingQueryDto {
  @ApiPropertyOptional({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })
  @ValidateIf((_object: AdminBookingQueryDto, value: unknown): boolean => value !== undefined) @Type(() => Number) @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) page?: number;
  @ApiPropertyOptional({ enum: bookingTypes })
  @ValidateIf((_object: AdminBookingQueryDto, value: unknown): boolean => value !== undefined) @IsIn(bookingTypes) type?: BookingType;
  @ApiPropertyOptional({ enum: bookingStatuses })
  @ValidateIf((_object: AdminBookingQueryDto, value: unknown): boolean => value !== undefined) @IsIn(bookingStatuses) status?: BookingStatus;
  @ApiPropertyOptional({ format: 'date' })
  @ValidateIf((_object: AdminBookingQueryDto, value: unknown): boolean => value !== undefined) @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsISO8601({ strict: true }) fromDate?: string;
  @ApiPropertyOptional({ format: 'date' })
  @ValidateIf((_object: AdminBookingQueryDto, value: unknown): boolean => value !== undefined) @Matches(/^\d{4}-\d{2}-\d{2}$/) @IsISO8601({ strict: true }) toDate?: string;
}

/** ACC-17: normalized filters for the future administrator booking read. */
export interface AdminBookingFilters {
  readonly page: number;
  readonly type: BookingType | null;
  readonly status: BookingStatus | null;
  readonly fromDate: string | null;
  readonly toDate: string | null;
}

/** ACC-17: reject unknown or invalid fields and preserve inclusive local-date boundaries. */
export function parseAdminBookingQuery(input: unknown): AdminBookingFilters {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new BadRequestException('Booking filters must be an object');
  if ('page' in input && input.page !== undefined && typeof input.page !== 'string' && typeof input.page !== 'number') {
    throw new BadRequestException({ message: 'Invalid booking page', fieldErrors: [{ field: 'page', code: 'isInt', message: 'page must be an integer' }] });
  }
  const candidate: AdminBookingQueryDto = plainToInstance(AdminBookingQueryDto, input);
  const errors: ValidationError[] = validateSync(candidate, { whitelist: true, forbidNonWhitelisted: true, validationError: { target: false, value: false } });
  if (errors.length > 0) {
    const fieldErrors: ApiFieldError[] = errors.flatMap((error: ValidationError): ApiFieldError[] => Object.entries(error.constraints ?? {}).map(([code, message]: [string, string]): ApiFieldError => ({ field: error.property, code, message })));
    throw new BadRequestException({ message: 'Invalid booking filters', fieldErrors });
  }
  if (candidate.fromDate !== undefined && candidate.toDate !== undefined && candidate.fromDate > candidate.toDate) {
    throw new BadRequestException({ message: 'Invalid booking date range', fieldErrors: [{ field: 'fromDate', code: 'range', message: 'fromDate must not be after toDate' }] });
  }
  return { page: candidate.page ?? 1, type: candidate.type ?? null, status: candidate.status ?? null, fromDate: candidate.fromDate ?? null, toDate: candidate.toDate ?? null };
}
