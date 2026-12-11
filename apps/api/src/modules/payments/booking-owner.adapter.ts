import { Inject, Injectable } from '@nestjs/common';
import type { TransactionScope } from '../../database/transaction';
import { FLIGHT_PAYMENT_BOOKING_SOURCE } from '../flights/settlement-contracts';
import { HOTEL_SETTLEMENT_OPERATIONS } from '../hotels/settlement-contracts';
import type { HotelHeldPolicies, HotelPaymentFacts, HotelSettlementOperations } from '../hotels/settlement-contracts';
import type {
  BookingConfirmationCommand, BookingConfirmationResult, HeldBookingPolicies, HoldExpiryCommand, HoldExpiryResult,
  PaymentBookingFacts, PaymentBookingSource, PolicyAcceptanceCommand, PolicyAcceptanceResult, ModificationPaymentOwner,
} from './payment-booking-source';
import type { BookingKind } from './payment.types';

/** PAY-01/02, ACC-12/15/16: route booking reads and settlement to the owning domain in Payments' transaction. */
@Injectable()
export class BookingOwnerAdapter implements PaymentBookingSource {
  constructor(
    @Inject(FLIGHT_PAYMENT_BOOKING_SOURCE) private readonly flights: PaymentBookingSource,
    @Inject(HOTEL_SETTLEMENT_OPERATIONS) private readonly hotels: HotelSettlementOperations,
    readonly modificationPayments?: ModificationPaymentOwner,
  ) {}

  async readPaymentBookingFacts(kind: BookingKind, id: string, scope: TransactionScope): Promise<PaymentBookingFacts | null> {
    if (kind === 'Flight') return this.flights.readPaymentBookingFacts(kind, id, scope);
    const facts: HotelPaymentFacts | null = await this.hotels.readPaymentFacts(id, scope);
    return facts === null ? null : { ...facts, bookingKind: 'Hotel' };
  }

  async readHeldPolicies(kind: BookingKind, id: string, scope: TransactionScope): Promise<HeldBookingPolicies | null> {
    if (kind === 'Flight') return this.flights.readHeldPolicies(kind, id, scope);
    const policies: HotelHeldPolicies | null = await this.hotels.readHeldPolicies(id, scope);
    return policies === null ? null : { ...policies, bookingKind: 'Hotel', flightPolicy: null, baggagePolicies: [] };
  }

  recordPolicyAcceptance(command: PolicyAcceptanceCommand, scope: TransactionScope): Promise<PolicyAcceptanceResult> {
    if (command.bookingKind === 'Flight') return this.flights.recordPolicyAcceptance(command, scope);
    return this.hotels.recordPolicyAcceptance({
      bookingId: command.bookingId, actorId: command.actorId, policyFingerprint: command.policyFingerprint,
    }, scope);
  }

  confirmPaidBooking(command: BookingConfirmationCommand, scope: TransactionScope): Promise<BookingConfirmationResult> {
    if (command.bookingKind === 'Flight') return this.flights.confirmPaidBooking(command, scope);
    return this.hotels.confirmPaidBooking({
      bookingId: command.bookingId, paymentId: command.paymentId, providerSucceededAt: command.providerSucceededAt,
    }, scope);
  }

  expireUnpaidHold(command: HoldExpiryCommand, scope: TransactionScope): Promise<HoldExpiryResult> {
    if (command.bookingKind === 'Flight') return this.flights.expireUnpaidHold(command, scope);
    return this.hotels.expireUnpaidHold(command.bookingId, scope);
  }
}
