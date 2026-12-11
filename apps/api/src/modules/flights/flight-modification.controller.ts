import { Body, Controller, Get, Header, Headers, HttpCode, Param, Patch, Post, Req, UseGuards } from '@nestjs/common';
import { ApiBadRequestResponse, ApiConflictResponse, ApiCookieAuth, ApiCreatedResponse, ApiForbiddenResponse, ApiHeader, ApiNotFoundResponse, ApiOkResponse, ApiOperation, ApiServiceUnavailableResponse, ApiTags } from '@nestjs/swagger';
import type { CorrelatedRequest } from '../../platform/http';
import { Actor, ActorParam } from '../accounts/actor';
import { AuthGuard } from '../accounts/auth.guard';
import { RequireRoles, RolesGuard } from '../accounts/roles.guard';
import type { PaymentSetup } from '../payments/payment.contracts';
import { PaymentSessionDto } from '../payments/payments.dto';
import { FlightModificationApiService } from './flight-modification-api.service';
import { EmptyModificationBodyDto, FlightModificationAvailabilityDto, FlightModificationConfirmDto, FlightModificationReserveDto, FlightModificationViewDto } from './flight-modification.dto';
import { FlightBookingDto } from './flight-booking-views.dto';
import type { FlightBookingView } from './flight-booking.presenter';
import { requireIdempotencyKey } from './flight-request-keys';

@ApiTags('flight-bookings')
@Controller('flight-bookings')
@UseGuards(AuthGuard, RolesGuard)
@RequireRoles(['RegisteredUser'])
@ApiCookieAuth()
@ApiBadRequestResponse()
@ApiForbiddenResponse()
@ApiNotFoundResponse()
@ApiConflictResponse()
@ApiServiceUnavailableResponse({ description: 'FLT-27 acceptance is not enabled for this deployment' })
export class FlightModificationController {
  constructor(private readonly modifications: FlightModificationApiService) {}

  @Get(':id/modifications')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'FLT-27: read deployment availability and the owned active replacement reservation' })
  @ApiOkResponse({ type: FlightModificationAvailabilityDto })
  availability(@ActorParam() actor: Actor, @Param('id') id: string): Promise<FlightModificationAvailabilityDto> {
    return this.modifications.availability(actor, id);
  }

  @Post(':id/modifications')
  @ApiOperation({ summary: 'FLT-27: reserve replacement inventory without changing the confirmed booking' })
  @ApiHeader({ name: 'Idempotency-Key', required: true })
  @ApiCreatedResponse({ type: FlightModificationViewDto })
  reserve(@ActorParam() actor: Actor, @Param('id') id: string, @Body() input: FlightModificationReserveDto, @Headers('idempotency-key') key: string | undefined): Promise<FlightModificationViewDto> {
    return this.modifications.reserve(actor, id, input, requireIdempotencyKey(key));
  }

  @Get(':id/modifications/:modificationId')
  @ApiOperation({ summary: 'FLT-27: read own replacement reservation and settlement state' })
  @ApiOkResponse({ type: FlightModificationViewDto })
  read(@ActorParam() actor: Actor, @Param('id') id: string, @Param('modificationId') modificationId: string): Promise<FlightModificationViewDto> {
    return this.modifications.read(actor, id, modificationId);
  }

  @Patch(':id/change-flight')
  @ApiOperation({ summary: 'FLT-27: confirm reserved replacement; higher fare remains unchanged until verified capture' })
  @ApiOkResponse({ type: FlightBookingDto })
  confirm(@ActorParam() actor: Actor, @Param('id') id: string, @Body() input: FlightModificationConfirmDto): Promise<FlightBookingView> {
    return this.modifications.confirm(actor, id, input);
  }

  @Post(':id/modifications/:modificationId/payment') @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'FLT-27: create or reconcile the accepted additional payment generation' })
  @ApiOkResponse({ type: PaymentSessionDto })
  payment(@ActorParam() actor: Actor, @Param('id') id: string, @Param('modificationId') modificationId: string,
    @Body() _body: EmptyModificationBodyDto, @Req() request: CorrelatedRequest): Promise<PaymentSetup> {
    return this.modifications.payment(actor, id, modificationId, request.requestId);
  }
}
