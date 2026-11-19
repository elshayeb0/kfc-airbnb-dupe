import { Body, Controller, Get, Headers, Param, Patch, Post, Put, UseGuards } from '@nestjs/common';
import { ApiBadRequestResponse, ApiConflictResponse, ApiCookieAuth, ApiCreatedResponse, ApiForbiddenResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Actor, ActorParam } from '../accounts/actor';
import { AuthGuard } from '../accounts/auth.guard';
import { RequireRoles, RolesGuard } from '../accounts/roles.guard';
import { AirlinesService, AirlineView } from './airlines.service';
import { requireIdempotencyKey } from './flight-request-keys';
import { OptionalActorGuard, OptionalActorParam } from './optional-actor.guard';
import { AirlineInputDto, AirlinePatchDto, AirlineResponseDto, BaggagePolicyInputDto, CancellationPolicyInputDto } from './flights.dto';

@ApiTags('airlines')
@Controller('airlines')
export class AirlinesController {
  constructor(private readonly airlines: AirlinesService) {}

  @Post() @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['Administrator']) @ApiCookieAuth()
  @ApiOperation({ summary: 'FLT-01: administrator creates an airline profile; policies start unconfigured' })
  @ApiCreatedResponse({ type: AirlineResponseDto }) @ApiBadRequestResponse() @ApiForbiddenResponse() @ApiConflictResponse({ description: 'Airline code already exists' })
  create(@ActorParam() actor: Actor, @Body() input: AirlineInputDto, @Headers('idempotency-key') requestKey: string | undefined): Promise<AirlineView> { return this.airlines.create(actor, input, requireIdempotencyKey(requestKey)); }

  @Get(':id') @UseGuards(OptionalActorGuard)
  @ApiOperation({ summary: 'FLT-01: public airline profile (Active only); the assigned moderator also sees an inactive or unconfigured own profile' })
  @ApiOkResponse({ type: AirlineResponseDto }) @ApiNotFoundResponse()
  read(@OptionalActorParam() actor: Actor | null, @Param('id') id: string): Promise<AirlineView> { return this.airlines.read(actor, id); }

  @Patch(':id') @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['AirlineModerator']) @ApiCookieAuth()
  @ApiOperation({ summary: 'FLT-01: assigned airline moderator edits the airline profile' })
  @ApiOkResponse({ type: AirlineResponseDto }) @ApiBadRequestResponse() @ApiForbiddenResponse() @ApiNotFoundResponse() @ApiConflictResponse()
  update(@ActorParam() actor: Actor, @Param('id') id: string, @Body() input: AirlinePatchDto): Promise<AirlineView> { return this.airlines.updateProfile(actor, id, input); }

  @Put(':id/baggage-policy') @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['AirlineModerator']) @ApiCookieAuth()
  @ApiOperation({ summary: 'FLT-04/08: assigned moderator sets the extra-baggage policy (server-versioned)' })
  @ApiOkResponse({ type: AirlineResponseDto }) @ApiBadRequestResponse() @ApiForbiddenResponse() @ApiNotFoundResponse() @ApiConflictResponse()
  setBaggage(@ActorParam() actor: Actor, @Param('id') id: string, @Body() input: BaggagePolicyInputDto): Promise<AirlineView> { return this.airlines.setBaggagePolicy(actor, id, input); }

  @Put(':id/cancellation-policy') @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['AirlineModerator']) @ApiCookieAuth()
  @ApiOperation({ summary: 'FLT-09: assigned moderator sets cancellation tiers (unique thresholds, server-versioned)' })
  @ApiOkResponse({ type: AirlineResponseDto }) @ApiBadRequestResponse() @ApiForbiddenResponse() @ApiNotFoundResponse() @ApiConflictResponse()
  setCancellation(@ActorParam() actor: Actor, @Param('id') id: string, @Body() input: CancellationPolicyInputDto): Promise<AirlineView> { return this.airlines.setCancellationPolicy(actor, id, input); }
}