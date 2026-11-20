import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query, StreamableFile, UseGuards } from '@nestjs/common';
import { ApiBadRequestResponse, ApiConflictResponse, ApiCookieAuth, ApiCreatedResponse, ApiForbiddenResponse, ApiHeader, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiProduces, ApiServiceUnavailableResponse, ApiTags, ApiUnauthorizedResponse } from '@nestjs/swagger';
import { Actor, ActorParam } from '../accounts/actor';
import { AuthGuard } from '../accounts/auth.guard';
import { RequireRoles, RolesGuard } from '../accounts/roles.guard';
import { CabinInputDto, CabinPatchDto, FlightCreateDto, FlightPatchDto, FlightResponseDto } from './flight-catalog.dto';
import { FlightConfirmedActionDto, ProviderBookingQueryDto } from './flight-booking.dto';
import { FlightBookingReadsService } from './flight-booking-reads.service';
import { FlightBookingPageDto } from './flight-booking-views.dto';
import type { BookingPageView } from './flight-booking.presenter';
import { FlightLifecycleService } from './flight-lifecycle.service';
import { FlightSearchQueryDto, FlightSearchResultDto } from './flight-search.dto';
import { FlightSearchResultView, FlightSearchService } from './flight-search.service';
import type { FlightView } from './flight-views';
import { requireIdempotencyKey } from './flight-request-keys';
import { systemFlightClock } from './flight-clock';
import { FlightsService } from './flights.service';
import { OptionalActorGuard, OptionalActorParam } from './optional-actor.guard';

@ApiTags('flights')
@Controller('flights')
export class FlightsController {
  constructor(private readonly flights: FlightsService, private readonly searches: FlightSearchService, private readonly reads: FlightBookingReadsService, private readonly lifecycle: FlightLifecycleService) {}

  @Get('search')
  @ApiOperation({ summary: 'FLT-11/12/15: search one-way or round-trip flights by departure-local date, passengers, cabin, inclusive adult-fare range and sort' })
  @ApiOkResponse({ type: FlightSearchResultDto }) @ApiBadRequestResponse({ description: 'Invalid fields, unknown airports, return before departure or min > max' })
  search(@Query() query: FlightSearchQueryDto): Promise<FlightSearchResultView> {
    return this.searches.search({
      departureAirportCodes: [query.departureAirportCode.trim()], arrivalAirportCodes: [query.arrivalAirportCode.trim()],
      departureDate: query.departureDate, returnDate: query.returnDate ?? null, passengerCount: query.passengerCount,
      cabinClass: query.cabinClass ?? null, minPriceUsdMinor: query.minPriceUsdMinor ?? null, maxPriceUsdMinor: query.maxPriceUsdMinor ?? null,
      sort: query.sort ?? 'DepartureAsc', page: query.page ?? 1,
    }, new Date());
  }

  @Get(':id') @UseGuards(OptionalActorGuard)
  @ApiOperation({ summary: 'FLT-17: flight details; public for bookable flights, any state for the assigned airline moderator' })
  @ApiOkResponse({ type: FlightResponseDto }) @ApiNotFoundResponse() @ApiUnauthorizedResponse({ description: 'A session cookie was sent but is no longer valid' })
  read(@OptionalActorParam() actor: Actor | null, @Param('id') id: string): Promise<FlightView> { return this.searches.readDetail(actor, id, new Date()); }

