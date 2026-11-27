import { createHash } from 'node:crypto';

/** BON-02: the two kinds of saved target the workbook names: hotels and public itineraries. */
export const favouriteKinds = ['Hotel', 'Itinerary'] as const;
export type FavouriteKind = typeof favouriteKinds[number];

/** BON-02: the contract's fixed page size for GET /favourites. */
export const favouritePageSize = 10 as const;

/** BON-02: how long an idempotency record guarantees deduplication (the project's creation-record retention). */
export const favouriteCreationRetentionDays: number = 30;
const millisecondsPerDay: number = 24 * 60 * 60 * 1000;

/** BON-02: the validated input that identifies one save request. */
export interface FavouriteTarget {
  readonly kind: FavouriteKind;
  readonly targetId: string;
}

/** BON-02: the stored facts of an earlier save with the same owner and key. */
export interface CreationFacts {
  readonly fingerprint: string;
  readonly expiresAt: Date;
  readonly favouriteId: string;
}

export type CreationDecision =
  | { readonly kind: 'Create' }
  | { readonly kind: 'ReturnExisting'; readonly favouriteId: string }
  | { readonly kind: 'Conflict' }
  | { readonly kind: 'Removed' };

/** BON-02: a deterministic fingerprint of the canonical input; the id is compared case-insensitively. */
export function favouriteFingerprint(target: FavouriteTarget): string {
  return createHash('sha256').update(JSON.stringify({ kind: target.kind, targetId: target.targetId.toLowerCase() })).digest('hex');
}

/** BON-02: expiry derives from the server-selected creation instant; the client never supplies a clock. */
export function favouriteCreationExpiry(createdAt: Date): Date {
  return new Date(createdAt.getTime() + favouriteCreationRetentionDays * millisecondsPerDay);
}

/**
 * BON-02: what a POST /favourites retry does. No record, or an expired one, saves anew. A different fingerprint is a
 * conflict. The same fingerprint replays the stored favourite, or is a conflict ('Removed') once it was deleted, because
 * the key's one effect has already happened and must not be repeated.
 */
export function decideFavouriteCreation(record: CreationFacts | null, fingerprint: string, favouriteExists: boolean, now: Date): CreationDecision {
  if (record === null || record.expiresAt.getTime() <= now.getTime()) return { kind: 'Create' };
  if (record.fingerprint !== fingerprint) return { kind: 'Conflict' };
  return favouriteExists ? { kind: 'ReturnExisting', favouriteId: record.favouriteId } : { kind: 'Removed' };
}

/** BON-02: one page of an already filtered, already ordered list; total counts every visible entry. */
export function pageOf<Item>(items: readonly Item[], page: number): { readonly items: readonly Item[]; readonly total: number } {
  const start: number = (page - 1) * favouritePageSize;
  return { items: start >= items.length ? [] : items.slice(start, start + favouritePageSize), total: items.length };
}

/** BON-02: split ids into bounded batches for the owning domains' reads. */
export function chunks<Item>(items: readonly Item[], size: number): Item[][] {
  const result: Item[][] = [];
  for (let start = 0; start < items.length; start += size) result.push(items.slice(start, start + size));
  return result;
}
