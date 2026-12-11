import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { TransactionScope } from './database/transaction';
import type { HotelCancellationRefund, HotelRefundRequests } from './modules/hotels/settlement-contracts';
import {
  REFUND_OPERATIONS, type AuthorizedFinancialRead, type RefundOperations, type RefundRead, type RefundStatusRead, type BookingRefundSummary,
  type SucceededBookingPayment, type SucceededBookingPaymentRequest, type TrustedRefundInstruction,
} from './modules/payments/payment.contracts';
import { ApiException } from './platform/http';

/** PAY-03: resolve the one Payments provider at runtime without importing Payments back into either booking module. */
@Injectable()
export class AppRefundAdapter implements RefundOperations, HotelRefundRequests {
  constructor(private readonly modules: ModuleRef) {}

  findSucceededBookingPayment(request: SucceededBookingPaymentRequest, scope: TransactionScope): Promise<SucceededBookingPayment | null> {
    return this.operations().findSucceededBookingPayment(request, scope);
  }

  requestRefund(instruction: TrustedRefundInstruction, scope: TransactionScope): Promise<RefundRead> {
    return this.operations().requestRefund(instruction, scope);
  }

  readRefund(request: AuthorizedFinancialRead): Promise<RefundStatusRead | null> {
    return this.operations().readRefund(request);
  }

  readBookingRefundSummary(request: AuthorizedFinancialRead): Promise<BookingRefundSummary | null> {
    const operations: RefundOperations = this.operations();
    if (!operations.readBookingRefundSummary) return Promise.reject(new Error('Booking refund summary integration is unavailable'));
    return operations.readBookingRefundSummary(request);
  }

  /** HTL-21: look up the payer and record the frozen whole-stay refund in the booking transaction. */
  async requestCancellationRefund(refund: HotelCancellationRefund, scope: TransactionScope): Promise<void> {
    const payment: SucceededBookingPayment | null = await this.findSucceededBookingPayment({
      bookingKind: 'Hotel', bookingId: refund.bookingId,
    }, scope);
    if (payment === null || payment.payerId !== refund.recipientId) {
      throw new ApiException(409, 'STATE_CONFLICT', 'The reservation has no succeeded payment for its owner');
    }
    await this.requestRefund({
      ...refund, bookingKind: 'Hotel', paymentId: payment.paymentId, paymentIntentAttemptId: payment.paymentIntentAttemptId,
      reason: 'UserCancellation', invalidationCause: null,
    }, scope);
  }

  private operations(): RefundOperations {
    return this.modules.get<RefundOperations>(REFUND_OPERATIONS, { strict: false });
  }
}
