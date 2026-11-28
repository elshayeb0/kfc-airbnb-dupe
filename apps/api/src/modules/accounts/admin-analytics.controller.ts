import { Controller, Get, Query, UseGuards } from '@nestjs/common';
import { ApiBadRequestResponse, ApiCookieAuth, ApiForbiddenResponse, ApiOkResponse, ApiOperation, ApiProperty, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { Actor, ActorParam } from './actor';
import { AuthGuard } from './auth.guard';
import { RequireRoles, RolesGuard } from './roles.guard';
import { AnalyticsQueryDto, MAX_ANALYTICS_PERIOD_DAYS, type ProviderRevenuePage, type ProviderRevenueView } from './admin-analytics';
import { AdminAnalyticsWorkflow } from './admin-analytics.workflow';

/** Swagger documentation of catalog `ProviderRevenue` with the proposed additive fields. */
class ProviderRevenueDto implements ProviderRevenueView {
  @ApiProperty({ enum: ['Airline', 'Hotel'] }) kind!: 'Airline' | 'Hotel';
  @ApiProperty({ pattern: '^[a-fA-F0-9]{24}$' }) providerId!: string;
  @ApiProperty({ description: 'Current provider name (proposed additive field)' }) providerName!: string;
  @ApiProperty({ minimum: 0, description: 'Bookings whose payment succeeded in the period' }) bookingCount!: number;
  @ApiProperty({ minimum: 0, description: 'USD cents of payments that succeeded in the period (proposed additive field)' }) grossRevenueUsdMinor!: number;
  @ApiProperty({ minimum: 0, description: 'USD cents of refunds completed as Refunded in the period (proposed additive field)' }) refundedUsdMinor!: number;
  @ApiProperty({ description: 'Net USD cents = gross - refunded; negative when the period only holds refunds of earlier payments (proposed contract change)' }) revenueUsdMinor!: number;
  @ApiProperty({ enum: ['USD'] }) currency!: 'USD';
}

/** Swagger documentation of catalog `AnalyticsPage`. */
class ProviderRevenuePageDto implements ProviderRevenuePage {
  @ApiProperty({ type: [ProviderRevenueDto] }) items!: ProviderRevenueDto[];
  @ApiProperty({ minimum: 1 }) page!: number;
  @ApiProperty({ enum: [10] }) pageSize!: 10;
  @ApiProperty({ minimum: 0 }) total!: number;
}

/** BON-01: the guards establish identity and role; AdminAnalyticsWorkflow rechecks the administrator and the query. */
@ApiTags('administration')
@Controller('admin')
@UseGuards(AuthGuard, RolesGuard)
@RequireRoles(['Administrator'])
@ApiCookieAuth()
export class AdminAnalyticsController {
  constructor(private readonly analytics: AdminAnalyticsWorkflow) {}

  @Get('analytics')
  @ApiOperation({ summary: 'BON-01: bookings and cash revenue per airline and hotel over inclusive UTC calendar dates' })
  @ApiOkResponse({ type: ProviderRevenuePageDto, description: 'Providers with any payment or refund in the period, by net revenue descending then providerId, ten per page' })
  @ApiBadRequestResponse({ description: `HTTP_400: missing or unreal dates, fromDate after toDate, more than ${MAX_ANALYTICS_PERIOD_DAYS} days, a bad page or an unknown field` })
  @ApiUnauthorizedResponse({ description: 'AUTH_REQUIRED or SESSION_EXPIRED' })
  @ApiForbiddenResponse({ description: 'ROLE_FORBIDDEN for non-administrators; PASSWORD_CHANGE_REQUIRED for a temporary-password session' })
  providerRevenue(@ActorParam() actor: Actor, @Query() query: AnalyticsQueryDto): Promise<ProviderRevenuePage> {
    return this.analytics.providerRevenue(actor.id, { fromDate: query.fromDate, toDate: query.toDate, ...(query.page === undefined ? {} : { page: query.page }) });
  }
}
