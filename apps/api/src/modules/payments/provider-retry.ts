/** PAY-01: Payments' injection token for its Stripe retry policy; the retry mechanism itself lives in platform/provider-retry. */
export const PAYMENT_PROVIDER_RETRY_POLICY: unique symbol = Symbol('PAYMENT_PROVIDER_RETRY_POLICY');
