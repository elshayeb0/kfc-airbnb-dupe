import { createHash } from 'node:crypto';
import { decidePostCreation, type CreationDecision } from './post-creation-rules';

/** BLG-05: the validated, normalized fields that identify one comment-creation request. */
export interface CommentCreationInput {
  readonly postId: string;
  readonly body: string;
}

/** The stored facts of a previous comment-creation attempt; no response body is retained. */
export interface CommentCreationRecordFacts {
  readonly fingerprint: string;
  readonly expiresAt: Date;
  readonly commentId: string;
}

export type CommentCreationDecision =
  | { readonly kind: 'Create' }
  | { readonly kind: 'ReturnExisting'; readonly commentId: string }
  | { readonly kind: 'Conflict' }
  | { readonly kind: 'Gone' };

/** BLG-05: the target post is part of the fingerprint, so one key cannot be replayed onto another post. */
export function commentCreationFingerprint(input: CommentCreationInput): string {
  return createHash('sha256').update(JSON.stringify({ postId: input.postId, body: input.body })).digest('hex');
}

/** BLG-05: the same retry rules as post creation: expired is new, changed is a conflict, deleted is gone. */
export function decideCommentCreation(record: CommentCreationRecordFacts | null, fingerprint: string, commentExists: boolean, now: Date): CommentCreationDecision {
  const decision: CreationDecision = decidePostCreation(
    record === null ? null : { fingerprint: record.fingerprint, expiresAt: record.expiresAt, postId: record.commentId },
    fingerprint, commentExists, now,
  );
  return decision.kind === 'ReturnExisting' ? { kind: 'ReturnExisting', commentId: decision.postId } : decision;
}
