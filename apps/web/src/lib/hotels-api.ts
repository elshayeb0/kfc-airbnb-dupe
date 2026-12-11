import { readResponse } from './api';
import { getJson, send, withSession, type MediaImage } from './community-api';

export interface Page<T> { items: T[]; page: number; pageSize: number; total: number }
export interface PolicyTier { daysBefore: number; refundPercentage: number }
export interface HotelPolicies { version: number; timeZone: string; checkInTime: string; checkOutTime: string; tiers: PolicyTier[] }
export interface HotelProfile { name: string; address: string; cityId: string; countryCode: string; description: string; starClass: number; amenities: string[] }
export interface Hotel extends HotelProfile {
  id: string; photos: MediaImage[]; policies: HotelPolicies | null; status: 'Active' | 'Deactivated';
  averageRating: number | null; ratingCount: number; cheapestQualifyingNightlyPriceUsdMinor: number | null; bookable: boolean;
}
export interface Stay { checkInDate: string; checkOutDate: string; guests: string; rooms: string }
export interface RoomFields { roomNumber: string; type: string; bedCount: number; maxOccupancy: number; nightlyPriceUsdMinor: number }
export interface Room extends RoomFields { id: string; hotelId: string; status: 'Active' | 'Deactivated'; stayTotalUsdMinor?: number }
export interface RoomGuests { roomId: string; adultCount: number; childrenAges: number[] }
export interface Selection { hotelId: string; checkInDate: string; checkOutDate: string; rooms: RoomGuests[] }
export interface RoomQuote { room: Room; adultCount: number; childrenAges: number[]; nightCount: number; nightlyPriceUsdMinor: number; stayTotalUsdMinor: number }
export interface Preview { selection: Selection; rooms: RoomQuote[]; totalUsdMinor: number; policies: HotelPolicies; fingerprint: string }
export interface Booking {
  summary: {
    id: string; reference: string | null; owner: {id: string | null; name: string}; providerName: string; totalUsdMinor: number;
    status: 'PendingPayment' | 'Confirmed' | 'Completed' | 'Expired' | 'Cancelled'; holdExpiresAt: string | null;
    invalidationReason: string | null; refund: { status: 'Pending' | 'Refunded' | 'Failed'; amountUsdMinor: number } | null;
  };
  hotel: Hotel; checkInDate: string; checkOutDate: string; rooms: RoomQuote[]; policies: HotelPolicies;
  policyAcceptedAt: string | null; cancellation: { cause: string; refundUsdMinor: number; occurredAt: string } | null;
}
export interface CancellationQuote { refundUsdMinor: number; policyVersion: number; eligibleUntil: string; fingerprint: string }
export interface HotelReview {
  id: string; hotelId: string; bookingId: string; author: {id: string | null; name: string}; rating: number;
  body?: string; reply: {body: string} | null; createdAt: string;
}
export interface CalendarCell { roomId: string; roomNumber: string; date: string; status: string; reservationReference: string | null; holdExpiresAt: string | null }
export interface DateRange { startDate: string; endDate: string }
export interface Availability { roomId: string; bookableRanges: DateRange[]; blockedRanges: DateRange[] }

export function propertyPath(id: string): string { return '/hotels/' + encodeURIComponent(id); }
export function bookingPath(id: string): string { return '/hotel-bookings/' + encodeURIComponent(id); }
export const bookedGroups = ['Upcoming', 'Past', 'Cancelled', 'PendingPayment', 'Expired'] as const;
export function displayUsd(minor: number): string { return new Intl.NumberFormat('en-US', { style: 'currency', currency: 'USD' }).format(minor / 100); }

export async function readHotelResource<T>(path: string, signal: AbortSignal): Promise<T> {
  return await withSession(() => getJson(path, signal)) as T;
}
export async function hotelAction<T>(method: 'POST' | 'PATCH' | 'DELETE', path: string, payload: object, key: string | null): Promise<T> {
  return await withSession(() => send(method, path, payload, key ? { 'Idempotency-Key': key } : {})) as T;
}
export async function setPolicies(id: string, input: Omit<HotelPolicies, 'version' | 'timeZone'>): Promise<Hotel> {
  return await withSession(async () => readResponse(await fetch('/api' + propertyPath(id) + '/policies', {
    method: 'PUT', credentials: 'same-origin', cache: 'no-store', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(input),
  }))) as Hotel;
}
export async function uploadHotelPhoto(id: string, file: File): Promise<MediaImage> {
  const body = new FormData();
  body.set('file', file);
  return await withSession(async () => readResponse(await fetch('/api' + propertyPath(id) + '/images', {
    method: 'POST', credentials: 'same-origin', cache: 'no-store', body,
  }))) as MediaImage;
}
