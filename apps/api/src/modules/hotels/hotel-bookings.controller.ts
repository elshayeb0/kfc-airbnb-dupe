import { BadRequestException, Body, Controller, Headers, HttpCode, Post, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse, ApiConflictResponse, ApiCookieAuth, ApiCreatedResponse, ApiForbiddenResponse, ApiHeader, ApiNotFoundResponse, ApiOkResponse,
  ApiOperation, ApiServiceUnavailableResponse, ApiTags, ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Actor, ActorParam } from '../accounts/actor';
import { AuthGuard } from '../accounts/auth.guard';
import { RequireRoles, RolesGuard } from '../accounts/roles.guard';
import { HotelBookingView, HotelHoldDto, HotelPreviewView, HotelSelectionDto } from './hotel-bookings.dto';
import { systemHotelClock } from './hotel-clock';
import { HotelBookingsService } from './hotel-bookings.service';

const UNAUTHORIZED: string = 'AUTH_REQUIRED, ACCESS_EXPIRED or INVALID_SESSION';
const FORBIDDEN: string = 'ORIGIN_REJECTED, PASSWORD_CHANGE_REQUIRED or ROLE_FORBIDDEN (registered travellers only)';
const VISIBLE_ASCII_KEY: RegExp = /^[\x21-\x7E]{1,128}$/;

/** Catalog `IdempotencyHeader`: required on the hold, 1-128 visible ASCII characters. */
function requireIdempotencyKey(value: string | undefined): string {
  if (value !== undefined && VISIBLE_ASCII_KEY.test(value)) return value;
  const message: string = 'Idempotency-Key header must contain 1-128 visible ASCII characters';
  throw new BadRequestException({ message: [message], fieldErrors: [{ field: 'Idempotency-Key', code: 'idempotencyKey', message }] });
}

/**
 * HTTP adapter for hotel reservations (HTL-16/18). Registered travellers only; every rule, including the
 * traveller check, is enforced again in HotelBookingsService.
 */
@ApiTags('hotel-bookings')
@ApiCookieAuth()
@UseGuards(AuthGuard, RolesGuard)
@RequireRoles(['RegisteredUser'])
@ApiUnauthorizedResponse({ description: UNAUTHORIZED })
@ApiForbiddenResponse({ description: FORBIDDEN })
@Controller('hotel-bookings')
export class HotelBookingsController {
  constructor(private readonly bookings: HotelBookingsService) {}

  /** HTL-16/PAY-02: price a multi-room selection without reserving anything. */
  @Post('preview')
  @HttpCode(200)
  @ApiOperation({ summary: 'HTL-16: preview a multi-room selection (prices, guests, policies, fingerprint); reserves nothing' })
  @ApiOkResponse({ type: HotelPreviewView })
  @ApiBadRequestResponse({ description: 'HTTP_400, HOTEL_STAY_DATES_INVALID, HOTEL_STAY_IN_PAST, HOTEL_ADULT_REQUIRED, HOTEL_ROOM_OVER_CAPACITY, HOTEL_ROOM_SELECTED_TWICE HOTEL_STAY_TOTAL_TOO_LARGE (one room\'s stay total beyond the exact safe-integer cent range, as in the free-room search; select a shorter stay) or HOTEL_TOTAL_TOO_LARGE (the multi-room total beyond it; select fewer rooms or a shorter stay)' })
  @ApiNotFoundResponse({ description: 'HOTEL_NOT_FOUND or HOTEL_ROOM_NOT_FOUND' })
  @ApiConflictResponse({ description: 'HOTEL_NOT_BOOKABLE or INVENTORY_UNAVAILABLE' })
  preview(@Body() selection: HotelSelectionDto, @ActorParam() actor: Actor): Promise<HotelPreviewView> {
    return this.bookings.previewSelection(actor, selection, new Date());
  }

  /** HTL-16/18: hold every selected room for ten minutes as one PendingPayment reservation, or nothing. */
  @Post()
  @HttpCode(201)
  @ApiOperation({ summary: 'HTL-16/18: atomically hold all selected room-nights for 10 minutes as one PendingPayment reservation' })
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: '1-128 visible ASCII characters; reuse it when retrying the same hold' })
  @ApiCreatedResponse({ type: HotelBookingView })
  @ApiBadRequestResponse({ description: 'HTTP_400 (including a missing Idempotency-Key) or the preview validation codes' })
  @ApiNotFoundResponse({ description: 'HOTEL_NOT_FOUND or HOTEL_ROOM_NOT_FOUND' })
  @ApiConflictResponse({ description: 'PREVIEW_CHANGED, INVENTORY_UNAVAILABLE, BOOKING_ACCOUNT_INELIGIBLE, HOTEL_NOT_BOOKABLE or IDEMPOTENCY_KEY_REUSED' })
  @ApiServiceUnavailableResponse({ description: 'ATOMIC_WORK_UNAVAILABLE: the whole reservation cannot fit in one transaction; nothing was held' })
  hold(@Body() hold: HotelHoldDto, @Headers('idempotency-key') key: string | undefined, @ActorParam() actor: Actor): Promise<HotelBookingView> {
    return this.bookings.holdSelection(actor, { selection: hold.selection, expectedPreviewFingerprint: hold.expectedPreviewFingerprint }, requireIdempotencyKey(key), systemHotelClock);
  }
}