  @Post() @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['AirlineModerator']) @ApiCookieAuth()
  @ApiOperation({ summary: 'FLT-03: assigned airline moderator schedules a flight using airport-local times' })
  @ApiCreatedResponse({ type: FlightResponseDto }) @ApiBadRequestResponse() @ApiForbiddenResponse() @ApiConflictResponse({ description: 'Duplicate flight or deactivated airline' })
  create(@ActorParam() actor: Actor, @Body() input: FlightCreateDto, @Headers('idempotency-key') requestKey: string | undefined): Promise<FlightView> { return this.flights.createFlight(actor, input, requireIdempotencyKey(requestKey), systemFlightClock); }

  @Patch(':id') @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['AirlineModerator']) @ApiCookieAuth()
  @ApiOperation({ summary: 'FLT-05: edit times or airports of an own Scheduled flight; airports lock once any booking exists' })
  @ApiOkResponse({ type: FlightResponseDto }) @ApiBadRequestResponse() @ApiForbiddenResponse() @ApiNotFoundResponse() @ApiConflictResponse({ description: 'Airports locked, incompatible with an existing booking, duplicate or concurrent edit' })
  @ApiServiceUnavailableResponse({ description: 'A time change for Confirmed bookings needs notifications, which are not available yet' })
  updateSchedule(@ActorParam() actor: Actor, @Param('id') id: string, @Body() input: FlightPatchDto): Promise<FlightView> { return this.flights.updateSchedule(actor, id, input, new Date()); }

  @Get(':id/bookings') @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['AirlineModerator']) @ApiCookieAuth()
  @ApiOperation({ summary: 'FLT-29: bookings of an own flight (Confirmed or Cancelled), page of 10; passport numbers masked' })
  @ApiOkResponse({ type: FlightBookingPageDto }) @ApiBadRequestResponse() @ApiForbiddenResponse() @ApiNotFoundResponse()
  bookings(@ActorParam() actor: Actor, @Param('id') id: string, @Query() query: ProviderBookingQueryDto): Promise<BookingPageView> {
    return this.reads.providerBookings(actor, id, query.status ?? null, query.page ?? 1, new Date());
  }

  @Get(':id/passengers/export') @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['AirlineModerator']) @ApiCookieAuth()
  @ApiOperation({ summary: 'FLT-29: passenger list of an own flight as CSV' })
  @ApiProduces('text/csv') @ApiOkResponse({ description: 'CSV' }) @ApiForbiddenResponse() @ApiNotFoundResponse()
  async exportPassengers(@ActorParam() actor: Actor, @Param('id') id: string): Promise<StreamableFile> {
    const csv: string = await this.reads.passengerCsv(actor, id);
    return new StreamableFile(Buffer.from(csv, 'utf8'), { type: 'text/csv; charset=utf-8', disposition: `attachment; filename="passengers-${id}.csv"` });
  }

  @Post(':id/cancel') @HttpCode(200) @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['AirlineModerator']) @ApiCookieAuth()
  @ApiOperation({ summary: 'FLT-06: cancel an own Scheduled flight; it is hidden at once and pending holds release their seats' })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOkResponse({ type: FlightResponseDto }) @ApiBadRequestResponse() @ApiForbiddenResponse() @ApiNotFoundResponse() @ApiConflictResponse({ description: 'Not Scheduled or already departed' })
  @ApiServiceUnavailableResponse({ description: 'Flights with Confirmed bookings need refunds and notifications, which are not available yet' })
  cancelFlight(@ActorParam() actor: Actor, @Param('id') id: string, @Body() _input: FlightConfirmedActionDto, @Headers('idempotency-key') requestKey: string | undefined): Promise<FlightView> {
    return this.lifecycle.cancelFlight(actor, id, requestKey ?? '', new Date());
  }

  @Post(':id/cabins') @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['AirlineModerator']) @ApiCookieAuth()
  @ApiOperation({ summary: 'FLT-04: add a cabin class (Economy, PremiumEconomy, Business, First) to a flight' })
  @ApiCreatedResponse({ type: FlightResponseDto }) @ApiBadRequestResponse() @ApiForbiddenResponse() @ApiNotFoundResponse() @ApiConflictResponse()
  addCabin(@ActorParam() actor: Actor, @Param('id') id: string, @Body() input: CabinInputDto, @Headers('idempotency-key') requestKey: string | undefined): Promise<FlightView> { return this.flights.addCabin(actor, id, input, requireIdempotencyKey(requestKey)); }

  @Patch(':id/cabins/:cabinClass') @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['AirlineModerator']) @ApiCookieAuth()
  @ApiOperation({ summary: 'FLT-04/05: edit capacity, fare or baggage terms of a cabin (cabinId is the cabin class)' })
  @ApiOkResponse({ type: FlightResponseDto }) @ApiBadRequestResponse() @ApiForbiddenResponse() @ApiNotFoundResponse() @ApiConflictResponse()
  updateCabin(@ActorParam() actor: Actor, @Param('id') id: string, @Param('cabinClass') cabinClass: string, @Body() input: CabinPatchDto): Promise<FlightView> { return this.flights.updateCabin(actor, id, cabinClass, input); }
}