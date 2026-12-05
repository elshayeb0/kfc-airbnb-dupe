import { listReference, type ReferenceItem, type ReferenceKind } from './api';
import { send, withSession, type MediaImage, type PostAuthor } from './community-api';

export interface Page<T> { items: T[]; page: number; pageSize: number; total: number }
export interface Day { id: string; position: number; date: string; cityId: string; notes?: string; activities: string[] }
export interface Itinerary {
  id: string; title: string; owner: PostAuthor; countryCodes: string[]; startDate: string; days: Day[];
  visibility: 'Public' | 'Private'; moderationState: 'Visible' | 'Hidden';
  cloneAttribution: { originalAuthor: PostAuthor; sourceAuthor: PostAuthor } | null;
}
export interface Cost { amount: string; currency: string }
export interface Activity { id: string; name: string; description: string; time: string | null; attractionId: string | null; cost: Cost | null; images: MediaImage[] }
export interface BudgetEntry extends Cost { id: string; category: string; description?: string }
export interface Transport extends Cost { id: string; dayId: string; mode: string; fromCityId: string; toCityId: string }
export interface CategoryTotal { category: string; amount: string }
export interface BudgetSummary {
  currency: string; total: string; usingCachedRates: boolean; rateDate: string; categories: CategoryTotal[];
  days: { dayId: string; date: string; total: string; categories: CategoryTotal[] }[];
  cityGroups: { firstDayId: string; cityId: string; dayCount: number; checkInDate: string; checkOutDate: string; total: string }[];
}
export interface BookingLink extends Cost { id: string; dayId: string; bookingKind: 'Flight' | 'Hotel'; bookingReference: string | null; bookingStatus: string; countsInBudget: boolean }

export function save(method: 'POST' | 'PATCH' | 'DELETE', path: string, body: object, key?: string): Promise<unknown> {
  return withSession(() => send(method, path, body, key ? { 'Idempotency-Key': key } : {}));
}

export function field(data: FormData, name: string): string {
  const value = data.get(name);
  return typeof value === 'string' ? value.trim() : '';
}

export function filterQuery(data: FormData): string {
  const params = new URLSearchParams();
  for (const [key, value] of data) if (typeof value === 'string' && value.trim()) params.set(key, value.trim());
  return params.toString();
}

export async function referenceOptions(kind: ReferenceKind, signal: AbortSignal): Promise<ReferenceItem[]> {
  const first = await listReference(kind, 1, signal);
  const pages = Math.ceil(first.total / first.pageSize);
  const remaining = await Promise.all(Array.from({ length: Math.max(0, pages - 1) }, (_, index) => listReference(kind, index + 2, signal)));
  return [first, ...remaining].flatMap(page => page.items);
}
