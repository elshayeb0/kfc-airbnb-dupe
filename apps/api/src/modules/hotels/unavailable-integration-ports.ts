import { Injectable } from '@nestjs/common';
import type { TransactionScope } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import type { RefundStatusRead } from '../payments/payment.contracts';
import type { RequiredNotification } from '../shared/shared.contracts';
import type { HotelCancellationRefund, HotelNotificationWriter, HotelRefundRequests } from './settlement-contracts';

/**
 * HTL-17: fail-closed stand-in until the integration layer provides Shared's NotificationWriter. A confirmation
 * cannot commit without its notification, so the whole transaction fails visibly instead of skipping it.
 */
@Injectable()
export class UnavailableNotificationWriter implements HotelNotificationWriter {
  append(_request: RequiredNotification, _scope: TransactionScope): Promise<string> {
    return Promise.reject(new ApiException(503, 'NOTIFICATION_INTEGRATION_UNAVAILABLE', 'In-app notifications are not connected yet; the booking was not confirmed'));
  }
}

/**
 * HTL-21: fail-closed stand-in until the integration layer provides the Payments refund operation. A positive
 * refund is part of the cancellation, so the cancellation rolls back instead of losing the refund.
 */
@Injectable()
export class UnavailableRefundRequests implements HotelRefundRequests {
  readRefund(): Promise<RefundStatusRead | null> {
    return Promise.reject(new ApiException(503, 'REFUND_INTEGRATION_UNAVAILABLE', 'Refund status is not connected yet'));
  }

  requestCancellationRefund(_refund: HotelCancellationRefund, _scope: TransactionScope): Promise<void> {
    return Promise.reject(new ApiException(503, 'REFUND_INTEGRATION_UNAVAILABLE', 'Refunds are not connected yet; the reservation was not cancelled'));
  }
}
