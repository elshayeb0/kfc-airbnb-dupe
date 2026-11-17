import { BadRequestException, Body, Controller, Get, Header, Headers, HttpCode, Param, Post, Req, UseGuards } from '@nestjs/common';
import {
  ApiBadGatewayResponse, ApiBadRequestResponse, ApiConflictResponse, ApiCookieAuth, ApiCreatedResponse, ApiForbiddenResponse, ApiHeader, ApiNotFoundResponse,
  ApiOkResponse, ApiOperation, ApiServiceUnavailableResponse, ApiTags, ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { ApiException, CorrelatedRequest } from '../../platform/http';
import { Actor, ActorParam } from '../accounts/actor';
import { AuthGuard } from '../accounts/auth.guard';
import { RequireRoles, RolesGuard } from '../accounts/roles.guard';
import type { BookingPoliciesRead, PaymentRead, PaymentSetup } from './payment.contracts';
import {
  BookingParamsDto, BookingPoliciesDto, EmptyPaymentBodyDto, ErrorResponseDto, PaymentCreateDto, PaymentDto, PaymentParamsDto, PaymentSessionDto, PolicyAcceptDto,
} from './payments.dto';
import { PaymentsService } from './payments.service';

const idempotencyHeader = { name: 'Idempotency-Key', required: true, description: '1-128 visible ASCII characters; reuse it when retrying the same request' } as const;

/** Catalog `IdempotencyHeader`: required on PAY-INTENT mutations. */
function requireIdempotencyKey(value: string | undefined): string {
  if (typeof value === 'string' && /^[\x21-\x7e]{1,128}$/.test(value)) return value;
  const message: string = 'Idempotency-Key header must contain 1-128 visible ASCII characters';
  throw new BadRequestException({ message: [message], fieldErrors: [{ field: 'Idempotency-Key', code: 'idempotencyKey', message }] });
}
function notFound(): ApiException {
  return new ApiException(404, 'NOT_FOUND', 'Payment or booking not found');
}

/**
 * PAY-01/02/04 (PAY-INTENT) HTTP endpoints; pending Ziad's approval. Traveller-only, cookie-authenticated.
 * Business rules live in PaymentsService. Until Flights/Hotels publish approved booking operations, the
 * application's booking source fails closed with 503 BOOKING_INTEGRATION_UNAVAILABLE.
 */
@ApiTags('payments')
@ApiCookieAuth()
@UseGuards(AuthGuard, RolesGuard)
@RequireRoles(['RegisteredUser'])
@ApiUnauthorizedResponse({ type: ErrorResponseDto, description: 'AUTH_REQUIRED / INVALID_SESSION / ACCESS_EXPIRED' })
@ApiForbiddenResponse({ type: ErrorResponseDto, description: 'ROLE_FORBIDDEN, or ORIGIN_REJECTED for mutations without a trusted Origin' })
@ApiBadRequestResponse({ type: ErrorResponseDto, description: 'HTTP_400 with fieldErrors' })
@ApiServiceUnavailableResponse({ type: ErrorResponseDto, description: 'BOOKING_INTEGRATION_UNAVAILABLE, PAYMENT_PROVIDER_NOT_CONFIGURED or PAYMENT_PROVIDER_UNAVAILABLE' })
@Controller()
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get('bookings/:type/:id/policies')
  @ApiOperation({ summary: 'PAY-02: read the held booking policy snapshot (booking owner only)' })
  @ApiOkResponse({ type: BookingPoliciesDto })
  @ApiNotFoundResponse({ type: ErrorResponseDto })
  async readPolicies(@Param() params: BookingParamsDto, @ActorParam() actor: Actor): Promise<BookingPoliciesRead> {
    const policies: BookingPoliciesRead | null = await this.payments.readBookingPolicies({ actorId: actor.id, bookingKind: params.type, bookingId: params.id });
    if (policies === null) throw notFound();
    return policies;
  }

  @Post('bookings/:type/:id/accept-policies')
  @HttpCode(200)
  @ApiOperation({ summary: 'PAY-02: accept the held policy snapshot; the booking domain stores a server timestamp' })
  @ApiHeader(idempotencyHeader)
  @ApiOkResponse({ type: BookingPoliciesDto })
  @ApiNotFoundResponse({ type: ErrorResponseDto })
  @ApiConflictResponse({ type: ErrorResponseDto, description: 'STATE_CONFLICT: policies changed, the hold can no longer accept, or the Idempotency-Key was used for a different request' })
  acceptPolicies(@Param() params: BookingParamsDto, @Body() body: PolicyAcceptDto, @Headers('idempotency-key') key: string | undefined, @ActorParam() actor: Actor): Promise<BookingPoliciesRead> {
    return this.payments.acceptBookingPolicies({
      actorId: actor.id, bookingKind: params.type, bookingId: params.id, accepted: body.accepted, policyFingerprint: body.policyFingerprint, requestKey: requireIdempotencyKey(key),
    });
  }

  @Post('payments')
  @HttpCode(201)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'PAY-01/04: create or return the Stripe test-mode payment for a held, accepted booking' })
  @ApiHeader(idempotencyHeader)
  @ApiCreatedResponse({ type: PaymentSessionDto })
  @ApiNotFoundResponse({ type: ErrorResponseDto })
  @ApiConflictResponse({ type: ErrorResponseDto, description: 'STATE_CONFLICT: ineligible hold, conflicting key or unusable generation; PAYMENT_RECONCILIATION_REQUIRED: provider outcome requires reconciliation' })
  @ApiBadGatewayResponse({ type: ErrorResponseDto, description: 'PAYMENT_PROVIDER_REJECTED or PAYMENT_PROVIDER_MISMATCH' })
  createPayment(@Body() body: PaymentCreateDto, @Headers('idempotency-key') key: string | undefined, @ActorParam() actor: Actor, @Req() req: CorrelatedRequest): Promise<PaymentSetup> {
    return this.payments.createBookingPayment({ actorId: actor.id, bookingKind: body.bookingKind, bookingId: body.bookingId, requestKey: requireIdempotencyKey(key), correlationId: req.requestId });
  }

  @Post('payments/:id/retry')
  @HttpCode(200)
  @Header('Cache-Control', 'no-store')
  @ApiOperation({ summary: 'PAY-01: retry the same payment within the original hold; never extends the deadline' })
  @ApiHeader(idempotencyHeader)
  @ApiOkResponse({ type: PaymentSessionDto })
  @ApiNotFoundResponse({ type: ErrorResponseDto })
  @ApiConflictResponse({ type: ErrorResponseDto, description: 'STATE_CONFLICT: expired hold, succeeded payment, conflicting key or unusable generation; PAYMENT_RECONCILIATION_REQUIRED: provider outcome requires reconciliation' })
  @ApiBadGatewayResponse({ type: ErrorResponseDto, description: 'PAYMENT_PROVIDER_REJECTED or PAYMENT_PROVIDER_MISMATCH' })
  retryPayment(@Param() params: PaymentParamsDto, @Body() _body: EmptyPaymentBodyDto, @Headers('idempotency-key') key: string | undefined, @ActorParam() actor: Actor, @Req() req: CorrelatedRequest): Promise<PaymentSetup> {
    return this.payments.retryBookingPayment({ actorId: actor.id, paymentId: params.id, requestKey: requireIdempotencyKey(key), correlationId: req.requestId });
  }

  @Get('payments/:id')
  @ApiOperation({ summary: 'PAY-01: read your payment status (no card data or client secret)' })
  @ApiOkResponse({ type: PaymentDto })
  @ApiNotFoundResponse({ type: ErrorResponseDto })
  async readPayment(@Param() params: PaymentParamsDto, @ActorParam() actor: Actor): Promise<PaymentRead> {
    const payment: PaymentRead | null = await this.payments.readPayment({ actorId: actor.id, paymentId: params.id });
    if (payment === null) throw notFound();
    return payment;
  }
}
