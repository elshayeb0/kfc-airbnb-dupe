import { createHash } from 'node:crypto';
import { decidePostCreation, type CreationDecision } from './post-creation-rules';

export const reportTargetKinds = ['Post', 'Comment', 'Review', 'Itinerary'] as const;
export type ReportTargetKind = typeof reportTargetKinds[number];

/** GEN-09: the validated, normalized fields that identify one report request. */
export interface ReportCreationInput {
  readonly targetKind: ReportTargetKind;
  readonly targetId: string;
  readonly reason: string;
}

/** The stored facts of a previous report attempt; no response body is retained. */
export interface ReportCreationRecordFacts {
  readonly fingerprint: string;
  readonly expiresAt: Date;
  readonly reportId: string;
}

export type ReportCreationDecision =
  | { readonly kind: 'Create' }
  | { readonly kind: 'ReturnExisting'; readonly reportId: string }
  | { readonly kind: 'Conflict' }
  | { readonly kind: 'Gone' };

/** GEN-09: the target is part of the fingerprint, so one key cannot be replayed onto another item. */
export function reportCreationFingerprint(input: ReportCreationInput): string {
  return createHash('sha256').update(JSON.stringify({ targetKind: input.targetKind, targetId: input.targetId, reason: input.reason })).digest('hex');
}

/** GEN-09: the same retry rules as post creation: expired is new, changed is a conflict, a removed report is gone. */
export function decideReportCreation(record: ReportCreationRecordFacts | null, fingerprint: string, reportExists: boolean, now: Date): ReportCreationDecision {
  const decision: CreationDecision = decidePostCreation(
    record === null ? null : { fingerprint: record.fingerprint, expiresAt: record.expiresAt, postId: record.reportId },
    fingerprint, reportExists, now,
  );
  return decision.kind === 'ReturnExisting' ? { kind: 'ReturnExisting', reportId: decision.postId } : decision;
}
