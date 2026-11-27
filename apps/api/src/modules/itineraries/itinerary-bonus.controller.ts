import { Body, Controller, Delete, Get, Header, Headers, HttpCode, Param, Post, Query, StreamableFile, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse, ApiConflictResponse, ApiCookieAuth, ApiCreatedResponse, ApiForbiddenResponse, ApiGoneResponse, ApiHeader, ApiNoContentResponse, ApiNotFoundResponse,
  ApiOkResponse, ApiOperation, ApiProduces, ApiServiceUnavailableResponse, ApiTags, ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { Actor, ActorParam } from '../accounts/actor';
import { AuthGuard } from '../accounts/auth.guard';
import { RequireRoles, RolesGuard } from '../accounts/roles.guard';
import { ErrorResponseDto } from '../payments/payments.dto';
import { BookingLinkDto, BookingLinkPageDto, CreateBookingLinkDto, ItineraryBookingLinkParamDto } from './booking-links.dto';
import { BookingLinksService, type BookingLinkView } from './booking-links.service';
import { ConfirmedActionDto, ItineraryIdParamDto, ListItinerariesQueryDto } from './itineraries.dto';
import type { ChildPage } from './itinerary-access';
import { ItineraryPdfService } from './itinerary-pdf.service';

/**
 * ITN-27/28 (bonus, proposed; contract status deferred): booking links and the printable itinerary. The guards establish
 * identity and role only; the owning operations enforce ownership, booking state and every other rule.
 */
@ApiTags('itineraries')
@ApiCookieAuth()
@UseGuards(AuthGuard, RolesGuard)
@RequireRoles(['RegisteredUser'])
@ApiUnauthorizedResponse({ type: ErrorResponseDto })
@ApiForbiddenResponse({ type: ErrorResponseDto })
@Controller('itineraries')
export class ItineraryBonusController {
  constructor(
    private readonly links: BookingLinksService,
    private readonly pdf: ItineraryPdfService,
  ) {}

  @Post(':id/bookings')
  @ApiOperation({ summary: 'ITN-27: link one of your Confirmed or Completed flight or hotel bookings to a day of your itinerary' })
  @ApiHeader({ name: 'Idempotency-Key', required: true, description: '1 to 128 characters. A repeat with identical input returns the same link; different input answers 409; a removed link answers 410.' })
  @ApiCreatedResponse({ type: BookingLinkDto, description: 'The link with the booking facts reported by Flights or Hotels' })
  @ApiBadRequestResponse({ type: ErrorResponseDto })
  @ApiNotFoundResponse({ type: ErrorResponseDto, description: 'Itinerary, day or booking not found (another user\'s booking is concealed)' })
  @ApiConflictResponse({ type: ErrorResponseDto, description: 'BOOKING_NOT_LINKABLE, BOOKING_ALREADY_LINKED or a reused Idempotency-Key' })
  @ApiGoneResponse({ type: ErrorResponseDto })
  link(@ActorParam() actor: Actor, @Param() params: ItineraryIdParamDto, @Headers('idempotency-key') idempotencyKey: string | undefined, @Body() input: CreateBookingLinkDto): Promise<BookingLinkView> {
    return this.links.link(actor, params.id, idempotencyKey ?? '', input);
  }

  @Get(':id/bookings')
  @ApiOperation({ summary: 'ITN-27: the bookings linked to your itinerary with their current status, ten per page' })
  @ApiOkResponse({ type: BookingLinkPageDto })
  @ApiNotFoundResponse({ type: ErrorResponseDto })
  listLinks(@ActorParam() actor: Actor, @Param() params: ItineraryIdParamDto, @Query() query: ListItinerariesQueryDto): Promise<ChildPage<BookingLinkView>> {
    return this.links.list(actor, params.id, query.page ?? 1);
  }

  @Delete(':id/bookings/:linkId')
  @HttpCode(204)
  @ApiOperation({ summary: 'ITN-27: unlink a booking after explicit confirmation; the booking itself is not changed or cancelled' })
  @ApiNoContentResponse({ description: 'The link was removed and the budget no longer counts the booking' })
  @ApiBadRequestResponse({ type: ErrorResponseDto })
  @ApiNotFoundResponse({ type: ErrorResponseDto })
  async unlink(@ActorParam() actor: Actor, @Param() params: ItineraryBookingLinkParamDto, @Body() confirmation: ConfirmedActionDto): Promise<void> {
    await this.links.unlink(actor, params.id, params.linkId, confirmation);
  }

  @Get(':id/pdf')
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'ITN-28: download your itinerary as a printable PDF with days, activities, costs, linked bookings and the budget summary' })
  @ApiProduces('application/pdf')
  @ApiOkResponse({ description: 'PDF document', schema: { type: 'string', format: 'binary' } })
  @ApiBadRequestResponse({ type: ErrorResponseDto })
  @ApiNotFoundResponse({ type: ErrorResponseDto, description: 'Missing, or another user\'s itinerary (even a public one)' })
  @ApiConflictResponse({ type: ErrorResponseDto, description: 'Your preferred currency is not supported' })
  @ApiServiceUnavailableResponse({ type: ErrorResponseDto, description: 'FX_RATES_UNAVAILABLE: no stored exchange rates for the budget summary' })
  async exportPdf(@ActorParam() actor: Actor, @Param() params: ItineraryIdParamDto): Promise<StreamableFile> {
    const document: Buffer = await this.pdf.render(actor, params.id);
    return new StreamableFile(document, { type: 'application/pdf', disposition: `attachment; filename="itinerary-${params.id}.pdf"` });
  }
}
