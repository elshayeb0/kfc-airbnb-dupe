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

/** Activities, budget entries and transport costs all belong to one itinerary; this slice only needs that link. */
export interface ItineraryChildRecord {
  _id: Types.ObjectId;
  itineraryId: Types.ObjectId;
}