import { Body, Controller, Delete, Get, Header, Headers, HttpCode, Param, Patch, Post, Put, Query, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse, ApiConflictResponse, ApiCookieAuth, ApiCreatedResponse, ApiForbiddenResponse, ApiHeader, ApiNoContentResponse, ApiNotFoundResponse,
  ApiOkResponse, ApiOperation, ApiParam, ApiTags, ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Actor, ActorParam, OptionalActorParam } from '../accounts/actor';
import { AuthGuard, OptionalAuthGuard } from '../accounts/auth.guard';
import { RequireRoles, RolesGuard } from '../accounts/roles.guard';
import {
  AvailabilityChangeDto, AvailabilityInputDto, AvailabilityResultView, CalendarPage, CalendarQueryDto, RoomDeleteDto, HotelDateQueryDto,
  HotelDetailQueryDto, HotelInputDto, HotelPage, HotelPatchDto, HotelPoliciesInputDto, HotelSearchQueryDto, HotelView, RoomInputDto, RoomPage,
  RoomPatchDto, RoomView,
} from './hotels.dto';
import { BookingListQueryDto, HotelBookingPage, PageQueryDto, ReviewPage } from './hotel-bookings.dto';
import { HotelReservationsService } from './hotel-reservations.service';
import { HotelReviewsService } from './hotel-reviews.service';
import { requireIdempotencyKey } from './hotel-idempotency';
import { HotelsService } from './hotels.service';
import { RoomsService } from './rooms.service';

const UNAUTHORIZED: string = 'AUTH_REQUIRED, ACCESS_EXPIRED or INVALID_SESSION';
const MODERATOR_FORBIDDEN: string = 'ORIGIN_REJECTED (mutations), PASSWORD_CHANGE_REQUIRED, ROLE_FORBIDDEN, or PROVIDER_FORBIDDEN for another hotel';
const IDEMPOTENCY_HEADER = { name: 'Idempotency-Key', required: true, description: '1-128 visible ASCII characters; the same key and input replay the original result, other input is 409' } as const;
const IDEMPOTENCY_CONFLICT: string = 'STATE_CONFLICT when this Idempotency-Key was already used for a different request';

/**
 * HTTP adapter for the hotel domain (HTL-01..06, 08..12, 15). It only validates transport input, picks the
 * actor and calls one owning operation; every business rule, including role and hotel scope, is enforced
 * again inside the services so non-HTTP callers get the same protection. Public reads have no guards.
 */
@ApiTags('hotels')
@Controller('hotels')
export class HotelsController {
  constructor(
    private readonly hotels: HotelsService,
    private readonly rooms: RoomsService,
    private readonly reservations: HotelReservationsService,
    private readonly reviews: HotelReviewsService,
  ) {}

