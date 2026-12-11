import { ApiError, readResponse, type ReferenceItem, type ReferencePage } from './api';
import { getJson, send, withSession, type MediaImage } from './community-api';

export const cabinClasses = ['Economy', 'PremiumEconomy', 'Business', 'First'] as const;
export type CabinClass = typeof cabinClasses[number];
export const bookingGroups = ['Upcoming', 'Past', 'Cancelled', 'PendingPayment', 'Expired'] as const;
export type BookingKind = 'Flight' | 'Hotel';
export interface Page<T> { items: T[]; page: number; pageSize: number; total: number }
export interface Tier { daysBefore: number; refundPercentage: number }
export interface CancellationPolicy { version: number; tiers: Tier[] }
export interface BaggagePolicy { version: number; extraBagUnitPriceUsdMinor: number; maxExtraBagCount: number }
export interface Airline {
  id: string; name: string; code: string; logo: MediaImage | null; status: 'Active' | 'Deactivated'; bookable: boolean;
  baggagePolicy: BaggagePolicy | null; cancellationPolicy: CancellationPolicy | null;
}
export interface LocalTime { date: string; time: string; utcOffset: string }
export interface SeatLayout { firstRow: number; lastRow: number; letters: string[] }
export interface Cabin {
  cabinClass: CabinClass; capacity: number; availableSeats: number; fareUsdMinor: number;
  freeBagCount: number; maxBagWeightKg: number; seatLayout: SeatLayout | null;
}
export interface Flight {
  id: string; flightNumber: string; airline: Airline; departureAirport: ReferenceItem; arrivalAirport: ReferenceItem;
  departureAt: string; arrivalAt: string; departureLocal: LocalTime; arrivalLocal: LocalTime; durationMinutes: number;
  status: 'Scheduled' | 'Departed' | 'Cancelled'; cabins: Cabin[]; cancellationPolicy: CancellationPolicy | null;
}
export interface SearchResults { outbound: Page<Flight>; return: Page<Flight> | null }
export interface SegmentChoice { flightId: string; cabinClass: CabinClass }
export interface Passenger { fullName: string; birthDate: string; documentNumber: string; extraBags: number; bagWeightKg: number }
export interface Selection { passengers: Passenger[]; segments: SegmentChoice[] }
export interface Charge { passengerIndex: number; category: 'Adult' | 'Child' | 'Infant'; seatCount: number; fareUsdMinor: number; baggageUsdMinor: number; totalUsdMinor: number }
export interface QuotedSegment { flight: Flight; cabinClass: CabinClass; charges: Charge[]; seatCount: number; totalUsdMinor: number; baggagePolicy: BaggagePolicy }
export interface Preview { selection: Selection; segments: QuotedSegment[]; totalUsdMinor: number; fingerprint: string; cancellationPolicy: CancellationPolicy }
export interface BookingRefundSummary {
  amountUsdMinor: number; refundedUsdMinor: number; pendingUsdMinor: number; failedUsdMinor: number;
  count: number; currency: 'USD'; status: 'Pending' | 'Refunded' | 'Failed'; updatedAt: string;
}
export interface Summary {
  id: string; kind: BookingKind; reference: string | null; providerName: string; travelStartDate: string; travelEndDate: string;
  totalUsdMinor: number; currency: 'USD'; status: 'Confirmed' | 'PendingPayment' | 'Expired' | 'Completed' | 'Cancelled'; holdExpiresAt: string | null;
  refundSummary?: BookingRefundSummary;
  invalidationReason: string | null; refund: {id: string; amountUsdMinor: number; status: 'Pending' | 'Refunded' | 'Failed'} | null;
}
export interface Booking {
  summary: Summary; segments: QuotedSegment[]; passengers: (Passenger & {seats: {segmentIndex: number; seatNumber: string}[]})[];
  cancellation: { cause: 'User' | 'Provider'; refundUsdMinor: number | null; occurredAt: string } | null;
}
export interface CancellationQuote { refundUsdMinor: number; eligibleUntil: string; fingerprint: string }

export function usd(minor: number): string {
  return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD', currencyDisplay: 'code' }).format(minor / 100);
}
export function readable(value: string): string { return value.replace(/([a-z])([A-Z])/g, '$1 $2'); }

export function flightError(cause: unknown): string {
  if (cause instanceof ApiError) return [cause.message, ...cause.fieldErrors.map(field => field.message), ...cause.details, cause.requestId && 'Request ' + cause.requestId].filter(Boolean).join(' ');
  return cause instanceof Error ? cause.message : 'Unable to complete this request.';
}
export async function readTravel<T>(path: string, signal: AbortSignal): Promise<T> {
  return await withSession(() => getJson(path, signal)) as T;
}
export async function changeTravel<T>(method: 'POST' | 'PATCH' | 'DELETE', path: string, payload: object, key: string | null): Promise<T> {
  return await withSession(() => send(method, path, payload, key ? { 'Idempotency-Key': key } : {})) as T;
}
export async function setAirlinePolicy(path: string, body: object): Promise<Airline> {
  return await withSession(async () => readResponse(await fetch('/api' + path, { method: 'PUT', credentials: 'same-origin', cache: 'no-store', headers: {'Content-Type':'application/json'}, body: JSON.stringify(body) }))) as Airline;
}
/** FLT-02: load every page of the authoritative airport directory, preserving its order. */
export async function airportDirectory(signal: AbortSignal): Promise<ReferenceItem[]> {
  const first = await readTravel<ReferencePage>('/airports?page=1', signal);
  const pages = await Promise.all(Array.from({ length: Math.max(0, Math.ceil(first.total / first.pageSize) - 1) }, (_, i) => readTravel<ReferencePage>('/airports?page=' + (i + 2), signal)));
  return [first, ...pages].flatMap(page => page.items);
}
/** FLT-23/29: download with an authenticated read and show structured failures to the viewer. */
export async function downloadTravel(path: string, filename: string): Promise<void> {
  const blob = await withSession(async () => {
    const response = await fetch('/api' + path, { cache: 'no-store', credentials: 'same-origin' });
    if (!response.ok) await readResponse(response);
    return response.blob();
  });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url; link.download = filename; link.click();
  window.setTimeout(() => URL.revokeObjectURL(url), 1000);
}
