import { PLATFORM_CURRENCY } from '../../platform/money';
import { BadRequestException } from '@nestjs/common';
import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { plainToInstance, Type } from 'class-transformer';
import { IsInt, IsISO8601, Matches, Max, Min, ValidateIf, validateSync, ValidationError } from 'class-validator';
import type { ApiFieldError } from '../../platform/http';
import type { BookingProvider, LifecycleProviderKind } from './booking-lifecycle.contracts';

/** BON-01: the longest period one request may cover, inclusive: a whole leap year. */
export const MAX_ANALYTICS_PERIOD_DAYS: number = 366;
export const analyticsPageSize = 10 as const;
const millisecondsPerDay: number = 24 * 60 * 60 * 1000;
const localDatePattern: RegExp = /^\d{4}-\d{2}-\d{2}$/;

/** Catalog `AnalyticsQuery`: required inclusive calendar dates and an optional page; unknown fields are rejected. */
export class AnalyticsQueryDto {
  @ApiProperty({ format: 'date', description: 'First UTC calendar day of the period (inclusive)' })
  @Matches(localDatePattern, { message: 'fromDate must be YYYY-MM-DD' }) @IsISO8601({ strict: true }, { message: 'fromDate must be a real calendar date' }) fromDate!: string;
  @ApiProperty({ format: 'date', description: `Last UTC calendar day (inclusive); at most ${MAX_ANALYTICS_PERIOD_DAYS} days from fromDate` })
  @Matches(localDatePattern, { message: 'toDate must be YYYY-MM-DD' }) @IsISO8601({ strict: true }, { message: 'toDate must be a real calendar date' }) toDate!: string;
  @ApiPropertyOptional({ minimum: 1, maximum: Number.MAX_SAFE_INTEGER })
  @ValidateIf((_object: AnalyticsQueryDto, value: unknown): boolean => value !== undefined) @Type(() => Number) @IsInt() @Min(1) @Max(Number.MAX_SAFE_INTEGER) page?: number;
}

/** BON-01: a validated period as UTC instants [fromInclusive, toExclusive) plus the requested page. */
export interface AnalyticsRequest {
  readonly fromInclusive: Date;
  readonly toExclusive: Date;
  readonly page: number;
}

function invalid(field: string, code: string, message: string): BadRequestException {
  return new BadRequestException({ message: 'Invalid analytics query', fieldErrors: [{ field, code, message }] });
}

/** BON-01: midnight UTC of a validated calendar date. */
function utcMidnight(date: string): Date {
  const [year, month, day] = date.split('-').map(Number);
  return new Date(Date.UTC(year ?? 0, (month ?? 1) - 1, day ?? 1));
}

/**
 * BON-01: validate the query for every caller (HTTP and programmatic): real YYYY-MM-DD dates, fromDate not after toDate,
 * at most MAX_ANALYTICS_PERIOD_DAYS inclusive days, a whole page from 1, and no other field. Calendar days are UTC.
 */
export function parseAnalyticsQuery(input: unknown): AnalyticsRequest {
  if (typeof input !== 'object' || input === null || Array.isArray(input)) throw new BadRequestException('Analytics query must be an object');
  const candidate: AnalyticsQueryDto = plainToInstance(AnalyticsQueryDto, input);
  const errors: ValidationError[] = validateSync(candidate, { whitelist: true, forbidNonWhitelisted: true, validationError: { target: false, value: false } });
  if (errors.length > 0) {
    const fieldErrors: ApiFieldError[] = errors.flatMap((error: ValidationError): ApiFieldError[] => Object.entries(error.constraints ?? {}).map(([code, message]: [string, string]): ApiFieldError => ({ field: error.property, code, message })));
    throw new BadRequestException({ message: 'Invalid analytics query', fieldErrors });
  }
  if (candidate.fromDate > candidate.toDate) throw invalid('fromDate', 'range', 'fromDate must not be after toDate');
  const fromInclusive: Date = utcMidnight(candidate.fromDate);
  const toExclusive: Date = new Date(utcMidnight(candidate.toDate).getTime() + millisecondsPerDay);
  if ((toExclusive.getTime() - fromInclusive.getTime()) / millisecondsPerDay > MAX_ANALYTICS_PERIOD_DAYS) {
    throw invalid('toDate', 'range', `The period may cover at most ${MAX_ANALYTICS_PERIOD_DAYS} days`);
  }
  return { fromInclusive, toExclusive, page: candidate.page ?? 1 };
}

