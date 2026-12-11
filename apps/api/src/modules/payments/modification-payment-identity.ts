import { PLATFORM_CURRENCY } from '../../platform/money';
import type { Types } from 'mongoose';
import type { ModificationPaymentIdentity } from './payment-booking-source';
import type { PaymentRecord } from './payment.types';

/** A persisted adjustment can never be confused with the initial booking payment. */
export function modificationPaymentIdentity(payment: PaymentRecord & { readonly _id: Types.ObjectId }): ModificationPaymentIdentity {
  const terms = payment.modificationTerms;
  if (payment.bookingKind !== 'Flight' || !payment.modificationId || !terms ||
      payment.currency !== PLATFORM_CURRENCY || !Number.isSafeInteger(payment.amountMinor) || payment.amountMinor <= 0 ||
      !Number.isSafeInteger(terms.originalTotalMinor) || terms.originalTotalMinor <= 0 ||
      !Number.isSafeInteger(terms.replacementTotalMinor) || terms.replacementTotalMinor - terms.originalTotalMinor !== payment.amountMinor ||
      !/^[a-f0-9]{64}$/.test(terms.quoteFingerprint) || !Number.isFinite(terms.deadline.getTime())) {
    throw new Error('Invalid persisted modification payment identity');
  }
  return { modificationId: payment.modificationId.toHexString(), bookingId: payment.bookingId.toHexString(), ownerId: payment.payerId.toHexString(),
    paymentId: payment._id.toHexString(), amountMinor: payment.amountMinor, ...terms };
}
