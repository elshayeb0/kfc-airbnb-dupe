import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query, StreamableFile, UseGuards } from '@nestjs/common';
import { ApiBadRequestResponse, ApiConflictResponse, ApiCookieAuth, ApiCreatedResponse, ApiForbiddenResponse, ApiHeader, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiProduces, ApiServiceUnavailableResponse, ApiTags } from '@nestjs/swagger';
import { Actor, ActorParam } from '../accounts/actor';
import { AuthGuard } from '../accounts/auth.guard';
import { RequireRoles, RolesGuard } from '../accounts/roles.guard';
import { BookingListQueryDto, CancellationConfirmDto, FlightHoldDto, FlightSelectionDto, SeatChoiceDto } from './flight-booking.dto';
import { requireIdempotencyKey } from './flight-request-keys';
import { FlightModificationQuoteDto, FlightModificationQuoteInputDto, type FlightModificationQuoteView } from './flight-modification.dto';
import { FlightSeatsService } from './flight-seats.service';
import { FlightBookingReadsService } from './flight-booking-reads.service';
import { FlightBookingDto, FlightBookingPageDto, FlightCancellationQuoteDto, FlightPreviewDto } from './flight-booking-views.dto';
import type { BookingPageView, FlightBookingView } from './flight-booking.presenter';
import { systemFlightClock } from './flight-clock';
import { FlightHoldsService, FlightPreviewView } from './flight-holds.service';
import { CancellationQuoteView, FlightLifecycleService } from './flight-lifecycle.service';

@ApiTags('flight-bookings')
@Controller('flight-bookings')
@UseGuards(AuthGuard, RolesGuard) @RequireRoles(['RegisteredUser']) @ApiCookieAuth()
export class FlightBookingsController {
  constructor(private readonly holds: FlightHoldsService, private readonly reads: FlightBookingReadsService, private readonly lifecycle: FlightLifecycleService, private readonly seats: FlightSeatsService) {}

  @Post() @HttpCode(200)
  @ApiOperation({ summary: 'FLT-19/21: booking summary (flights, passengers, baggage, total) before payment; reserves nothing' })
  @ApiOkResponse({ type: FlightPreviewDto }) @ApiBadRequestResponse({ description: 'Invalid passengers, baggage or round trip' }) @ApiForbiddenResponse() @ApiNotFoundResponse() @ApiConflictResponse({ description: 'Flight not bookable or not enough seats' })
  preview(@ActorParam() actor: Actor, @Body() selection: FlightSelectionDto): Promise<FlightPreviewView> { return this.holds.preview(actor, selection, new Date()); }

