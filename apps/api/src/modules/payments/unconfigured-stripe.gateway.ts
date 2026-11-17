import { ApiException } from '../../platform/http';
import type { CreatePaymentIntentCommand, ProviderPaymentIntent, StripePaymentGateway } from './stripe-gateway';

function notConfigured(): ApiException {
  return new ApiException(503, 'PAYMENT_PROVIDER_NOT_CONFIGURED', 'Stripe test mode is not configured on this server (STRIPE_SECRET_KEY)');
}

/** PAY-01: registered when no Stripe test key is configured; every provider call fails visibly. */
export class UnconfiguredStripeGateway implements StripePaymentGateway {
  createPaymentIntent(_command: CreatePaymentIntentCommand): Promise<ProviderPaymentIntent> {
    return Promise.reject(notConfigured());
  }

  retrievePaymentIntent(_stripePaymentIntentId: string): Promise<ProviderPaymentIntent> {
    return Promise.reject(notConfigured());
  }
}
