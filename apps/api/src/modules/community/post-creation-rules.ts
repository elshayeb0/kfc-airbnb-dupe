import { createHash } from 'node:crypto';

const millisecondsPerDay: number = 24 * 60 * 60 * 1000;

/** BLG-01: how long an idempotency record guarantees deduplication. */
export const creationRecordRetentionDays: number = 30;

/** BLG-01: the validated and already normalized fields that identify one post-creation request. */
export interface PostCreationInput {
  readonly title: string;
  readonly body: string;
  readonly tags: readonly string[];
  readonly publicationStatus: 'Draft' | 'Published';
}

/** The stored facts of a previous creation attempt; no response body is retained. */
export interface CreationRecordFacts {
  readonly fingerprint: string;
  readonly expiresAt: Date;
  readonly postId: string;
}

export type CreationDecision =
  | { readonly kind: 'Create' }
  | { readonly kind: 'ReturnExisting'; readonly postId: string }
  | { readonly kind: 'Conflict' }
  | { readonly kind: 'Gone' };

/**
 * BLG-01: deterministic fingerprint of the normalized creation input, so a retry with the same
 * Idempotency-Key can be told apart from a changed request. Tag order is not significant.
 */
export function postCreationFingerprint(input: PostCreationInput): string {
  const canonical: string = JSON.stringify({
    title: input.title,
    body: input.body,
    tags: [...input.tags].sort(),
    publicationStatus: input.publicationStatus,
  });
  return createHash('sha256').update(canonical).digest('hex');
}

/** BLG-01: expiry derives from the server-selected creation instant; the client never supplies a clock. */
export function creationRecordExpiry(createdAt: Date): Date {
  return new Date(createdAt.getTime() + creationRecordRetentionDays * millisecondsPerDay);
}

/**
 * BLG-01: decide what a POST /api/posts retry does.
 * No record, or an expired one, means a new creation (the expired record must be replaced).
 * A changed fingerprint is a conflict even if the post was deleted.
 * The same fingerprint returns the existing post, or Gone once it has been deleted.
 */
export function decidePostCreation(record: CreationRecordFacts | null, fingerprint: string, postExists: boolean, now: Date): CreationDecision {
  if (record === null || record.expiresAt.getTime() <= now.getTime()) return { kind: 'Create' };
  if (record.fingerprint !== fingerprint) return { kind: 'Conflict' };
  return postExists ? { kind: 'ReturnExisting', postId: record.postId } : { kind: 'Gone' };
}