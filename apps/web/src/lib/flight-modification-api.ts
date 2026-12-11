import { changeTravel, readTravel, type Booking, type CabinClass, type CancellationPolicy, type QuotedSegment } from './flight-api';
import type { PaymentSession } from './payment-api';

export interface ModificationTarget { segmentIndex: number; replacementFlightId: string }
export interface ModificationReservation extends ModificationTarget { quoteFingerprint: string }
export interface ModificationQuote {
  bookingId: string; bookingRevision: number; segmentIndex: number; originalFlightId: string;
  replacement: QuotedSegment; originalTotalUsdMinor: number; replacementTotalUsdMinor: number;
  differenceUsdMinor: number; additionalPaymentUsdMinor: number; refundUsdMinor: number; currency: 'USD';
  replacementCancellationPolicy: CancellationPolicy; fingerprint: string; computedAt: string; reservesInventory: false;
}
export interface ModificationSegment {
  flightId: string; flightNumber: string; departureAirportCode: string; arrivalAirportCode: string;
  departureAt: string; arrivalAt: string; cabinClass: CabinClass; seatCount: number;
}
export interface ModificationJournal {
  id: string; bookingId: string; segmentIndex: number; originalFlightId: string; replacementFlightId: string;
  original: ModificationSegment; replacement: ModificationSegment;
  originalTotalUsdMinor: number; replacementTotalUsdMinor: number; differenceUsdMinor: number; currency: 'USD';
  status: 'Held' | 'Applied' | 'Released'; deadline: string; releaseReason: string | null;
  quoteFingerprint: string; replacementCancellationPolicy: CancellationPolicy; paymentId: string | null; appliedAt: string | null;
}
function bookingPath(id: string): string { return '/flight-bookings/' + encodeURIComponent(id); }
export function modificationPath(id: string, journal: string): string { return bookingPath(id) + '/modifications/' + encodeURIComponent(journal); }
export function quoteModification(id: string, input: ModificationTarget): Promise<ModificationQuote> {
  return changeTravel('POST', bookingPath(id) + '/modification-quote', input, null);
}
export function reserveModification(id: string, input: ModificationReservation, key: string): Promise<ModificationJournal> {
  return changeTravel('POST', bookingPath(id) + '/modifications', input, key);
}
export function confirmModification(id: string, journal: ModificationJournal): Promise<Booking> {
  return changeTravel('PATCH', bookingPath(id) + '/change-flight', { modificationId: journal.id, quoteFingerprint: journal.quoteFingerprint, confirmed: true }, null);
}
export function readModification(id: string, journal: string, signal: AbortSignal): Promise<ModificationJournal> {
  return readTravel(modificationPath(id, journal), signal);
}
export function openModificationPayment(id: string, journal: string): Promise<PaymentSession> {
  return changeTravel('POST', modificationPath(id, journal) + '/payment', {}, null);
}

export interface ModificationAvailability { enabled: boolean; active: ModificationJournal | null }