/** BON-01: one booking's period cash facts, already attributed to its provider. */
export interface AttributedCashFact {
  readonly kind: LifecycleProviderKind;
  readonly provider: BookingProvider;
  readonly succeededMinor: number;
  readonly refundedMinor: number;
  readonly paymentSucceededInPeriod: boolean;
}

/** BON-01: one provider's cash-basis revenue for the period (catalog `ProviderRevenue` plus the proposed fields). */
export interface ProviderRevenueView {
  readonly kind: LifecycleProviderKind;
  readonly providerId: string;
  readonly providerName: string;
  readonly bookingCount: number;
  readonly grossRevenueMinor: number;
  readonly refundedMinor: number;
  readonly revenueMinor: number;
  readonly currency: 'EGP';
}

export interface ProviderRevenuePage {
  readonly items: readonly ProviderRevenueView[];
  readonly page: number;
  readonly pageSize: typeof analyticsPageSize;
  readonly total: number;
}

function safeSum(left: number, right: number): number {
  const sum: number = left + right;
  if (!Number.isSafeInteger(sum)) throw new RangeError('Provider revenue exceeds the safe integer cent range');
  return sum;
}

/**
 * BON-01 (pure): group attributed facts by provider. gross = succeeded payment cents, refunded = Refunded refund cents,
 * revenue (net) = gross − refunded and may be negative when the period only holds refunds of earlier payments;
 * bookingCount = bookings whose payment succeeded in the period. Order: net descending, then providerId, then kind.
 */
export function providerRevenuePage(facts: readonly AttributedCashFact[], page: number): ProviderRevenuePage {
  const grouped: Map<string, ProviderRevenueView> = new Map();
  const paidBookings: Set<string> = new Set<string>();
  for (const fact of facts) {
    const key: string = `${fact.kind}:${fact.provider.providerId}`;
    const current: ProviderRevenueView = grouped.get(key) ?? {
      kind: fact.kind, providerId: fact.provider.providerId, providerName: fact.provider.providerName,
      bookingCount: 0, grossRevenueMinor: 0, refundedMinor: 0, revenueMinor: 0, currency: PLATFORM_CURRENCY,
    };
    const gross: number = safeSum(current.grossRevenueMinor, fact.succeededMinor);
    const refunded: number = safeSum(current.refundedMinor, fact.refundedMinor);
    const paidKey: string = key + ':' + fact.provider.bookingId;
    const count: number = fact.paymentSucceededInPeriod && !paidBookings.has(paidKey) ? 1 : 0;
    if (fact.paymentSucceededInPeriod) paidBookings.add(paidKey);
    grouped.set(key, {
      ...current,
      bookingCount: current.bookingCount + count,
      grossRevenueMinor: gross, refundedMinor: refunded, revenueMinor: gross - refunded,
    });
  }
  const ordered: ProviderRevenueView[] = [...grouped.values()].sort((left: ProviderRevenueView, right: ProviderRevenueView): number =>
    right.revenueMinor - left.revenueMinor || left.providerId.localeCompare(right.providerId) || left.kind.localeCompare(right.kind));
  const start: number = (page - 1) * analyticsPageSize;
  return { items: start >= ordered.length ? [] : ordered.slice(start, start + analyticsPageSize), page, pageSize: analyticsPageSize, total: ordered.length };
}
