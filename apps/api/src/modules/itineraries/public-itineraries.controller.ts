import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse, ApiConflictResponse, ApiForbiddenResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiServiceUnavailableResponse, ApiTags,
  ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { OptionalActorParam, type Actor } from '../accounts/actor';
import { OptionalAuthGuard } from '../accounts/auth.guard';
import { ErrorResponseDto } from '../payments/payments.dto';
import type { ActivityView } from './activities.service';
import type { BudgetSummaryView } from './budget-summary.service';
import { ItineraryDayParamDto, ItineraryIdParamDto, ListItinerariesQueryDto } from './itineraries.dto';
import type { ChildPage } from './itinerary-access';
import { ActivityPageDto, BudgetSummaryDto, ItineraryDto, ItineraryPageDto } from './itinerary-response.dto';
import type { ItineraryPageView, ItineraryView } from './itinerary-view';
import { PublicSearchQueryDto } from './public-itineraries.dto';
import { PublicItinerariesService } from './public-itineraries.service';

/** ITN-20/21: read-only public itinerary routes, open to guests and registered users alike. */
@ApiTags('itineraries')
@UseGuards(OptionalAuthGuard)
@ApiBadRequestResponse({ type: ErrorResponseDto, description: 'HTTP_400 with fieldErrors for invalid IDs, query fields or filters' })
@ApiUnauthorizedResponse({ type: ErrorResponseDto, description: 'AUTH_REQUIRED / INVALID_SESSION / ACCESS_EXPIRED / SESSION_EXPIRED: an access cookie was supplied, even empty, but is not valid (only an absent cookie means guest)' })
@ApiForbiddenResponse({ type: ErrorResponseDto, description: 'ACCOUNT_SUSPENDED or PASSWORD_CHANGE_REQUIRED for a supplied session' })
@Controller('itineraries/public')
export class PublicItinerariesController {
  constructor(private readonly publicItineraries: PublicItinerariesService) {}

  @Get('search')
  @ApiOperation({ summary: 'ITN-21: search public itineraries by keyword, duration, country or city, ten per page' })
  @ApiOkResponse({ type: ItineraryPageDto, description: 'Public, visible itineraries of active authors, most recently updated first' })
  search(@Query() query: PublicSearchQueryDto): Promise<ItineraryPageView> {
    return this.publicItineraries.search(query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'ITN-21: view a public itinerary read-only, with its author and days' })
  @ApiOkResponse({ type: ItineraryDto, description: 'The public itinerary' })
  @ApiNotFoundResponse({ type: ErrorResponseDto, description: 'NOT_FOUND: missing, private, hidden or by a deactivated author' })
  detail(@Param() params: ItineraryIdParamDto): Promise<ItineraryView> {
    return this.publicItineraries.detail(params.id);
  }

  @Get(':id/days/:dayId/activities')
  @ApiOperation({ summary: 'ITN-21: the activities of one day of a public itinerary, ten per page' })
  @ApiOkResponse({ type: ActivityPageDto, description: 'A page of the day\'s activities, oldest first' })
  @ApiNotFoundResponse({ type: ErrorResponseDto, description: 'NOT_FOUND: missing, private, hidden or deactivated-author itinerary, or no such day' })
  activities(@Param() params: ItineraryDayParamDto, @Query() query: ListItinerariesQueryDto): Promise<ChildPage<ActivityView>> {
    return this.publicItineraries.publicActivities(params.id, params.dayId, query.page ?? 1);
  }

  @Get(':id/budget-summary')
  @ApiOperation({ summary: 'ITN-21: the budget of a public itinerary in the signed-in viewer\'s preferred currency, or USD for guests' })
  @ApiOkResponse({ type: BudgetSummaryDto, description: 'Every entry counted once by category, day and city group, converted half-up with the newest complete rates' })
  @ApiNotFoundResponse({ type: ErrorResponseDto, description: 'NOT_FOUND: missing, private, hidden or by a deactivated author' })
  @ApiConflictResponse({ type: ErrorResponseDto, description: 'STATE_CONFLICT: the signed-in viewer\'s preferred currency is not supported' })
  @ApiServiceUnavailableResponse({ type: ErrorResponseDto, description: 'FX_RATES_UNAVAILABLE: the rate provider is unavailable and no complete cached rates exist' })
  budgetSummary(@OptionalActorParam() viewer: Actor | null, @Param() params: ItineraryIdParamDto): Promise<BudgetSummaryView> {
    return this.publicItineraries.publicSummary(viewer, params.id);
  }
}
