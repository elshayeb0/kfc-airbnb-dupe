import { DynamicModule, Module, type ModuleMetadata, type Provider } from '@nestjs/common';
import { MongooseModule } from '@nestjs/mongoose';
import type { AppConfig } from '../../platform/config';
import { PAYMENT_BOOKING_SOURCE } from './payment-booking-source';
import { PAYMENT_NOTIFICATION_WRITER } from './payment-notifications';
import { ADMIN_BOOKING_REFUND_READER, BOOKING_REFUND_READER, PAYMENT_REVENUE_READER, REFUND_OPERATIONS } from './payment.contracts';
import { PaymentRevenueReaderService } from './payment-revenue.reader';
import { ModificationFundingService } from './modification-funding.service';
import { PaymentsController } from './payments.controller';
import { PAYMENT_CLOCK, PaymentClock, PaymentsService } from './payments.service';
import { paymentDefinitions } from './persistence/payments.schemas';
import type { RetryPolicy } from '../../platform/provider-retry';
import { PAYMENT_PROVIDER_RETRY_POLICY } from './provider-retry';
import { PAYMENT_RECOVERY_INTERVAL, PaymentRecoveryWorker } from './recovery.worker';
import { PAYMENT_WEBHOOK_SECRET, PaymentWebhookController, RefundsController } from './settlement.controller';
import { PaymentSettlementService } from './settlement.service';
import { STRIPE_PAYMENT_GATEWAY, StripePaymentGateway } from './stripe-gateway';
import { STRIPE_API_BASE_URL, StripeRestGateway } from './stripe-rest.gateway';
import { UnavailablePaymentBookingSource } from './unavailable-booking-source';
import { UnconfiguredStripeGateway } from './unconfigured-stripe.gateway';
import { SharedModule } from '../shared/shared.module';
import { NotificationService } from '../shared/notification.service';

const systemClock: PaymentClock = { now: (): Date => new Date() };
const providerRetryPolicy: RetryPolicy = { maxAttempts: 3, delayMilliseconds: 200, maxDelayMilliseconds: 2_000 };
const recoveryIntervalMilliseconds: number = 15_000;

function stripeGateway(config: AppConfig): StripePaymentGateway {
  return config.stripeSecretKey === null
    ? new UnconfiguredStripeGateway()
    : new StripeRestGateway({ secretKey: config.stripeSecretKey, baseUrl: STRIPE_API_BASE_URL, timeoutMilliseconds: 10_000 });
}

export interface PaymentBookingIntegration {
  readonly imports: NonNullable<ModuleMetadata['imports']>;
  readonly bookingSource: Provider;
}

@Module({})
export class PaymentsModule {
  /**
   * PAY-01/02/03/04: reuse the app's AccountsModule instance and let the app supply the owning booking adapter.
   * Standalone compositions without the booking owners retain the fail-closed provider.
   */
  static register(config: AppConfig, accounts: DynamicModule, integration?: PaymentBookingIntegration): DynamicModule {
    return {
      module: PaymentsModule,
      imports: [MongooseModule.forFeature(paymentDefinitions), SharedModule, accounts, ...(integration?.imports ?? [])],
      controllers: [PaymentsController, PaymentWebhookController, RefundsController],
      providers: [
        PaymentsService,
        PaymentSettlementService,
        PaymentRecoveryWorker,
        PaymentRevenueReaderService,
        ModificationFundingService,
        { provide: REFUND_OPERATIONS, useExisting: PaymentSettlementService },
        { provide: ADMIN_BOOKING_REFUND_READER, useExisting: PaymentSettlementService },
        { provide: BOOKING_REFUND_READER, useExisting: PaymentSettlementService },
        { provide: PAYMENT_REVENUE_READER, useExisting: PaymentRevenueReaderService },
        integration?.bookingSource ?? { provide: PAYMENT_BOOKING_SOURCE, useClass: UnavailablePaymentBookingSource },
        { provide: PAYMENT_NOTIFICATION_WRITER, useExisting: NotificationService },
        { provide: STRIPE_PAYMENT_GATEWAY, useValue: stripeGateway(config) },
        { provide: PAYMENT_WEBHOOK_SECRET, useValue: config.stripeWebhookSecret },
        { provide: PAYMENT_CLOCK, useValue: systemClock },
        { provide: PAYMENT_PROVIDER_RETRY_POLICY, useValue: providerRetryPolicy },
        // Recovery needs Stripe to verify anything; without a test key the worker stays off.
        { provide: PAYMENT_RECOVERY_INTERVAL, useValue: config.stripeSecretKey === null ? 0 : recoveryIntervalMilliseconds },
      ],
      exports: [REFUND_OPERATIONS, ADMIN_BOOKING_REFUND_READER, BOOKING_REFUND_READER, PAYMENT_REVENUE_READER],
    };
  }
}
