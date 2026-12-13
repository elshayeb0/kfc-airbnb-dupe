import { Inject, Injectable } from '@nestjs/common';
import type { TransactionScope } from '../../database/transaction';
import { FLIGHT_PAYMENT_BOOKING_SOURCE } from '../flights/settlement-contracts';
import { HOTEL_SETTLEMENT_OPERATIONS, type HotelPaymentFacts, type HotelSettlementOperations } from '../hotels/settlement-contracts';
import type { PaymentBookingFacts, PaymentBookingSource } from '../payments/payment-booking-source';
import { BOOKING_REFUND_READER, type BookingRefundReader } from '../payments/payment.contracts';
import type { LinkedBookingKind } from './booking-link.rules';

/** ITN-27: the token through which Itineraries reads booking facts from the owning Flights and Hotels domains. */
export const ITINERARY_BOOKING_FACTS: unique symbol = Symbol('ITINERARY_BOOKING_FACTS');

/** ITN-27: the owner-reported facts a booking link needs; Itineraries never stores or changes a booking. */
export interface LinkableBookingFacts {
  readonly currency: 'EGP';
  readonly bookingKind: LinkedBookingKind;
  readonly bookingId: string;
  readonly ownerId: string;
  readonly status: 'PendingPayment' | 'Confirmed' | 'Completed' | 'Expired' | 'Cancelled';
  readonly totalMinor: number;
  readonly refundedMinor: number;
  readonly bookingReference: string | null;
}

/** ITN-27: read one booking inside the caller's transaction; null when the owning domain does not know it. */
export interface ItineraryBookingFacts {
  readBooking(bookingKind: LinkedBookingKind, bookingId: string, scope: TransactionScope): Promise<LinkableBookingFacts | null>;
}

/**
 * ITN-27: adapts the narrow, transaction-scoped booking reads that Flights (`FLIGHT_PAYMENT_BOOKING_SOURCE`) and Hotels
 * (`HOTEL_SETTLEMENT_OPERATIONS`) already export. Only their read operations are called; no foreign model is touched.
 */
@Injectable()
export class OwnerBookingFacts implements ItineraryBookingFacts {
  constructor(
    @Inject(FLIGHT_PAYMENT_BOOKING_SOURCE) private readonly flights: PaymentBookingSource,
    @Inject(HOTEL_SETTLEMENT_OPERATIONS) private readonly hotels: HotelSettlementOperations,
    @Inject(BOOKING_REFUND_READER) private readonly refunds: BookingRefundReader,
  ) {}

  async readBooking(bookingKind: LinkedBookingKind, bookingId: string, scope: TransactionScope): Promise<LinkableBookingFacts | null> {
    if (bookingKind === 'Flight') {
      const flight: PaymentBookingFacts | null = await this.flights.readPaymentBookingFacts('Flight', bookingId, scope);
      return flight === null ? null : { bookingKind, bookingId: flight.bookingId, ownerId: flight.ownerId, status: flight.status, totalMinor: flight.totalMinor, currency: flight.currency, refundedMinor: await this.refundedAmount(bookingKind, flight.bookingId, flight.ownerId, flight.status, scope), bookingReference: flight.bookingReference };
    }
    const hotel: HotelPaymentFacts | null = await this.hotels.readPaymentFacts(bookingId, scope);
    return hotel === null ? null : { bookingKind, bookingId: hotel.bookingId, ownerId: hotel.ownerId, status: hotel.status, totalMinor: hotel.totalMinor, currency: hotel.currency, refundedMinor: await this.refundedAmount(bookingKind, hotel.bookingId, hotel.ownerId, hotel.status, scope), bookingReference: hotel.bookingReference };
  }

  private refundedAmount(bookingKind: LinkedBookingKind, bookingId: string, actorId: string, status: LinkableBookingFacts['status'], scope: TransactionScope): Promise<number> {
    return status === 'Cancelled' ? this.refunds.readRefundedBookingAmount({ actorId, bookingKind, bookingId }, scope) : Promise.resolve(0);
  }
}
