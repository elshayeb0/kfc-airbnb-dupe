import { Injectable } from '@nestjs/common';
import { ApiException } from '../../platform/http';
import type { NotificationWriter } from '../shared/shared.contracts';

/**
 * PAY-03, GEN-01: Payments appends required refund-outcome notifications through Shared's approved
 * NotificationWriter contract, in the same transaction that records the verified provider result.
 */
export const PAYMENT_NOTIFICATION_WRITER: unique symbol = Symbol('PAYMENT_NOTIFICATION_WRITER');

/**
 * FAIL-CLOSED writer for an unavailable notification store (the application wires Shared's NotificationService).
 * Recording a final refund outcome with it aborts and stays retryable, so a required notification is never
 * silently lost; the settlement tests use it to prove that path.
 */
@Injectable()
export class UnavailableNotificationWriter implements NotificationWriter {
  append(): Promise<string> {
    return Promise.reject(new ApiException(503, 'NOTIFICATION_INTEGRATION_UNAVAILABLE', 'Required notifications are not available yet; the refund outcome stays pending for retry'));
  }
}
