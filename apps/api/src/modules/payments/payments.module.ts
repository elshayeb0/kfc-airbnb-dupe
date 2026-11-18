import { DynamicModule, Module } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import type { AppConfig } from '../../platform/config';
import { PAYMENT_BOOKING_SOURCE } from './payment-booking-source';
import { PaymentsController } from './payments.controller';
import { PAYMENT_CLOCK, PaymentClock, PaymentsService } from './payments.service';
import { paymentDefinitions } from './persistence/payments.schemas';
import type { RetryPolicy } from '../../platform/provider-retry';
import { PAYMENT_PROVIDER_RETRY_POLICY } from './provider-retry';
import { STRIPE_PAYMENT_GATEWAY, StripePaymentGateway } from './stripe-gateway';
import { STRIPE_API_BASE_URL, StripeRestGateway } from './stripe-rest.gateway';
import { UnavailablePaymentBookingSource } from './unavailable-booking-source';
import { UnconfiguredStripeGateway } from './unconfigured-stripe.gateway';

const systemClock: PaymentClock = { now: (): Date => new Date() };
const providerRetryPolicy: RetryPolicy = { maxAttempts: 3, delayMilliseconds: 200, maxDelayMilliseconds: 2_000 };

function stripeGateway(config: AppConfig): StripePaymentGateway {
  return config.stripeSecretKey === null
    ? new UnconfiguredStripeGateway()
    : new StripeRestGateway({ secretKey: config.stripeSecretKey, baseUrl: STRIPE_API_BASE_URL, timeoutMilliseconds: 10_000 });
}

@Module({})
export class PaymentsModule {
  /**
   * PAY-01/02/04 wiring (pending Ziad's approval). `accounts` must be the same AccountsModule instance
   * AppModule imports: Nest identifies dynamic modules by reference, so a second register() call would
   * create a duplicate accounts module. The booking source fails closed until Flights/Hotels exist.
   */
  static register(config: AppConfig, accounts: DynamicModule): DynamicModule {
    return {
      module: PaymentsModule,
      imports: [MongooseModule.forFeature(paymentDefinitions), accounts],
      controllers: [PaymentsController],
      providers: [
        PaymentsService,
        { provide: PAYMENT_BOOKING_SOURCE, useClass: UnavailablePaymentBookingSource },
        { provide: STRIPE_PAYMENT_GATEWAY, useValue: stripeGateway(config) },
        { provide: PAYMENT_CLOCK, useValue: systemClock },
        { provide: PAYMENT_PROVIDER_RETRY_POLICY, useValue: providerRetryPolicy },
      ],
      exports: [],
    };
  }
}
