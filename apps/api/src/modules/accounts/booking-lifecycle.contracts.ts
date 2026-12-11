import type { TransactionScope } from '../../database/transaction';
import type { BookingRefundSummary, RefundStatusRead } from '../payments/payment.contracts';

export type LifecycleProviderKind = 'Airline' | 'Hotel';
export type LifecycleProviderStatus = 'Active' | 'Deactivated';
export type AdminBookingStatus = 'PendingPayment' | 'Confirmed' | 'Completed' | 'Expired' | 'Cancelled';

export interface BookingHoldInvalidation {
  readonly target: 'User' | LifecycleProviderKind;
  readonly id: string;
  readonly eligibilityEpoch: number;
  readonly effectiveAt: Date;
}

export interface ProviderStatusChange {
  readonly eligibilityEpoch: number;
  readonly revision: number;
}

export interface AdminBookingCriteria {
  readonly status: AdminBookingStatus | null;
  readonly fromDate: string | null;
  readonly toDate: string | null;
}

export interface AdminBookingSummary {
  readonly id: string;
  readonly kind: 'Flight' | 'Hotel';
  readonly reference: string | null;
  readonly owner: { readonly id: string | null; readonly name: string };
  readonly providerName: string;
  readonly travelStartDate: string;
  readonly travelEndDate: string;
  readonly totalUsdMinor: number;
  readonly currency: 'USD';
  readonly status: AdminBookingStatus;
  readonly holdExpiresAt: string | null;
  readonly invalidationReason: string | null;
  readonly refund: (Omit<RefundStatusRead, 'updatedAt'> & { readonly updatedAt: string }) | null;
  readonly refundSummary?: Omit<BookingRefundSummary, 'updatedAt'> & { readonly updatedAt: string };
}

export interface AdminBookingDomainPage {
  readonly items: readonly AdminBookingSummary[];
  readonly total: number;
}

/** ACC-12/15/16/17: app-level composition uses owning-domain operations in the same transaction. */
export interface BookingLifecycleOperations {
  invalidatePendingHolds(input: BookingHoldInvalidation, scope: TransactionScope): Promise<readonly string[]>;
  hasIncompleteConfirmedBooking(ownerId: string, now: Date, scope: TransactionScope): Promise<boolean>;
  setProviderStatus(id: string, status: LifecycleProviderStatus, now: Date, scope: TransactionScope): Promise<ProviderStatusChange | null>;
  listAffectedProviderTravellers(id: string, now: Date, scope: TransactionScope): Promise<readonly string[]>;
  listAdminBookings(criteria: AdminBookingCriteria, limit: number, scope: TransactionScope): Promise<AdminBookingDomainPage>;
}

/** BON-01: the provider a booking's revenue belongs to, with the provider's current name. */
export interface BookingProvider {
  readonly bookingId: string;
  readonly providerId: string;
  readonly providerName: string;
}

/**
 * BON-01: a read-only booking-to-provider mapping that Flights and Hotels each offer to the administrator analytics
 * composition. A flight booking belongs to its outbound (first) segment's airline; a hotel booking to its hotel. Every
 * requested id must exist; a missing booking is a data error, never silently dropped.
 */
export interface BookingProviderReader {
  readBookingProviders(bookingIds: readonly string[], scope: TransactionScope): Promise<readonly BookingProvider[]>;
}
