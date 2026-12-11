import { Injectable } from '@nestjs/common';
import type { TransactionScope } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import type { ModificationFundingRequest, PreparedModificationPayment, ReservedFareRefund, AdjustedCancellationRequest } from '../payments/modification-funding.service';
import type { RefundOperations, RefundRead, RefundStatusRead } from '../payments/payment.contracts';
import type { NotificationWriter, RequiredNotification } from '../shared/shared.contracts';

/**
 * PAY-01/02/03, GEN-01, FLT-06/23/26: the Flights side of settlement, following Ziad's 19 November decisions on PR #33/#48.
 *
 * Flights OFFERS `FLIGHT_PAYMENT_BOOKING_SOURCE`, the approved Payments `PaymentBookingSource` for `bookingKind: 'Flight'`.
 * Flights NEEDS two ports, provided by the one integration layer (fail-closed until it exists, so nothing is skipped):
 * - `FLIGHT_NOTIFICATION_WRITER`: Shared's NotificationWriter, so required notices commit with the booking change;
 * - `FLIGHT_REFUND_OPERATIONS`: the narrow Payments refund operations (succeeded-payment lookup, refund request, refund read).
 * Flights imports only types from Payments and Shared; neither feature module imports the other's module class.
 */
export const FLIGHT_PAYMENT_BOOKING_SOURCE: unique symbol = Symbol('FLIGHT_PAYMENT_BOOKING_SOURCE');
export const FLIGHT_NOTIFICATION_WRITER: unique symbol = Symbol('FLIGHT_NOTIFICATION_WRITER');
export const FLIGHT_REFUND_OPERATIONS: unique symbol = Symbol('FLIGHT_REFUND_OPERATIONS');

export const FLIGHT_MODIFICATION_FUNDING: unique symbol = Symbol('FLIGHT_MODIFICATION_FUNDING');
export interface FlightModificationFunding {
  guardEqualFare(request: ModificationFundingRequest, scope: TransactionScope): Promise<void>;
  prepareAdditionalPayment(request: ModificationFundingRequest, scope: TransactionScope): Promise<PreparedModificationPayment>;
  reserveFareDifference(request: ModificationFundingRequest, scope: TransactionScope): Promise<readonly ReservedFareRefund[]>;
  reserveAdjustedCancellation(request: AdjustedCancellationRequest, scope: TransactionScope): Promise<readonly ReservedFareRefund[]>;
}
@Injectable()
export class UnavailableFlightModificationFunding implements FlightModificationFunding {
  guardEqualFare(): Promise<void> {
    return Promise.reject(new ApiException(503, 'MODIFICATION_FUNDING_UNAVAILABLE', 'Modification funding is not connected'));
  }
  prepareAdditionalPayment(): Promise<PreparedModificationPayment> {
    return Promise.reject(new ApiException(503, 'MODIFICATION_FUNDING_UNAVAILABLE', 'Modification funding is not connected'));
  }
  reserveAdjustedCancellation(): Promise<readonly ReservedFareRefund[]> {
    return Promise.reject(new ApiException(503, 'MODIFICATION_FUNDING_UNAVAILABLE', 'Modification funding is not connected'));
  }
  reserveFareDifference(): Promise<readonly ReservedFareRefund[]> {
    return Promise.reject(new ApiException(503, 'MODIFICATION_FUNDING_UNAVAILABLE', 'Modification funding is not connected'));
  }
}
export type FlightNotificationWriter = NotificationWriter;
export type FlightRefundOperations = Pick<RefundOperations, 'findSucceededBookingPayment' | 'requestRefund' | 'readRefund' | 'readBookingRefundSummary'>;

/** GEN-01: a confirmation, cancellation or schedule change cannot commit without its required notice. */
@Injectable()
export class UnavailableFlightNotificationWriter implements FlightNotificationWriter {
  append(_request: RequiredNotification, _scope: TransactionScope): Promise<string> {
    return Promise.reject(new ApiException(503, 'NOTIFICATION_INTEGRATION_UNAVAILABLE', 'In-app notifications are not connected yet; the flight booking change was not saved'));
  }
}

/** PAY-03: a refund is part of its cancellation, so the cancellation rolls back instead of losing the refund. */
@Injectable()
export class UnavailableFlightRefundOperations implements FlightRefundOperations {
  findSucceededBookingPayment(): ReturnType<RefundOperations['findSucceededBookingPayment']> {
    return Promise.reject(new ApiException(503, 'REFUND_INTEGRATION_UNAVAILABLE', 'Refunds are not connected yet; the flight booking was not cancelled'));
  }
  requestRefund(): Promise<RefundRead> {
    return Promise.reject(new ApiException(503, 'REFUND_INTEGRATION_UNAVAILABLE', 'Refunds are not connected yet; the flight booking was not cancelled'));
  }
  readRefund(): Promise<RefundStatusRead | null> {
    return Promise.reject(new ApiException(503, 'REFUND_INTEGRATION_UNAVAILABLE', 'Refund status is not connected yet'));
  }
}
