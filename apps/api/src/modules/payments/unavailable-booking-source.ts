import { Injectable } from '@nestjs/common';
import { ApiException } from '../../platform/http';
import type {
  BookingConfirmationResult, HeldBookingPolicies, HoldExpiryResult, PaymentBookingFacts, PaymentBookingSource, PolicyAcceptanceResult,
} from './payment-booking-source';

function unavailable(): ApiException {
  return new ApiException(503, 'BOOKING_INTEGRATION_UNAVAILABLE', 'Flight and hotel booking operations for payment are not available yet; no policy, payment or settlement action can proceed');
}

/**
 * PAY-01/02/03: FAIL-CLOSED placeholder registered until Flights/Hotels publish approved payment-facing
 * booking operations. Every call rejects, so no booking can be read, accepted, paid, confirmed or expired
 * through it. Replace this provider with the real Flights/Hotels adapters; never with a permissive fake.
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

  confirmPaidBooking(): Promise<BookingConfirmationResult> {
    return Promise.reject(unavailable());
  }

  expireUnpaidHold(): Promise<HoldExpiryResult> {
    return Promise.reject(unavailable());
  }
}
