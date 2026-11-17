import { Body, Controller, Param, Patch, Post, UseGuards } from '@nestjs/common';
import { ApiBadRequestResponse, ApiConflictResponse, ApiCookieAuth, ApiCreatedResponse, ApiForbiddenResponse, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Actor, ActorParam } from '../accounts/actor';
import { AuthGuard } from '../accounts/auth.guard';
import { RequireRoles, RolesGuard } from '../accounts/roles.guard';
import { CabinInputDto, CabinPatchDto, FlightCreateDto, FlightResponseDto } from './flight-catalog.dto';
import { FlightsService, FlightView } from './flights.service';

@ApiTags('flights')
@Controller('flights')
export class FlightsController {
  constructor(private readonly flights: FlightsService) {}

  @Post() @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['AirlineModerator']) @ApiCookieAuth()
  @ApiOperation({ summary: 'FLT-03: assigned airline moderator schedules a flight using airport-local times' })
  @ApiCreatedResponse({ type: FlightResponseDto }) @ApiBadRequestResponse() @ApiForbiddenResponse() @ApiConflictResponse({ description: 'Duplicate flight or deactivated airline' })
  create(@ActorParam() actor: Actor, @Body() input: FlightCreateDto): Promise<FlightView> { return this.flights.createFlight(actor, input); }

  @Post(':id/cabins') @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['AirlineModerator']) @ApiCookieAuth()
  @ApiOperation({ summary: 'FLT-04: add a cabin class (Economy, PremiumEconomy, Business, First) to a flight' })
  @ApiCreatedResponse({ type: FlightResponseDto }) @ApiBadRequestResponse() @ApiForbiddenResponse() @ApiNotFoundResponse() @ApiConflictResponse()
  addCabin(@ActorParam() actor: Actor, @Param('id') id: string, @Body() input: CabinInputDto): Promise<FlightView> { return this.flights.addCabin(actor, id, input); }

  @Patch(':id/cabins/:cabinClass') @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['AirlineModerator']) @ApiCookieAuth()
  @ApiOperation({ summary: 'FLT-04/05: edit capacity, fare or baggage terms of a cabin (cabinId is the cabin class)' })
  @ApiOkResponse({ type: FlightResponseDto }) @ApiBadRequestResponse() @ApiForbiddenResponse() @ApiNotFoundResponse() @ApiConflictResponse()
  updateCabin(@ActorParam() actor: Actor, @Param('id') id: string, @Param('cabinClass') cabinClass: string, @Body() input: CabinPatchDto): Promise<FlightView> { return this.flights.updateCabin(actor, id, cabinClass, input); }
}