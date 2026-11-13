import { Controller, Get, Headers, HttpCode, Inject, Logger, Param, Post, RawBodyRequest, Req, UseGuards } from '@nestjs/common';
import {
  ApiBadRequestResponse, ApiBody, ApiCookieAuth, ApiForbiddenResponse, ApiHeader, ApiNotFoundResponse, ApiOkResponse, ApiOperation,
  ApiServiceUnavailableResponse, ApiTags, ApiUnauthorizedResponse,
} from '@nestjs/swagger';
import { ApiException, CorrelatedRequest } from '../../platform/http';
import { StripeSignatureError, verifyStripeSignature } from '../../platform/stripe-signature';
import { Actor, ActorParam } from '../accounts/actor';
import { AuthGuard } from '../accounts/auth.guard';
import { RequireRoles, RolesGuard } from '../accounts/roles.guard';
import type { RefundStatusRead } from './payment.contracts';
import { ErrorResponseDto, RefundDto, RefundParamsDto, WebhookAcceptedDto } from './payments.dto';
import { PaymentSettlementService } from './settlement.service';
import { parseVerifiedStripeEvent, VerifiedStripeEvent } from './stripe-event';

/** Stripe webhook signing secret (`whsec_...`), or null when unconfigured. Never logged. */
export const PAYMENT_WEBHOOK_SECRET: unique symbol = Symbol('PAYMENT_WEBHOOK_SECRET');

/**
 * PAY-01/03 Stripe webhook (pending Ziad's approval). The platform middleware already authenticates the raw
 * bytes; this controller re-verifies with the same verifyStripeSignature so the route stays safe even if the
 * middleware order changes. It answers only after the event is durably stored, and never echoes event data.
 */
@ApiTags('payments')
@Controller('payments')
export class PaymentWebhookController {
  private readonly logger: Logger = new Logger(PaymentWebhookController.name);

  constructor(
    private readonly settlement: PaymentSettlementService,
    @Inject(PAYMENT_WEBHOOK_SECRET) private readonly webhookSecret: string | null,
  ) {}

  @Post('webhook')
  @HttpCode(200)
  @ApiOperation({ summary: 'PAY-01/03: Stripe webhook; verifies the signature, stores the event durably, then re-verifies the outcome with Stripe' })
  @ApiHeader({ name: 'Stripe-Signature', required: true, description: 'Stripe signature header (t=..., v1=...) over the exact raw body; requests from browsers or Swagger without it are rejected' })
  @ApiBody({ description: 'Unmodified Stripe event JSON bytes. Payment success is never taken from this body; Stripe is re-queried.', schema: { type: 'object' } })
  @ApiOkResponse({ type: WebhookAcceptedDto, description: 'Event stored durably; processing continues in the background and failures are retried' })
  @ApiBadRequestResponse({ type: ErrorResponseDto, description: 'STRIPE_SIGNATURE_INVALID or STRIPE_EVENT_INVALID' })
  @ApiServiceUnavailableResponse({ type: ErrorResponseDto, description: 'STRIPE_WEBHOOK_UNAVAILABLE: signing secret not configured or durable storage unavailable; Stripe redelivers' })
  async receive(@Req() req: RawBodyRequest<CorrelatedRequest>, @Headers('stripe-signature') signature: string | undefined): Promise<WebhookAcceptedDto> {
    if (this.webhookSecret === null) throw new ApiException(503, 'STRIPE_WEBHOOK_UNAVAILABLE', 'Stripe webhook verification is not configured');
    const rawBody: Buffer | undefined = req.rawBody;
    if (!Buffer.isBuffer(rawBody) || signature === undefined) throw new ApiException(400, 'STRIPE_SIGNATURE_INVALID', 'A signed raw JSON webhook body is required');
    try {
      verifyStripeSignature(rawBody, signature, this.webhookSecret, Math.floor(Date.now() / 1000));
    } catch (error: unknown) {
      if (error instanceof StripeSignatureError) throw new ApiException(400, 'STRIPE_SIGNATURE_INVALID', error.message);
      throw error;
    }
    const event: VerifiedStripeEvent = parseVerifiedStripeEvent(rawBody);
    const stored: 'Stored' | 'Duplicate' | 'Ignored' = await this.settlement.storeStripeEvent(event, req.requestId);
    // Acknowledge right after the durable insert (Stripe expects a fast 2xx); processing continues in the
    // background, records its own failures on the receipt, and is recovered by the worker if interrupted.
    if (stored !== 'Ignored') {
      void this.settlement.processDelivery(event.id, req.requestId).catch((error: unknown): void => {
        this.logger.error({ event: 'stripe_delivery_processing_failed', correlationId: req.requestId, stripeEventId: event.id, errorType: error instanceof Error ? error.name : 'UnknownError' });
      });
    }
    return { received: true };
  }
}

/** PAY-03: refund status for its recipient (pending Ziad's approval). */
@ApiTags('refunds')
@ApiCookieAuth()
@UseGuards(AuthGuard, RolesGuard)
@RequireRoles(['RegisteredUser'])
@Controller('refunds')
export class RefundsController {
  constructor(private readonly settlement: PaymentSettlementService) {}

  @Get(':id')
  @ApiOperation({ summary: 'PAY-03: read your refund; Pending/Refunded/Failed reflects the verified Stripe result, never an assumed success' })
  @ApiOkResponse({ type: RefundDto })
  @ApiBadRequestResponse({ type: ErrorResponseDto })
  @ApiUnauthorizedResponse({ type: ErrorResponseDto })
  @ApiForbiddenResponse({ type: ErrorResponseDto, description: 'ROLE_FORBIDDEN' })
  @ApiNotFoundResponse({ type: ErrorResponseDto, description: 'Missing or another user\'s refund' })
  async read(@Param() params: RefundParamsDto, @ActorParam() actor: Actor): Promise<RefundStatusRead> {
    const refund: RefundStatusRead | null = await this.settlement.readRefundForOwner({ actorId: actor.id, refundId: params.id });
    if (refund === null) throw new ApiException(404, 'NOT_FOUND', 'Refund not found');
    return refund;
  }
}
