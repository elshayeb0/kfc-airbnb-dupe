import type { Types } from 'mongoose';

/** Stored shape of one embedded itinerary day; its number and date are derived, never stored. */
export interface ItineraryDayRecord {
  _id: Types.ObjectId;
  cityId: string;
  notes?: string;
}

/** Stored root creator and immediate source of a clone (ITN-25/26). */
export interface CloneAttributionRecord {
  originalItineraryId: Types.ObjectId;
  originalAuthorId: Types.ObjectId;
  sourceItineraryId: Types.ObjectId;
  sourceAuthorId: Types.ObjectId;
  authorName: string;
}

export interface ItineraryRecord {
  _id: Types.ObjectId;
  ownerId: Types.ObjectId;
  title: string;
  countryCodes: string[];
  startDate: string;
  days: ItineraryDayRecord[];
  visibility: 'Private' | 'Public';
  moderationState: 'Visible' | 'Hidden';
  cloneAttribution: CloneAttributionRecord | null;
  revision: number;
  createdAt: Date;
  updatedAt: Date;
}

/** ITN-01: one idempotency record per owner and Idempotency-Key; it keeps no response body. */
export interface CreationRecordRecord {
  _id: Types.ObjectId;
  ownerId: Types.ObjectId;
  idempotencyKey: string;
  fingerprint: string;
  itineraryId: Types.ObjectId;
  expiresAt: Date;
  createdAt: Date;
}
/** ITN-05: one idempotency record per owner and Idempotency-Key for adding a day; it keeps no response body. */
export interface DayCreationRecordRecord {
  _id: Types.ObjectId;
  ownerId: Types.ObjectId;
  idempotencyKey: string;
  fingerprint: string;
  itineraryId: Types.ObjectId;
  dayId: Types.ObjectId;
  expiresAt: Date;
  createdAt: Date;
}

/** ITN-10/14/16: one idempotency record per owner, child kind and Idempotency-Key; it keeps no response body. */
export interface ChildCreationRecordRecord {
  _id: Types.ObjectId;
  ownerId: Types.ObjectId;
  kind: 'Activity' | 'Budget' | 'Transport' | 'Clone' | 'BookingLink';
  idempotencyKey: string;
  fingerprint: string;
  itineraryId: Types.ObjectId;
  childId: Types.ObjectId;
  expiresAt: Date;
  createdAt: Date;
}

/** Activities, budget entries and transport costs all belong to one itinerary and one of its days. */
export interface ItineraryChildRecord {
  _id: Types.ObjectId;
  itineraryId: Types.ObjectId;
  dayId: Types.ObjectId;
}

/** An original amount kept exactly as entered (ITN-14). */
export interface CostRecord {
  amount: Types.Decimal128;
  currency: string;
}

/** ITN-14: the explicit budget categories; activity costs and intercity transport are separate records. */
export type BudgetCategory = 'Food' | 'Accommodation' | 'LocalTransport' | 'Activities';

/** ITN-14: stored budget entry with its original amount and currency. */
export interface BudgetRecord extends ItineraryChildRecord {
  category: BudgetCategory;
  amount: Types.Decimal128;
  currency: string;
  description?: string;
  createdAt: Date;
  updatedAt: Date;
}

/** ITN-16: stored intercity transport cost with its original amount and currency. */
export interface TransportRecord extends ItineraryChildRecord {
  mode: string;
  fromCityId: string;
  toCityId: string;
  amount: Types.Decimal128;
  currency: string;
  createdAt: Date;
  updatedAt: Date;
}

/** ITN-18: one cached USD-based rate snapshot; rates are units of each currency per one USD. */
export interface ExchangeRateSnapshotRecord {
  _id: Types.ObjectId;
  baseCurrency: 'USD';
  cacheDay: string;
  rateDate: Date;
  rates: Map<string, Types.Decimal128> | Record<string, Types.Decimal128>;
  fetchedAt: Date;
  provider: 'FXRatesAPI';
}

/** ITN-18: the shared once-per-UTC-day refresh claim; the lease token fences a holder whose lease has expired. */
export interface FxRefreshClaimRecord {
  _id: string;
  state: 'Ready' | 'Refreshing' | 'Succeeded' | 'Failed';
  leaseToken?: string;
  leaseUntil?: Date;
  attemptCount: number;
  nextAttemptAt?: Date;
  snapshotId?: Types.ObjectId;
  lastErrorCode?: string;
  createdAt: Date;
  updatedAt: Date;
}

/** ITN-10: stored activity. Time, cost and attraction are optional; images are associated by the shared media capability. */
export interface ActivityRecord extends ItineraryChildRecord {
  name: string;
  description: string;
  time?: string;
  cost?: CostRecord;
  attractionId?: string;
  imageAssetIds: Types.ObjectId[];
  createdAt: Date;
  updatedAt: Date;
}

/** ITN-27: a stored link from an itinerary day to an owner-held Flight or Hotel booking (reference only). */
export interface BookingLinkRecord extends ItineraryChildRecord {
  ownerId: Types.ObjectId;
  bookingKind: 'Flight' | 'Hotel';
  bookingId: Types.ObjectId;
  createdAt: Date;
}
