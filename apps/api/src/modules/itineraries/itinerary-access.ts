import { BadRequestException } from '@nestjs/common';
import type { ClientSession, Model, Types } from 'mongoose';
import { ApiException } from '../../platform/http';
import type { Actor } from '../accounts/actor';
import type { ItineraryRecord } from './persistence/itinerary.records';

/** ITN-01/GEN-13: only an active registered traveller owns itineraries; an administrator role grants nothing here. */
export function assertTraveller(actor: Actor): void {
  if (actor.role !== 'RegisteredUser' || actor.status !== 'Active' || actor.mustChangePassword) {
    throw new ApiException(403, 'ROLE_FORBIDDEN', 'Only a registered traveller can manage itineraries');
  }
}

/** ITN-01: the contract allows an Idempotency-Key of 1 to 128 characters after trimming. */
export function normalizeIdempotencyKey(value: string): string {
  const key: string = value.trim();
  if (key.length < 1 || key.length > 128) {
    throw new BadRequestException({ message: 'Request validation failed', fieldErrors: [{ field: 'Idempotency-Key', code: 'length', message: 'Idempotency-Key must be 1 to 128 characters' }] });
  }
  return key;
}

/**
 * ITN-07/10/14/16 (Ziad's PR #42 rule): a delete needs explicit confirmation, enforced by the owning operation so that
 * non-HTTP callers cannot skip it. `subject` names what is deleted, for example "an activity".
 */
export function assertDeletionConfirmed(confirmation: { readonly confirmed: boolean } | undefined, subject: string): void {
  if (confirmation?.confirmed !== true) {
    throw new BadRequestException({
      message: 'Request validation failed',
      fieldErrors: [{ field: 'confirmed', code: 'required', message: `Explicit confirmation is required to delete ${subject}` }],
    });
  }
}

/** MongoDB reports a unique-index violation with code 11000. */
export function isDuplicateKey(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'code' in error && error.code === 11000;
}

/**
 * ITN-10/14/16: parent guard for every child write. It increments the owned itinerary's revision, and when a day is
 * named it also requires that day to exist. The write makes a concurrent day or itinerary change collide with this
 * transaction, so a child can never be written for a day that another transaction is deleting at the same moment.
 */
export async function guardOwnedParent(
  itineraries: Model<ItineraryRecord>, ownerId: Types.ObjectId, itineraryId: Types.ObjectId, dayId: Types.ObjectId | null, session: ClientSession,
): Promise<ItineraryRecord> {
  const filter = dayId === null ? { _id: itineraryId, ownerId } : { _id: itineraryId, ownerId, 'days._id': dayId };
  const guarded: ItineraryRecord | null = await itineraries.findOneAndUpdate(filter, { $inc: { revision: 1 } }, { session, returnDocument: 'after' }).lean<ItineraryRecord>().exec();
  if (guarded !== null) return guarded;
  const parent: ItineraryRecord | null = await itineraries.findOne({ _id: itineraryId, ownerId }).session(session).lean<ItineraryRecord>().exec();
  throw new ApiException(404, 'NOT_FOUND', parent === null ? 'Itinerary not found' : 'Day not found');
}

/** ITN-10/14/16: owner read of a parent itinerary, optionally requiring one of its days. */
export async function readOwnedParent(
  itineraries: Model<ItineraryRecord>, ownerId: Types.ObjectId, itineraryId: Types.ObjectId, dayId: Types.ObjectId | null, session: ClientSession | null,
): Promise<ItineraryRecord> {
  const parent: ItineraryRecord | null = await itineraries.findOne({ _id: itineraryId, ownerId }).session(session).lean<ItineraryRecord>().exec();
  if (parent === null) throw new ApiException(404, 'NOT_FOUND', 'Itinerary not found');
  if (dayId !== null && !parent.days.some((day): boolean => day._id.equals(dayId))) throw new ApiException(404, 'NOT_FOUND', 'Day not found');
  return parent;
}

/** GEN-05: every child list is a page of ten. */
export const childPageSize: number = 10;

export interface ChildPage<View> {
  readonly items: readonly View[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
}
