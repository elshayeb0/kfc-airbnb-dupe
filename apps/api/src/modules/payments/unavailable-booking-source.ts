import { Injectable } from '@nestjs/common';
import { ApiException } from '../../platform/http';
import type { HeldBookingPolicies, PaymentBookingFacts, PaymentBookingSource, PolicyAcceptanceResult } from './payment-booking-source';

function unavailable(): ApiException {
  return new ApiException(503, 'BOOKING_INTEGRATION_UNAVAILABLE', 'Flight and hotel booking operations for payment are not available yet; no policy or payment action can proceed');
}

/**
 * PAY-01/02: FAIL-CLOSED placeholder registered until Flights/Hotels publish approved payment-facing
 * booking operations. Every call rejects, so no booking can be read, accepted or paid through it.
 * Replace this provider with the real Flights/Hotels adapters; never with a permissive fake.
 */
@Injectable()
export class UnavailablePaymentBookingSource implements PaymentBookingSource {
  readPaymentBookingFacts(): Promise<PaymentBookingFacts | null> {
    return Promise.reject(unavailable());
  }

  readHeldPolicies(): Promise<HeldBookingPolicies | null> {
    return Promise.reject(unavailable());
  }

  recordPolicyAcceptance(): Promise<PolicyAcceptanceResult> {
    return Promise.reject(unavailable());
  }
}
