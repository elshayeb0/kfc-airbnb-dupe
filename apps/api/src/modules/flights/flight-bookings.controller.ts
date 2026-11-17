import { Body, Controller, Headers, HttpCode, Post, UseGuards } from '@nestjs/common';
import { ApiBadRequestResponse, ApiConflictResponse, ApiCookieAuth, ApiCreatedResponse, ApiForbiddenResponse, ApiHeader, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import { Actor, ActorParam } from '../accounts/actor';
import { AuthGuard } from '../accounts/auth.guard';
import { RequireRoles, RolesGuard } from '../accounts/roles.guard';
import { FlightHoldDto, FlightSelectionDto } from './flight-booking.dto';
import type { FlightBookingView } from './flight-booking.presenter';
import { FlightHoldsService, FlightPreviewView } from './flight-holds.service';

@ApiTags('flight-bookings')
@Controller('flight-bookings')
@UseGuards(AuthGuard, RolesGuard) @RequireRoles(['RegisteredUser']) @ApiCookieAuth()
export class FlightBookingsController {
  constructor(private readonly holds: FlightHoldsService) {}

  @Post() @HttpCode(200)
  @ApiOperation({ summary: 'FLT-19/21: booking summary (flights, passengers, baggage, total) before payment; reserves nothing' })
  @ApiOkResponse({ description: 'FlightPreview' }) @ApiBadRequestResponse({ description: 'Invalid passengers, baggage or round trip' }) @ApiForbiddenResponse() @ApiNotFoundResponse() @ApiConflictResponse({ description: 'Flight not bookable or not enough seats' })
  preview(@ActorParam() actor: Actor, @Body() selection: FlightSelectionDto): Promise<FlightPreviewView> { return this.holds.preview(actor, selection, new Date()); }

  @Post('hold')
  @ApiOperation({ summary: 'FLT-22: atomically hold the seats of every leg for 10 minutes as a PendingPayment booking' })
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: 'Same key and body returns the same booking; never extends the hold' })
  @ApiCreatedResponse({ description: 'FlightBooking' }) @ApiBadRequestResponse() @ApiForbiddenResponse() @ApiNotFoundResponse() @ApiConflictResponse({ description: 'Stale preview, not enough seats or reused key' })
  hold(@ActorParam() actor: Actor, @Body() input: FlightHoldDto, @Headers('idempotency-key') requestKey: string | undefined): Promise<FlightBookingView> {
    return this.holds.hold(actor, input, requestKey ?? '', new Date());
  }
}