  @Post('hold')
  @ApiOperation({ summary: 'FLT-22: atomically hold the seats of every leg for 10 minutes as a PendingPayment booking' })
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'Same key and body returns the same booking; never extends the hold' })
  @ApiCreatedResponse({ type: FlightBookingDto }) @ApiBadRequestResponse() @ApiForbiddenResponse() @ApiNotFoundResponse() @ApiConflictResponse({ description: 'Stale preview, not enough seats or reused key' })
  hold(@ActorParam() actor: Actor, @Body() input: FlightHoldDto, @Headers('idempotency-key') requestKey: string | undefined): Promise<FlightBookingView> {
    return this.holds.hold(actor, input, requestKey ?? '', systemFlightClock);
  }

  @Get()
  @ApiOperation({ summary: 'FLT-25: own bookings, optionally one group (Upcoming, Past, Cancelled, PendingPayment, Expired), page of 10' })
  @ApiOkResponse({ type: FlightBookingPageDto }) @ApiBadRequestResponse() @ApiForbiddenResponse()
  list(@ActorParam() actor: Actor, @Query() query: BookingListQueryDto): Promise<BookingPageView> { return this.reads.listOwn(actor, query.group ?? null, query.page ?? 1, new Date()); }

  @Get(':id') @RequireRoles(['RegisteredUser', 'Administrator', 'AirlineModerator'])
  @ApiOperation({ summary: 'FLT-25: booking details for the owner, an administrator or the airline moderator (documents masked for staff)' })
  @ApiOkResponse({ type: FlightBookingDto }) @ApiForbiddenResponse() @ApiNotFoundResponse()
  read(@ActorParam() actor: Actor, @Param('id') id: string): Promise<FlightBookingView> { return this.reads.readOne(actor, id, new Date()); }

  @Get(':id/e-ticket')
  @ApiOperation({ summary: 'FLT-23: downloadable PDF e-ticket of an own Confirmed booking' })
  @ApiProduces('application/pdf') @ApiOkResponse({ description: 'PDF' }) @ApiNotFoundResponse() @ApiConflictResponse({ description: 'Booking not confirmed' })
  async eTicket(@ActorParam() actor: Actor, @Param('id') id: string): Promise<StreamableFile> {
    const pdf: Buffer = await this.reads.eTicket(actor, id, new Date());
    return new StreamableFile(pdf, { type: 'application/pdf', disposition: `attachment; filename="e-ticket-${id}.pdf"` });
  }

  @Post(':id/modification-quote') @HttpCode(200)
  @ApiOperation({ summary: 'FLT-27: preview a replacement flight on the original route and cabin; no inventory or financial mutation' })
  @ApiOkResponse({ type: FlightModificationQuoteDto }) @ApiBadRequestResponse() @ApiForbiddenResponse() @ApiNotFoundResponse() @ApiConflictResponse()
  modificationQuote(@ActorParam() actor: Actor, @Param('id') id: string, @Body() input: FlightModificationQuoteInputDto): Promise<FlightModificationQuoteView> {
    return this.holds.previewModification(actor, id, input, new Date());
  }

  @Get(':id/cancellation-quote')
  @ApiOperation({ summary: 'FLT-26: refund for cancelling an own Confirmed booking now, from the accepted airline tiers' })
  @ApiOkResponse({ type: FlightCancellationQuoteDto }) @ApiNotFoundResponse() @ApiConflictResponse({ description: 'Not Confirmed or already departed' })
  quote(@ActorParam() actor: Actor, @Param('id') id: string): Promise<CancellationQuoteView> { return this.lifecycle.cancellationQuote(actor, id, new Date()); }

  @Patch(':id/seat')
  @ApiOperation({ summary: 'FLT-28 (bonus): choose or change the seat of one traveler on one segment of an own Confirmed booking, free, until 1 hour before departure' })
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'Same key and body replay the booking; other input under the key is 409' })
  @ApiOkResponse({ type: FlightBookingDto }) @ApiBadRequestResponse({ description: 'Invalid seat or segment/passenger index' }) @ApiNotFoundResponse()
  @ApiConflictResponse({ description: 'BOOKING_NOT_CONFIRMED, SEAT_SELECTION_CLOSED, SEAT_MAP_UNAVAILABLE, SEAT_NOT_APPLICABLE, SEAT_TAKEN or IDEMPOTENCY_KEY_REUSED' })
  chooseSeat(@ActorParam() actor: Actor, @Param('id') id: string, @Body() input: SeatChoiceDto, @Headers('idempotency-key') requestKey: string | undefined): Promise<FlightBookingView> {
    return this.seats.chooseSeat(actor, id, { segmentIndex: input.segmentIndex, passengerIndex: input.passengerIndex, seatNumber: input.seatNumber }, requireIdempotencyKey(requestKey), new Date());
  }

  @Post(':id/cancel') @HttpCode(200)
  @ApiOperation({ summary: 'FLT-26: cancel an own Confirmed booking before departure after confirming the quote' })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiOkResponse({ type: FlightBookingDto }) @ApiBadRequestResponse() @ApiNotFoundResponse() @ApiConflictResponse({ description: 'Stale quote, not Confirmed or departed' })
  @ApiServiceUnavailableResponse({ description: 'The cancellation cannot be saved when its required refund cannot be recorded.' })
  cancel(@ActorParam() actor: Actor, @Param('id') id: string, @Body() input: CancellationConfirmDto, @Headers('idempotency-key') requestKey: string | undefined): Promise<FlightBookingView> {
    return this.lifecycle.cancelByTraveler(actor, id, input, requestKey ?? '', new Date());
  }
}
