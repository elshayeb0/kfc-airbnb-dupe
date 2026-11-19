import { Injectable } from '@nestjs/common';
import { ApiException } from '../../platform/http';
import type { NotificationWriter } from '../shared/shared.contracts';

/**
 * PAY-03, GEN-01: Payments appends required refund-outcome notifications through Shared's approved
 * NotificationWriter contract, in the same transaction that records the verified provider result.
 */
export const PAYMENT_NOTIFICATION_WRITER: unique symbol = Symbol('PAYMENT_NOTIFICATION_WRITER');

/**
 * FAIL-CLOSED placeholder until Shared (SHR-NOTIFY) implements NotificationWriter. Recording a final
 * refund outcome then aborts and stays retryable, so a required notification is never silently lost.
 */
@Injectable()
export class UnavailableNotificationWriter implements NotificationWriter {
  append(): Promise<string> {
    return Promise.reject(new ApiException(503, 'NOTIFICATION_INTEGRATION_UNAVAILABLE', 'Required notifications are not available yet; the refund outcome stays pending for retry'));
  }
}
