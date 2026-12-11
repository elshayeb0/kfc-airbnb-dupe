import { Injectable } from '@nestjs/common';
import { ModuleRef } from '@nestjs/core';
import type { ModificationPaymentSubmission } from './modules/flights/flight-modification-api.service';
import type { PaymentSetup } from './modules/payments/payment.contracts';
import { PaymentsService } from './modules/payments/payments.service';

/** App composition, resolved lazily to avoid a circular feature-module import. */
@Injectable()
export class FlightModificationPaymentAdapter implements ModificationPaymentSubmission {
  constructor(private readonly modules: ModuleRef) {}
  submit(paymentId: string, ownerId: string, correlationId: string): Promise<PaymentSetup> {
    return this.modules.get(PaymentsService, { strict: false }).submitModificationPayment(paymentId, ownerId, correlationId);
  }
}
