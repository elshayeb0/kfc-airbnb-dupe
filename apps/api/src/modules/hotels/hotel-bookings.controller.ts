import { BadRequestException, Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Query, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse, ApiConflictResponse, ApiCookieAuth, ApiCreatedResponse, ApiForbiddenResponse, ApiHeader, ApiNoContentResponse, ApiNotFoundResponse,
  ApiOkResponse, ApiOperation, ApiParam, ApiServiceUnavailableResponse, ApiTags, ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Actor, ActorParam } from '../accounts/actor';
import { AuthGuard } from '../accounts/auth.guard';
import { RequireRoles, RolesGuard } from '../accounts/roles.guard';
import {
  BookingListQueryDto, HotelCancellationConfirmDto, CancellationQuoteView, HotelBookingPage, HotelBookingView, HotelHoldDto, HotelPreviewView, HotelSelectionDto, ReviewDeleteDto,
  ReplyInputDto, ReviewInputDto, ReviewPatchDto, ReviewView,
} from './hotel-bookings.dto';
import { systemHotelClock } from './hotel-clock';
import { HotelBookingsService } from './hotel-bookings.service';
import { HotelReservationsService } from './hotel-reservations.service';
import { HotelReviewsService } from './hotel-reviews.service';

const UNAUTHORIZED: string = 'AUTH_REQUIRED, ACCESS_EXPIRED or INVALID_SESSION';
const FORBIDDEN: string = 'ORIGIN_REJECTED (mutations), PASSWORD_CHANGE_REQUIRED or ROLE_FORBIDDEN';
const VISIBLE_ASCII_KEY: RegExp = /^[\x21-\x7E]{1,128}$/;
const IDEMPOTENCY_HEADER = { name: 'Idempotency-Key', required: true, description: '1-128 visible ASCII characters; reuse it when retrying the same request' } as const;

/** Catalog `IdempotencyHeader`: 1-128 visible ASCII characters. */
function requireIdempotencyKey(value: string | undefined): string {
  if (value !== undefined && VISIBLE_ASCII_KEY.test(value)) return value;
  const message: string = 'Idempotency-Key header must contain 1-128 visible ASCII characters';
  throw new BadRequestException({ message: [message], fieldErrors: [{ field: 'Idempotency-Key', code: 'idempotencyKey', message }] });
}

/**
 * HTTP adapter for hotel reservations (HTL-16/18/20/21/23). Every route needs a session; roles are per route.
 * Every rule, including the role and ownership checks, is enforced again in the services.
 */
@ApiTags('hotel-bookings')
@ApiCookieAuth()
@UseGuards(AuthGuard, RolesGuard)
@ApiUnauthorizedResponse({ description: UNAUTHORIZED })
@ApiForbiddenResponse({ description: FORBIDDEN })
@Controller('hotel-bookings')
export class HotelBookingsController {
  constructor(
    private readonly bookings: HotelBookingsService,
    private readonly reservations: HotelReservationsService,
    private readonly reviews: HotelReviewsService,
  ) {}

  /** HTL-20: the traveller's own reservations by group. */
  @Get()
  @RequireRoles(['RegisteredUser'])
  @ApiOperation({ summary: 'HTL-20: your hotel reservations (Upcoming, Past, Cancelled, PendingPayment, Expired), ten per page' })
  @ApiOkResponse({ type: HotelBookingPage })
  @ApiBadRequestResponse({ description: 'HTTP_400' })
  listOwn(@Query() query: BookingListQueryDto, @ActorParam() actor: Actor): Promise<HotelBookingPage> {
    return this.reservations.listOwnReservations(actor, query.group ?? null, query.page ?? 1, new Date());
  }

  /** HTL-16/PAY-02: price a multi-room selection without reserving anything. */
  @Post('preview')
  @HttpCode(200)
  @RequireRoles(['RegisteredUser'])
  @ApiOperation({ summary: 'HTL-16: preview a multi-room selection (prices, guests, policies, fingerprint); reserves nothing' })
  @ApiOkResponse({ type: HotelPreviewView })
  @ApiBadRequestResponse({ description: 'HTTP_400, HOTEL_STAY_DATES_INVALID, HOTEL_STAY_IN_PAST, HOTEL_ADULT_REQUIRED, HOTEL_ROOM_OVER_CAPACITY, HOTEL_ROOM_SELECTED_TWICE, HOTEL_STAY_TOTAL_TOO_LARGE (one room\'s stay total beyond the exact safe-integer cent range, as in the free-room search; select a shorter stay) or HOTEL_TOTAL_TOO_LARGE (the multi-room total beyond it; select fewer rooms or a shorter stay)' })
  @ApiNotFoundResponse({ description: 'HOTEL_NOT_FOUND or HOTEL_ROOM_NOT_FOUND' })
  @ApiConflictResponse({ description: 'HOTEL_NOT_BOOKABLE or INVENTORY_UNAVAILABLE' })
  preview(@Body() selection: HotelSelectionDto, @ActorParam() actor: Actor): Promise<HotelPreviewView> {
    return this.bookings.previewSelection(actor, selection, new Date());
  }

