import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse, ApiConflictResponse, ApiCookieAuth, ApiCreatedResponse, ApiForbiddenResponse, ApiGoneResponse, ApiHeader, ApiNoContentResponse, ApiNotFoundResponse,
  ApiOkResponse, ApiOperation, ApiTags, ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { ErrorResponseDto } from '../payments/payments.dto';
import { ItineraryDto, ItineraryPageDto } from './itinerary-response.dto';
import { Actor, ActorParam } from '../accounts/actor';
import { AuthGuard } from '../accounts/auth.guard';
import { RequireRoles, RolesGuard } from '../accounts/roles.guard';
import { ConfirmedActionDto, CreateDayDto, CreateItineraryDto, ItineraryIdParamDto, ListItinerariesQueryDto, UpdateItineraryDto, ReorderDaysDto, ItineraryDayParamDto, UpdateDayDto } from './itineraries.dto';
import { CreateActivityDto } from './activities.dto';
import { ActivitiesService, type ActivityView } from './activities.service';
import { BudgetSummaryService, type BudgetSummaryView } from './budget-summary.service';
import { CreateBudgetDto, CreateTransportDto } from './expenses.dto';
import { BudgetsService, TransportCostsService, type BudgetView, type TransportView } from './expenses.service';
import { ItinerariesService } from './itineraries.service';
import { PublicItinerariesService } from './public-itineraries.service';
import { ItineraryFlightQueryDto, ItineraryHotelQueryDto } from './travel-search.dto';
import { FlightSearchResultDto } from '../flights/flight-search.dto';
import type { FlightSearchResultView } from '../flights/flight-search.service';
import { HotelPage } from '../hotels/hotels.dto';
import { TravelSearchService } from './travel-search.service';
import type { ChildPage } from './itinerary-access';
import type { DayView, ItineraryPageView, ItineraryView } from './itinerary-view';

@ApiTags('itineraries')
@ApiCookieAuth()
@UseGuards(AuthGuard, RolesGuard)
@RequireRoles(['RegisteredUser'])
@Controller('itineraries')
export class ItinerariesController {
  constructor(
    private readonly itineraries: ItinerariesService,
    private readonly activities: ActivitiesService,
    private readonly budgets: BudgetsService,
    private readonly transports: TransportCostsService,
    private readonly summaries: BudgetSummaryService,
    private readonly publicItineraries: PublicItinerariesService,
    private readonly travel: TravelSearchService,
  ) {}

