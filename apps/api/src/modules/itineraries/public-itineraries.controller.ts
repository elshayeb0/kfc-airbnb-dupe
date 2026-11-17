import { Controller, Get, Param, Query, UseGuards } from '@nestjs/common';
import { ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { Actor } from '../accounts/actor';
import type { ActivityView } from './activities.service';
import type { BudgetSummaryView } from './budget-summary.service';
import { ItineraryDayParamDto, ItineraryIdParamDto, ListItinerariesQueryDto } from './itineraries.dto';
import type { ChildPage } from './itinerary-access';
import type { ItineraryPageView, ItineraryView } from './itinerary-view';
import { OptionalActorGuard, OptionalActorParam } from './optional-actor';
import { PublicSearchQueryDto } from './public-itineraries.dto';
import { PublicItinerariesService } from './public-itineraries.service';

/** ITN-20/21: read-only public itinerary routes, open to guests and registered users alike. */
@ApiTags('itineraries')
@UseGuards(OptionalActorGuard)
@Controller('itineraries/public')
export class PublicItinerariesController {
  constructor(private readonly publicItineraries: PublicItinerariesService) {}

  @Get('search')
  @ApiOperation({ summary: 'ITN-21: search public itineraries by keyword, duration, country or city, ten per page' })
  @ApiOkResponse({ description: 'Public, visible itineraries of active authors, most recently updated first' })
  search(@Query() query: PublicSearchQueryDto): Promise<ItineraryPageView> {
    return this.publicItineraries.search(query);
  }

  @Get(':id')
  @ApiOperation({ summary: 'ITN-21: view a public itinerary read-only, with its author and days' })
  @ApiOkResponse({ description: 'The public itinerary' })
  @ApiNotFoundResponse({ description: 'Missing, private, hidden or by a deactivated author' })
  detail(@Param() params: ItineraryIdParamDto): Promise<ItineraryView> {
    return this.publicItineraries.detail(params.id);
  }

  @Get(':id/days/:dayId/activities')
  @ApiOperation({ summary: 'ITN-21: the activities of one day of a public itinerary, ten per page' })
  @ApiOkResponse({ description: 'A page of the day\'s activities, oldest first' })
  activities(@Param() params: ItineraryDayParamDto, @Query() query: ListItinerariesQueryDto): Promise<ChildPage<ActivityView>> {
    return this.publicItineraries.publicActivities(params.id, params.dayId, query.page ?? 1);
  }

  @Get(':id/budget-summary')
  @ApiOperation({ summary: 'ITN-21: the budget of a public itinerary in the signed-in viewer\'s preferred currency, or USD for guests' })
  @ApiOkResponse({ description: 'Every entry counted once by category, day and city group, converted half-up with the newest complete rates' })
  budgetSummary(@OptionalActorParam() viewer: Actor | null, @Param() params: ItineraryIdParamDto): Promise<BudgetSummaryView> {
    return this.publicItineraries.publicSummary(viewer, params.id);
  }
}
