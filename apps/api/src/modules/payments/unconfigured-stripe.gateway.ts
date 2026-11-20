import { ApiException } from '../../platform/http';
import type { CreatePaymentIntentCommand, CreateRefundCommand, ProviderPaymentIntent, ProviderRefund, StripePaymentGateway } from './stripe-gateway';

function notConfigured(): ApiException {
  return new ApiException(503, 'PAYMENT_PROVIDER_NOT_CONFIGURED', 'Stripe test mode is not configured on this server (STRIPE_SECRET_KEY)');
}

/** PAY-01/03: registered when no Stripe test key is configured; every provider call fails visibly. */
export class UnconfiguredStripeGateway implements StripePaymentGateway {
  createPaymentIntent(_command: CreatePaymentIntentCommand): Promise<ProviderPaymentIntent> {
    return Promise.reject(notConfigured());
  }

  retrievePaymentIntent(_stripePaymentIntentId: string): Promise<ProviderPaymentIntent> {
    return Promise.reject(notConfigured());
  }

  cancelPaymentIntent(_stripePaymentIntentId: string, _idempotencyKey: string): Promise<ProviderPaymentIntent> {
    return Promise.reject(notConfigured());
  }

  createRefund(_command: CreateRefundCommand): Promise<ProviderRefund> {
    return Promise.reject(notConfigured());
  }

  retrieveRefund(_stripeRefundId: string): Promise<ProviderRefund> {
    return Promise.reject(notConfigured());
  }
}