  /** ITN-01: the guards establish identity and role only; the service enforces ownership and every business rule. */
  @Post()
  @ApiOperation({ summary: 'ITN-01: create an owner-private itinerary exactly once per Idempotency-Key' })
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: '1 to 128 characters. A repeat with identical input returns the same itinerary; changed input returns 409; a deleted itinerary returns 410.' })
  @ApiCreatedResponse({ description: 'The created itinerary, or the existing one for a repeated key with identical input' })
  create(@ActorParam() actor: Actor, @Headers('idempotency-key') idempotencyKey: string | undefined, @Body() input: CreateItineraryDto): Promise<ItineraryView> {
    return this.itineraries.create(actor, idempotencyKey ?? '', input);
  }

  @Get()
  @ApiOperation({ summary: 'ITN-03: list your own itineraries, most recently updated first, ten per page' })
  @ApiOkResponse({ description: 'A page of the caller\'s own itineraries' })
  list(@ActorParam() actor: Actor, @Query() query: ListItinerariesQueryDto): Promise<ItineraryPageView> {
    return this.itineraries.list(actor, query.page ?? 1);
  }

  @Get(':id')
  @ApiOperation({ summary: 'ITN-03: open one of your own itineraries; another user\'s itinerary returns 404' })
  @ApiOkResponse({ description: 'The itinerary with its derived day numbers and dates' })
  get(@ActorParam() actor: Actor, @Param() params: ItineraryIdParamDto): Promise<ItineraryView> {
    return this.itineraries.get(actor, params.id);
  }

  @Patch(':id')
  @ApiOperation({ summary: 'ITN-01/ITN-20: edit title, countries, start date or visibility; a used country cannot be removed' })
  @ApiOkResponse({ description: 'The updated itinerary; a hidden itinerary stays hidden' })
  update(@ActorParam() actor: Actor, @Param() params: ItineraryIdParamDto, @Body() input: UpdateItineraryDto): Promise<ItineraryView> {
    return this.itineraries.update(actor, params.id, input);
  }
  @Post(':id/days')
  @ApiOperation({ summary: 'ITN-05: add a day to your own itinerary exactly once per Idempotency-Key' })
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: '1 to 128 characters. A repeat with identical input returns the same day; different input answers 409.' })
  @ApiCreatedResponse({ description: 'The new day, or the existing one for a repeated key with identical input' })
  addDay(@ActorParam() actor: Actor, @Param() params: ItineraryIdParamDto, @Headers('idempotency-key') idempotencyKey: string | undefined, @Body() input: CreateDayDto): Promise<DayView> {
    return this.itineraries.addDay(actor, params.id, idempotencyKey ?? '', input);
  }

    @Patch(':id/days/reorder')
  @ApiOperation({ summary: 'ITN-08: reorder days by listing every current day ID exactly once; numbers and dates are derived' })
  @ApiOkResponse({ description: 'The itinerary with its days in the new order' })
  reorderDays(@ActorParam() actor: Actor, @Param() params: ItineraryIdParamDto, @Body() input: ReorderDaysDto): Promise<ItineraryView> {
    return this.itineraries.reorderDays(actor, params.id, input);
  }
    @Patch(':id/days/:dayId')
  @ApiOperation({ summary: 'ITN-05: edit the city or notes of one day; the city must belong to a selected country' })
  @ApiOkResponse({ description: 'The updated day with its derived position and date' })
  updateDay(@ActorParam() actor: Actor, @Param() params: ItineraryDayParamDto, @Body() input: UpdateDayDto): Promise<DayView> {
    return this.itineraries.updateDay(actor, params.id, params.dayId, input);
  }
  @Post(':id/days/:dayId/activities')
  @ApiOperation({ summary: 'ITN-10: add an activity to a day of your own itinerary exactly once per Idempotency-Key' })
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: '1 to 128 characters. A repeat with identical input returns the same activity; different input answers 409; a deleted activity answers 410.' })
  @ApiCreatedResponse({ description: 'The new activity, or the existing one for a repeated key with identical input' })
  addActivity(@ActorParam() actor: Actor, @Param() params: ItineraryDayParamDto, @Headers('idempotency-key') idempotencyKey: string | undefined, @Body() input: CreateActivityDto): Promise<ActivityView> {
    return this.activities.add(actor, params.id, params.dayId, idempotencyKey ?? '', input);
  }

  @Get(':id/days/:dayId/activities')
  @ApiOperation({ summary: 'ITN-10: list the activities of one day of your own itinerary, ten per page' })
  @ApiOkResponse({ description: 'A page of the day\'s activities, oldest first' })
  listActivities(@ActorParam() actor: Actor, @Param() params: ItineraryDayParamDto, @Query() query: ListItinerariesQueryDto): Promise<ChildPage<ActivityView>> {
    return this.activities.list(actor, params.id, params.dayId, query.page ?? 1);
  }

  @Post(':id/days/:dayId/budgets')
  @ApiOperation({ summary: 'ITN-14: add a nonnegative budget entry in a supported currency to a day, exactly once per Idempotency-Key' })
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: '1 to 128 characters. A repeat with identical input returns the same entry; different input answers 409; a deleted entry answers 410.' })
  @ApiCreatedResponse({ description: 'The new budget entry, or the existing one for a repeated key with identical input' })
  addBudget(@ActorParam() actor: Actor, @Param() params: ItineraryDayParamDto, @Headers('idempotency-key') idempotencyKey: string | undefined, @Body() input: CreateBudgetDto): Promise<BudgetView> {
    return this.budgets.add(actor, params.id, params.dayId, idempotencyKey ?? '', input);
  }

  @Get(':id/days/:dayId/budgets')
  @ApiOperation({ summary: 'ITN-14: list the budget entries of one day of your own itinerary, ten per page' })
  @ApiOkResponse({ description: 'A page of the day\'s budget entries, oldest first' })
  listBudgets(@ActorParam() actor: Actor, @Param() params: ItineraryDayParamDto, @Query() query: ListItinerariesQueryDto): Promise<ChildPage<BudgetView>> {
    return this.budgets.list(actor, params.id, params.dayId, query.page ?? 1);
  }

  @Post(':id/transport-costs')
  @ApiOperation({ summary: 'ITN-16: add an intercity transport cost to a day of your own itinerary, exactly once per Idempotency-Key' })
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: '1 to 128 characters. A repeat with identical input returns the same cost; different input answers 409; a deleted cost answers 410.' })
  @ApiCreatedResponse({ description: 'The new transport cost, or the existing one for a repeated key with identical input' })
  addTransport(@ActorParam() actor: Actor, @Param() params: ItineraryIdParamDto, @Headers('idempotency-key') idempotencyKey: string | undefined, @Body() input: CreateTransportDto): Promise<TransportView> {
    return this.transports.add(actor, params.id, idempotencyKey ?? '', input);
  }

  @Get(':id/transport-costs')
  @ApiOperation({ summary: 'ITN-16: list the transport costs of your own itinerary, ten per page' })
  @ApiOkResponse({ description: 'A page of the itinerary\'s transport costs, oldest first' })
  listTransports(@ActorParam() actor: Actor, @Param() params: ItineraryIdParamDto, @Query() query: ListItinerariesQueryDto): Promise<ChildPage<TransportView>> {
    return this.transports.list(actor, params.id, query.page ?? 1);
  }

  @Get(':id/hotels')
  @ApiOperation({ summary: 'ITN-25: hotels for a city group of your itinerary (check-in its first day, check-out the day after its last day)' })
  @ApiOkResponse({ type: HotelPage, description: 'The Hotels search page (HTL-11) for the derived city and dates, unchanged' })
  @ApiBadRequestResponse({ type: ErrorResponseDto, description: 'HTTP_400 with fieldErrors: invalid query, groupFirstDayId unknownDay or notGroupStart, or a stay the Hotels search rejects' })
  @ApiUnauthorizedResponse({ type: ErrorResponseDto, description: 'AUTH_REQUIRED / INVALID_SESSION / ACCESS_EXPIRED / SESSION_EXPIRED' })
  @ApiForbiddenResponse({ type: ErrorResponseDto, description: 'ROLE_FORBIDDEN (not an active registered traveller), ACCOUNT_SUSPENDED or PASSWORD_CHANGE_REQUIRED' })
  @ApiNotFoundResponse({ type: ErrorResponseDto, description: 'NOT_FOUND: not your itinerary' })
  hotels(@ActorParam() actor: Actor, @Param() params: ItineraryIdParamDto, @Query() query: ItineraryHotelQueryDto): Promise<HotelPage> {
    return this.travel.hotelsForGroup(actor, params.id, query);
  }

  @Get(':id/flights')
  @ApiOperation({ summary: 'ITN-26: one-way or round-trip flights from your origin airport to the city of the first day' })
  @ApiOkResponse({ type: FlightSearchResultDto, description: 'The Flights search result (FLT-11/12) for the derived airports and dates, unchanged; return is null for a one-way trip' })
  @ApiBadRequestResponse({ type: ErrorResponseDto, description: 'HTTP_400 with fieldErrors for invalid query, unknownAirport, oneWayReturn or returnBeforeOutbound. SAME_AIRPORTS if the origin is the only airport in the city. Flights may also reject invalid dates.' })
  @ApiUnauthorizedResponse({ type: ErrorResponseDto, description: 'AUTH_REQUIRED / INVALID_SESSION / ACCESS_EXPIRED / SESSION_EXPIRED' })
  @ApiForbiddenResponse({ type: ErrorResponseDto, description: 'ROLE_FORBIDDEN (not an active registered traveller), ACCOUNT_SUSPENDED or PASSWORD_CHANGE_REQUIRED' })
  @ApiNotFoundResponse({ type: ErrorResponseDto, description: 'NOT_FOUND: not your itinerary' })
  @ApiConflictResponse({ type: ErrorResponseDto, description: 'STATE_CONFLICT: the itinerary has no days, or its first-day city has no reference airport' })
  flights(@ActorParam() actor: Actor, @Param() params: ItineraryIdParamDto, @Query() query: ItineraryFlightQueryDto): Promise<FlightSearchResultView> {
    return this.travel.flightsToStart(actor, params.id, query);
  }

  @Post(':id/clone')
  @ApiOperation({ summary: 'ITN-21: clone a public itinerary into a new private itinerary, exactly once per Idempotency-Key' })
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: '1 to 128 characters. A repeat for the same source returns the same clone; another source answers 409; a deleted clone answers 410.' })
  @ApiCreatedResponse({ type: ItineraryDto, description: 'The private clone with independent days and children, crediting the root creator and the immediate source' })
  @ApiBadRequestResponse({ type: ErrorResponseDto, description: 'HTTP_400 with fieldErrors: invalid ID or missing/invalid Idempotency-Key' })
  @ApiUnauthorizedResponse({ type: ErrorResponseDto, description: 'AUTH_REQUIRED / INVALID_SESSION / ACCESS_EXPIRED / SESSION_EXPIRED' })
  @ApiForbiddenResponse({ type: ErrorResponseDto, description: 'ROLE_FORBIDDEN (not an active registered traveller), ACCOUNT_SUSPENDED, PASSWORD_CHANGE_REQUIRED, or ORIGIN_REJECTED without a trusted Origin' })
  @ApiNotFoundResponse({ type: ErrorResponseDto, description: 'NOT_FOUND: the source is missing, private, hidden or by a deactivated author' })
  @ApiConflictResponse({ type: ErrorResponseDto, description: 'STATE_CONFLICT: the key was used for another source or with changed input, the source changed during the copy, or (partial, until SHR-MEDIA) the source has activities with images' })
  @ApiGoneResponse({ type: ErrorResponseDto, description: 'GONE: the clone this key created has since been deleted; nothing is created' })
  clone(@ActorParam() actor: Actor, @Param() params: ItineraryIdParamDto, @Headers('idempotency-key') idempotencyKey: string | undefined): Promise<ItineraryView> {
    return this.publicItineraries.clone(actor, params.id, idempotencyKey ?? '');
  }

  @Get(':id/clones')
  @ApiOperation({ summary: 'ITN-21: your own clones of an itinerary (immediate source), ten per page' })
  @ApiOkResponse({ type: ItineraryPageDto, description: 'A page of the caller\'s own clones; other users\' clones are never listed' })
  @ApiBadRequestResponse({ type: ErrorResponseDto, description: 'HTTP_400 with fieldErrors: invalid ID or page' })
  @ApiUnauthorizedResponse({ type: ErrorResponseDto, description: 'AUTH_REQUIRED / INVALID_SESSION / ACCESS_EXPIRED / SESSION_EXPIRED' })
  @ApiForbiddenResponse({ type: ErrorResponseDto, description: 'ROLE_FORBIDDEN (not an active registered traveller), ACCOUNT_SUSPENDED or PASSWORD_CHANGE_REQUIRED' })
  clones(@ActorParam() actor: Actor, @Param() params: ItineraryIdParamDto, @Query() query: ListItinerariesQueryDto): Promise<ItineraryPageView> {
    return this.publicItineraries.clones(actor, params.id, query.page ?? 1);
  }

  @Get(':id/budget-summary')
  @ApiOperation({ summary: 'ITN-09/ITN-14: total budget in your preferred currency by category, day and consecutive-city group' })
  @ApiOkResponse({ description: 'Every budget entry, activity cost and transport cost counted once, converted with the newest complete stored rates' })
  budgetSummary(@ActorParam() actor: Actor, @Param() params: ItineraryIdParamDto): Promise<BudgetSummaryView> {
    return this.summaries.summary(actor, params.id);
  }

  @Delete(':id/days/:dayId')
  @HttpCode(200)
  @ApiOperation({ summary: 'ITN-07: delete a day and its activities, budget entries and transport costs after explicit confirmation' })
  @ApiOkResponse({ description: 'The updated itinerary; the remaining days are renumbered and re-dated' })
  deleteDay(@ActorParam() actor: Actor, @Param() params: ItineraryDayParamDto, @Body() confirmation: ConfirmedActionDto): Promise<ItineraryView> {
    return this.itineraries.deleteDay(actor, params.id, params.dayId, confirmation);
  }

  @Delete(':id')
  @HttpCode(204)
  @ApiOperation({ summary: 'ITN-01: delete your own itinerary and its children after explicit confirmation' })
  @ApiNoContentResponse({ description: 'Deleted; clones already made by other users are unaffected' })
  async remove(@ActorParam() actor: Actor, @Param() params: ItineraryIdParamDto, @Body() confirmation: ConfirmedActionDto): Promise<void> {
    await this.itineraries.remove(actor, params.id, confirmation);
  }
}
