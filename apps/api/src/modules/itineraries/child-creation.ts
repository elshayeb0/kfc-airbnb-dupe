import { createHash } from 'node:crypto';

/** ITN-10/14/16/21/27: the kinds of itinerary child created with an Idempotency-Key. */
export type ItineraryChildKind = 'Activity' | 'Budget' | 'Transport' | 'Clone' | 'BookingLink';

/** The stored facts of a previous child creation; no response body is retained. */
export interface ChildCreationRecordFacts {
  readonly fingerprint: string;
  readonly expiresAt: Date;
  readonly childId: string;
}

export type ChildCreationDecision =
  | { readonly kind: 'Create' }
  | { readonly kind: 'ReturnExisting'; readonly childId: string }
  | { readonly kind: 'Conflict' }
  | { readonly kind: 'Gone' };

/**
 * ITN-10/14/16: deterministic fingerprint of one validated, normalized child-creation request.
 * The caller passes the canonical fields in a fixed order, always including the parent itinerary (and day where the
 * route names one), so the same key on another parent is a changed request.
 */
export function childCreationFingerprint(kind: ItineraryChildKind, canonicalInput: Readonly<Record<string, string | null>>): string {
  return createHash('sha256').update(JSON.stringify({ kind, input: canonicalInput })).digest('hex');
}

/**
 * ITN-10/14/16: decide what a repeated child-creation request does.
 * No record, or an expired one, means a new child (the expired record must be replaced).
 * A changed fingerprint is a conflict even if the child was deleted.
 * The same fingerprint returns the existing child, or Gone once it has been deleted.
 */
export function decideChildCreation(record: ChildCreationRecordFacts | null, fingerprint: string, childExists: boolean, now: Date): ChildCreationDecision {
  if (record === null || record.expiresAt.getTime() <= now.getTime()) return { kind: 'Create' };
  if (record.fingerprint !== fingerprint) return { kind: 'Conflict' };
  return childExists ? { kind: 'ReturnExisting', childId: record.childId } : { kind: 'Gone' };
}
