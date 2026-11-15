import { Body, Controller, Get, Headers, Param, Post, Query, UseGuards } from '@nestjs/common';
import { ApiCookieAuth, ApiCreatedResponse, ApiHeader, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Actor, ActorParam } from '../accounts/actor';
import { AuthGuard } from '../accounts/auth.guard';
import { RequireRoles, RolesGuard } from '../accounts/roles.guard';
import { CreateItineraryDto, ItineraryIdParamDto, ListItinerariesQueryDto } from './itineraries.dto';
import { ItinerariesService } from './itineraries.service';
import type { ItineraryPageView, ItineraryView } from './itinerary-view';

@ApiTags('itineraries')
@ApiCookieAuth()
@UseGuards(AuthGuard, RolesGuard)
@RequireRoles(['RegisteredUser'])
@Controller('itineraries')
export class ItinerariesController {
  constructor(private readonly itineraries: ItinerariesService) {}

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
}