  /** HTL-16/18: hold every selected room for ten minutes as one PendingPayment reservation, or nothing. */
  @Post()
  @HttpCode(201)
  @RequireRoles(['RegisteredUser'])
  @ApiOperation({ summary: 'HTL-16/18: atomically hold all selected room-nights for 10 minutes as one PendingPayment reservation' })
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiCreatedResponse({ type: HotelBookingView })
  @ApiBadRequestResponse({ description: 'HTTP_400 (including a missing Idempotency-Key) or the preview validation codes' })
  @ApiNotFoundResponse({ description: 'HOTEL_NOT_FOUND or HOTEL_ROOM_NOT_FOUND' })
  @ApiConflictResponse({ description: 'PREVIEW_CHANGED, INVENTORY_UNAVAILABLE, BOOKING_ACCOUNT_INELIGIBLE, HOTEL_NOT_BOOKABLE or IDEMPOTENCY_KEY_REUSED' })
  @ApiServiceUnavailableResponse({ description: 'ATOMIC_WORK_UNAVAILABLE: the whole reservation cannot fit in one transaction; nothing was held' })
  hold(@Body() hold: HotelHoldDto, @Headers('idempotency-key') key: string | undefined, @ActorParam() actor: Actor): Promise<HotelBookingView> {
    return this.bookings.holdSelection(actor, { selection: hold.selection, expectedPreviewFingerprint: hold.expectedPreviewFingerprint }, requireIdempotencyKey(key), systemHotelClock);
  }

  /** HTL-20/22: full reservation details for the owner, an administrator or the assigned hotel moderator. */
  @Get(':id')
  @RequireRoles(['RegisteredUser', 'Administrator', 'HotelModerator'])
  @ApiParam({ name: 'id', description: 'Reservation id' })
  @ApiOperation({ summary: 'HTL-20: reservation details (owner, administrator or assigned hotel moderator)' })
  @ApiOkResponse({ type: HotelBookingView })
  @ApiNotFoundResponse({ description: 'HOTEL_BOOKING_NOT_FOUND (also for reservations you may not see)' })
  readOne(@Param('id') bookingId: string, @ActorParam() actor: Actor): Promise<HotelBookingView> {
    return this.reservations.readReservation(actor, bookingId, new Date());
  }

  /** HTL-21: the refund the owner would receive if they cancelled now. */
  @Get(':id/cancellation-quote')
  @RequireRoles(['RegisteredUser'])
  @ApiParam({ name: 'id', description: 'Reservation id' })
  @ApiOperation({ summary: 'HTL-21: cancellation refund quote from the accepted tiers on the full reservation total' })
  @ApiOkResponse({ type: CancellationQuoteView })
  @ApiNotFoundResponse({ description: 'HOTEL_BOOKING_NOT_FOUND' })
  @ApiConflictResponse({ description: 'CANCELLATION_NOT_ALLOWED (not Confirmed) or CANCELLATION_CLOSED (check-in date started)' })
  quoteCancellation(@Param('id') bookingId: string, @ActorParam() actor: Actor): Promise<CancellationQuoteView> {
    return this.reservations.quoteCancellation(actor, bookingId, new Date());
  }

  /** HTL-21: the owner cancels a Confirmed reservation as a whole against the quote they saw. */
  @Post(':id/cancel')
  @HttpCode(200)
  @RequireRoles(['RegisteredUser'])
  @ApiParam({ name: 'id', description: 'Reservation id' })
  @ApiOperation({
    summary: 'HTL-21: cancel a confirmed reservation as a whole; rooms are released and the quoted refund is requested',
    description: 'A positive refund is recorded with the cancellation and processed by Payments.',
  })
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiOkResponse({ type: HotelBookingView })
  @ApiBadRequestResponse({ description: 'HTTP_400 (confirmed must be true; Idempotency-Key required)' })
  @ApiNotFoundResponse({ description: 'HOTEL_BOOKING_NOT_FOUND' })
  @ApiConflictResponse({ description: 'CANCELLATION_NOT_ALLOWED, CANCELLATION_CLOSED, CANCELLATION_QUOTE_CHANGED or STATE_CONFLICT' })
  @ApiServiceUnavailableResponse({ description: 'The cancellation cannot be saved when its required refund cannot be recorded.' })
  cancel(@Param('id') bookingId: string, @Body() input: HotelCancellationConfirmDto, @Headers('idempotency-key') key: string | undefined, @ActorParam() actor: Actor): Promise<HotelBookingView> {
    return this.reservations.cancelReservation(actor, bookingId, { confirmed: input.confirmed, quoteFingerprint: input.quoteFingerprint }, requireIdempotencyKey(key), new Date());
  }