  /** HTL-01: an administrator creates an unconfigured hotel profile. */
  @Post()
  @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['Administrator']) @ApiCookieAuth()
  @ApiOperation({ summary: 'HTL-01: create a hotel profile (administrator)' })
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiCreatedResponse({ type: HotelView })
  @ApiBadRequestResponse({ description: 'HTTP_400 with fieldErrors: invalid or unknown fields, a missing Idempotency-Key, an unknown city or a city without one valid time zone (cityId), or a city in another country (countryCode)' })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: 'ORIGIN_REJECTED, PASSWORD_CHANGE_REQUIRED or ROLE_FORBIDDEN' })
  @ApiConflictResponse({ description: IDEMPOTENCY_CONFLICT })
  createHotel(@Body() input: HotelInputDto, @Headers('idempotency-key') key: string | undefined, @ActorParam() actor: Actor): Promise<HotelView> {
    return this.hotels.createHotel(actor, input, requireIdempotencyKey(key), new Date());
  }

  /** HTL-11/12: public available-stay search. Declared before `:id` so "search" is not read as an id. */
  @Get('search')
  @ApiOperation({ summary: 'HTL-11/12: search hotels with enough free rooms for the whole stay; filter by price/rating and sort' })
  @ApiOkResponse({ type: HotelPage })
  @ApiBadRequestResponse({ description: 'HTTP_400, HOTEL_SEARCH_LOCATION_REQUIRED, HOTEL_STAY_DATES_INVALID, HOTEL_STAY_IN_PAST or HOTEL_SEARCH_PRICE_RANGE_INVALID' })
  searchHotels(@Query() query: HotelSearchQueryDto): Promise<HotelPage> {
    return this.hotels.searchHotels({
      cityId: query.cityId ?? null, countryCode: query.countryCode ?? null,
      stay: { startDate: query.checkInDate, endDate: query.checkOutDate }, guests: query.guests, rooms: query.rooms ?? 1,
      minNightlyPriceMinor: query.minNightlyPriceMinor ?? null, maxNightlyPriceMinor: query.maxNightlyPriceMinor ?? null,
      minRating: query.minRating ?? null, sort: query.sort ?? null, page: query.page ?? 1,
    }, new Date());
  }

  /** HTL-02: public hotel details; with stay dates it also reports the cheapest qualifying nightly price. */
  @Get(':id')
  @UseGuards(OptionalAuthGuard)
  @ApiUnauthorizedResponse({ description: 'Only when an access cookie is sent but is invalid or expired; no cookie reads as a guest' })
  @ApiParam({ name: 'id', description: 'Hotel id' })
  @ApiOperation({ summary: 'HTL-02: public hotel details, policies and rating; optional stay adds the cheapest qualifying nightly price' })
  @ApiOkResponse({ type: HotelView })
  @ApiBadRequestResponse({ description: 'HTTP_400, HOTEL_STAY_DATES_INVALID or HOTEL_STAY_IN_PAST' })
  @ApiNotFoundResponse({ description: 'HOTEL_NOT_FOUND (also for deactivated hotels, except for their assigned moderator)' })
  readHotel(@Param('id') hotelId: string, @Query() query: HotelDetailQueryDto, @OptionalActorParam() actor: Actor | null): Promise<HotelView> {
    if (query.checkInDate === undefined || query.checkOutDate === undefined) return this.hotels.getHotel(actor, hotelId);
    return this.hotels.getHotelForStay(actor, hotelId, {
      stay: { startDate: query.checkInDate, endDate: query.checkOutDate }, guests: query.guests ?? 1, rooms: query.rooms ?? 1,
    }, new Date());
  }

  /** HTL-01: the assigned moderator edits the hotel profile. */
  @Patch(':id')
  @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['HotelModerator']) @ApiCookieAuth()
  @ApiParam({ name: 'id', description: 'Hotel id' })
  @ApiOperation({ summary: 'HTL-01: edit the assigned hotel profile (hotel moderator)' })
  @ApiOkResponse({ type: HotelView })
  @ApiBadRequestResponse({ description: 'HTTP_400 with fieldErrors (invalid or null fields, an unknown or zoneless city, a city in another country) or HOTEL_PATCH_EMPTY' })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: MODERATOR_FORBIDDEN })
  @ApiNotFoundResponse({ description: 'HOTEL_NOT_FOUND' })
  @ApiConflictResponse({ description: 'HOTEL_REVISION_CONFLICT' })
  updateHotel(@Param('id') hotelId: string, @Body() patch: HotelPatchDto, @ActorParam() actor: Actor): Promise<HotelView> {
    return this.hotels.updateHotel(actor, hotelId, patch);
  }

  /** HTL-09/10: the assigned moderator sets check-in/out times and cancellation tiers. */
  @Put(':id/policies')
  @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['HotelModerator']) @ApiCookieAuth()
  @ApiParam({ name: 'id', description: 'Hotel id' })
  @ApiOperation({ summary: 'HTL-09/10: set check-in/out times and cancellation tiers (versioned)' })
  @ApiOkResponse({ type: HotelView })
  @ApiBadRequestResponse({ description: 'HTTP_400 with fieldErrors or HOTEL_TIER_THRESHOLD_DUPLICATE' })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: MODERATOR_FORBIDDEN })
  @ApiNotFoundResponse({ description: 'HOTEL_NOT_FOUND' })
  @ApiConflictResponse({ description: 'HOTEL_REVISION_CONFLICT, or STATE_CONFLICT when the stored city no longer resolves to one time zone' })
  setPolicies(@Param('id') hotelId: string, @Body() input: HotelPoliciesInputDto, @ActorParam() actor: Actor): Promise<HotelView> {
    return this.hotels.setPolicies(actor, hotelId, input);
  }

  /** HTL-08: the assigned moderator's room-by-date calendar. */
  @Get(':id/availability')
  @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['HotelModerator']) @ApiCookieAuth()
  @ApiParam({ name: 'id', description: 'Hotel id' })
  @ApiOperation({ summary: 'HTL-08: room status per date (Available, Booked with reference, Blocked, Held, Unavailable)' })
  @ApiOkResponse({ type: CalendarPage })
  @ApiBadRequestResponse({ description: 'HTTP_400 or HOTEL_CALENDAR_RANGE_INVALID' })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: MODERATOR_FORBIDDEN })
  @ApiNotFoundResponse({ description: 'HOTEL_NOT_FOUND' })
  readCalendar(@Param('id') hotelId: string, @Query() query: CalendarQueryDto, @ActorParam() actor: Actor): Promise<CalendarPage> {
    return this.rooms.readCalendar(actor, hotelId, { startDate: query.startDate, endDate: query.endDate }, query.page ?? 1, new Date());
  }

  /** HTL-22: reservations of the assigned hotel (guest, dates, status). */
  @Get(':id/reservations')
  @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['HotelModerator']) @ApiCookieAuth()
  @ApiParam({ name: 'id', description: 'Hotel id' })
  @ApiOperation({ summary: 'HTL-22: reservations of your assigned hotel by group, ten per page' })
  @ApiOkResponse({ type: HotelBookingPage })
  @ApiBadRequestResponse({ description: 'HTTP_400' })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: MODERATOR_FORBIDDEN })
  listReservations(@Param('id') hotelId: string, @Query() query: BookingListQueryDto, @ActorParam() actor: Actor): Promise<HotelBookingPage> {
    return this.reservations.listHotelReservations(actor, hotelId, query.group ?? null, query.page ?? 1, new Date());
  }

  /** HTL-24: public reviews of an active hotel, newest first. */
  @Get(':id/reviews')
  @ApiParam({ name: 'id', description: 'Hotel id' })
  @ApiOperation({ summary: 'HTL-24: visible reviews of a hotel, newest first, ten per page' })
  @ApiOkResponse({ type: ReviewPage })
  @ApiBadRequestResponse({ description: 'HTTP_400' })
  @ApiNotFoundResponse({ description: 'HOTEL_NOT_FOUND' })
  listReviews(@Param('id') hotelId: string, @Query() query: PageQueryDto): Promise<ReviewPage> {
    return this.reviews.listHotelReviews(hotelId, query.page ?? 1);
  }

  /** GEN-10: the current traveller's private hidden-review list, separate from the public list. */
  @Get(':id/reviews/mine-hidden')
  @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['RegisteredUser']) @ApiCookieAuth()
  @Header('Cache-Control', 'private, no-store')
  @ApiParam({ name: 'id', description: 'Hotel id' })
  @ApiOperation({ summary: 'GEN-10: read your own hidden hotel reviews, newest first, ten per page' })
  @ApiOkResponse({ type: ReviewPage })
  @ApiBadRequestResponse({ description: 'HTTP_400' })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: 'PASSWORD_CHANGE_REQUIRED or ROLE_FORBIDDEN' })
  @ApiNotFoundResponse({ description: 'HOTEL_NOT_FOUND' })
  listOwnHiddenReviews(@Param('id') hotelId: string, @Query() query: PageQueryDto, @ActorParam() actor: Actor): Promise<ReviewPage> {
    return this.reviews.listOwnHiddenHotelReviews(actor, hotelId, query.page ?? 1);
  }

  /** HTL-15: public list of rooms free for the whole searched stay. */
  @Get(':id/rooms/available')
  @ApiParam({ name: 'id', description: 'Hotel id' })
  @ApiOperation({ summary: 'HTL-15: rooms free for the whole stay, cheapest first, with stay totals' })
  @ApiOkResponse({ type: RoomPage })
  @ApiBadRequestResponse({ description: 'HTTP_400, HOTEL_STAY_DATES_INVALID, HOTEL_STAY_IN_PAST, or HOTEL_STAY_TOTAL_TOO_LARGE (a room total beyond the exact safe-integer cent range; search a shorter stay)' })
  @ApiNotFoundResponse({ description: 'HOTEL_NOT_FOUND' })
  listAvailableRooms(@Param('id') hotelId: string, @Query() query: HotelDateQueryDto): Promise<RoomPage> {
    return this.rooms.listAvailableRooms(hotelId, { startDate: query.checkInDate, endDate: query.checkOutDate }, query.page ?? 1, new Date());
  }

  /** HTL-03: the assigned moderator adds a room. */
  @Post(':id/rooms')
  @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['HotelModerator']) @ApiCookieAuth()
  @ApiParam({ name: 'id', description: 'Hotel id' })
  @ApiOperation({ summary: 'HTL-03: add a room with a number/name unique within the hotel' })
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiCreatedResponse({ type: RoomView })
  @ApiBadRequestResponse({ description: 'HTTP_400 with fieldErrors' })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: MODERATOR_FORBIDDEN })
  @ApiNotFoundResponse({ description: 'HOTEL_NOT_FOUND' })
  @ApiConflictResponse({ description: `HOTEL_ROOM_NUMBER_TAKEN, or ${IDEMPOTENCY_CONFLICT}` })
  createRoom(@Param('id') hotelId: string, @Body() input: RoomInputDto, @Headers('idempotency-key') key: string | undefined, @ActorParam() actor: Actor): Promise<RoomView> {
    return this.rooms.createRoom(actor, hotelId, input, requireIdempotencyKey(key));
  }

  /** HTL-05/06: the assigned moderator edits or (de)activates a room. */
  @Patch(':id/rooms/:roomId')
  @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['HotelModerator']) @ApiCookieAuth()
  @ApiParam({ name: 'id', description: 'Hotel id' }) @ApiParam({ name: 'roomId', description: 'Room id' })
  @ApiOperation({ summary: 'HTL-05/06: edit beds, occupancy, price or status; prices apply to new reservations only' })
  @ApiOkResponse({ type: RoomView })
  @ApiBadRequestResponse({ description: 'HTTP_400 with fieldErrors (invalid or null fields) or HOTEL_ROOM_PATCH_EMPTY' })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: MODERATOR_FORBIDDEN })
  @ApiNotFoundResponse({ description: 'HOTEL_ROOM_NOT_FOUND' })
  @ApiConflictResponse({ description: 'HOTEL_ROOM_NUMBER_TAKEN or HOTEL_ROOM_RESERVED (deactivation)' })
  updateRoom(@Param('id') hotelId: string, @Param('roomId') roomId: string, @Body() patch: RoomPatchDto, @ActorParam() actor: Actor): Promise<RoomView> {
    return this.rooms.updateRoom(actor, hotelId, roomId, patch, new Date());
  }

  /** HTL-06: the assigned moderator deletes a never-reserved room. */
  @Delete(':id/rooms/:roomId')
  @HttpCode(204)
  @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['HotelModerator']) @ApiCookieAuth()
  @ApiParam({ name: 'id', description: 'Hotel id' }) @ApiParam({ name: 'roomId', description: 'Room id' })
  @ApiOperation({ summary: 'HTL-06: delete a room that was never reserved (body must be {"confirmed": true})' })
  @ApiNoContentResponse()
  @ApiBadRequestResponse({ description: 'HTTP_400 when confirmed is not true' })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: MODERATOR_FORBIDDEN })
  @ApiNotFoundResponse({ description: 'HOTEL_ROOM_NOT_FOUND' })
  @ApiConflictResponse({ description: 'HOTEL_ROOM_HAS_RESERVATIONS' })
  deleteRoom(@Param('id') hotelId: string, @Param('roomId') roomId: string, @Body() _confirmation: RoomDeleteDto, @ActorParam() actor: Actor): Promise<void> {
    return this.rooms.deleteRoom(actor, hotelId, roomId);
  }

  /** HTL-04: the assigned moderator adds bookable date ranges to a room. */
  @Post(':id/rooms/:roomId/availability')
  @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['HotelModerator']) @ApiCookieAuth()
  @ApiParam({ name: 'id', description: 'Hotel id' }) @ApiParam({ name: 'roomId', description: 'Room id' })
  @ApiOperation({ summary: 'HTL-04: add non-overlapping bookable ranges [startDate, endDate)' })
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiCreatedResponse({ type: AvailabilityResultView })
  @ApiBadRequestResponse({ description: 'HTTP_400, HOTEL_DATE_RANGE_INVALID or HOTEL_AVAILABILITY_OVERLAP (within the request)' })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: MODERATOR_FORBIDDEN })
  @ApiNotFoundResponse({ description: 'HOTEL_ROOM_NOT_FOUND' })
  @ApiConflictResponse({ description: `HOTEL_AVAILABILITY_OVERLAP (with an existing range), or ${IDEMPOTENCY_CONFLICT}` })
  addAvailability(@Param('id') hotelId: string, @Param('roomId') roomId: string, @Body() input: AvailabilityInputDto, @Headers('idempotency-key') key: string | undefined, @ActorParam() actor: Actor): Promise<AvailabilityResultView> {
    return this.rooms.addAvailability(actor, hotelId, roomId, input.ranges, requireIdempotencyKey(key));
  }

  /** HTL-05/06: the assigned moderator replaces a room's bookable and blocked ranges. */
  @Patch(':id/rooms/:roomId/availability')
  @UseGuards(AuthGuard, RolesGuard) @RequireRoles(['HotelModerator']) @ApiCookieAuth()
  @ApiParam({ name: 'id', description: 'Hotel id' }) @ApiParam({ name: 'roomId', description: 'Room id' })
  @ApiOperation({ summary: 'HTL-05/06: replace bookable and blocked ranges atomically; confirmed dates stay, blocks avoid reservations' })
  @ApiOkResponse({ type: AvailabilityResultView })
  @ApiBadRequestResponse({ description: 'HTTP_400, HOTEL_DATE_RANGE_INVALID or HOTEL_AVAILABILITY_OVERLAP' })
  @ApiUnauthorizedResponse({ description: UNAUTHORIZED })
  @ApiForbiddenResponse({ description: MODERATOR_FORBIDDEN })
  @ApiNotFoundResponse({ description: 'HOTEL_ROOM_NOT_FOUND' })
  @ApiConflictResponse({ description: 'HOTEL_AVAILABILITY_CONFIRMED_REMOVAL or HOTEL_BLOCK_OVERLAPS_RESERVATION' })
  replaceAvailability(@Param('id') hotelId: string, @Param('roomId') roomId: string, @Body() change: AvailabilityChangeDto, @ActorParam() actor: Actor): Promise<AvailabilityResultView> {
    return this.rooms.replaceAvailability(actor, hotelId, roomId, change, new Date());
  }
}