  /** HTL-23: the owner reviews a completed stay once. */
  @Post(':id/review')
  @HttpCode(201)
  @RequireRoles(['RegisteredUser'])
  @ApiParam({ name: 'id', description: 'Reservation id' })
  @ApiOperation({
    summary: 'HTL-23: rate (1-5) and optionally review a completed stay, once per reservation',
    description: 'The Idempotency-Key is scoped to you and this operation: the same key and input return the same review; the same key with other input, or for another reservation, is 409 STATE_CONFLICT. A reservation keeps one lifetime review identity, so a second review or one after deletion is 409.',
  })
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiCreatedResponse({ type: ReviewView })
  @ApiBadRequestResponse({ description: 'HTTP_400 (including a missing Idempotency-Key)' })
  @ApiNotFoundResponse({ description: 'HOTEL_BOOKING_NOT_FOUND' })
  @ApiConflictResponse({ description: 'REVIEW_STAY_NOT_COMPLETED, REVIEW_ALREADY_EXISTS, REVIEW_DELETED or STATE_CONFLICT (Idempotency-Key reused for other input)' })
  createReview(@Param('id') bookingId: string, @Body() input: ReviewInputDto, @Headers('idempotency-key') key: string | undefined, @ActorParam() actor: Actor): Promise<ReviewView> {
    return this.reviews.createReview(actor, bookingId, { rating: input.rating, body: input.body ?? null }, requireIdempotencyKey(key), new Date());
  }
}

/** HTTP adapter for editing and deleting your own hotel review (HTL-23). */
@ApiTags('reviews')
@ApiCookieAuth()
@UseGuards(AuthGuard, RolesGuard)
@RequireRoles(['RegisteredUser'])
@ApiUnauthorizedResponse({ description: UNAUTHORIZED })
@ApiForbiddenResponse({ description: FORBIDDEN })
@Controller('reviews')
export class ReviewsController {
  constructor(private readonly reviews: HotelReviewsService) {}

  /** HTL-26: the assigned hotel moderator writes the hotel's one reply to a visible review. */
  @Post(':id/reply')
  @HttpCode(201)
  @RequireRoles(['HotelModerator'])
  @ApiParam({ name: 'id', description: 'Review id' })
  @ApiOperation({
    summary: 'HTL-26: reply to a review as the hotel (assigned hotel moderator, one reply per review)',
    description: 'Deferred bonus: not to be merged before HTL-SERVICE and REL-01 acceptance. The reply is attributed to the hotel; the moderator is never exposed. Surrounding whitespace in body is trimmed. The same Idempotency-Key and body replay the original reply; a different body under the key, or a review that already has a different reply, is 409.',
  })
  @ApiHeader(IDEMPOTENCY_HEADER)
  @ApiCreatedResponse({ type: ReviewView })
  @ApiBadRequestResponse({ description: 'HTTP_400 with fieldErrors (blank or over-1000-character body, missing Idempotency-Key)' })
  @ApiForbiddenResponse({ description: 'ORIGIN_REJECTED, PASSWORD_CHANGE_REQUIRED, ACCOUNT_SUSPENDED, ROLE_FORBIDDEN or PROVIDER_FORBIDDEN (another hotel)' })
  @ApiNotFoundResponse({ description: 'REVIEW_NOT_FOUND (also for hidden or deleted reviews)' })
  @ApiConflictResponse({ description: 'STATE_CONFLICT: the key was used for a different reply, or the review already has a different reply' })
  reply(@Param('id') reviewId: string, @Body() input: ReplyInputDto, @Headers('idempotency-key') key: string | undefined, @ActorParam() actor: Actor): Promise<ReviewView> {
    return this.reviews.replyToReview(actor, reviewId, { body: input.body, requestKey: requireIdempotencyKey(key) }, new Date());
  }

  /** HTL-23: the author edits rating and/or text. */
  @Patch(':id')
  @ApiParam({ name: 'id', description: 'Review id' })
  @ApiOperation({ summary: 'HTL-23: edit your review (rating 1-5, text up to 1000 characters)' })
  @ApiOkResponse({ type: ReviewView })
  @ApiBadRequestResponse({ description: 'HTTP_400 or REVIEW_PATCH_EMPTY' })
  @ApiNotFoundResponse({ description: 'REVIEW_NOT_FOUND (also for other people\'s or deleted reviews)' })
  update(@Param('id') reviewId: string, @Body() patch: ReviewPatchDto, @ActorParam() actor: Actor): Promise<ReviewView> {
    return this.reviews.updateReview(actor, reviewId, { rating: patch.rating ?? null, body: patch.body ?? null });
  }

  /** HTL-23: the author deletes their review; it cannot be written again for that stay. */
  @Delete(':id')
  @HttpCode(204)
  @ApiParam({ name: 'id', description: 'Review id' })
  @ApiOperation({ summary: 'HTL-23: delete your review (body {"confirmed": true}); the stay cannot be reviewed again' })
  @ApiNoContentResponse()
  @ApiBadRequestResponse({ description: 'HTTP_400 when confirmed is not true' })
  @ApiNotFoundResponse({ description: 'REVIEW_NOT_FOUND' })
  remove(@Param('id') reviewId: string, @Body() _confirmation: ReviewDeleteDto, @ActorParam() actor: Actor): Promise<void> {
    return this.reviews.deleteReview(actor, reviewId, new Date());
  }
}
