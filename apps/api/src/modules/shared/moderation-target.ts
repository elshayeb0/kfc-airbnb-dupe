import type { TransactionScope } from '../../database/transaction';
import { ApiException } from '../../platform/http';
import type { Actor } from '../accounts/actor';

export interface TargetEvidence {
  readonly authorId: string;
  readonly plainText: string;
  readonly moderationState: 'Visible' | 'Hidden';
  readonly requiresReport: boolean;
}

/** GEN-09/10: a domain authorizes reports and applies moderation to its own content. */
export interface ModerationTarget {
  requireReportable(actor: Actor, targetId: string, scope: TransactionScope): Promise<void>;
  readModerationEvidence(actor: Actor, targetId: string, scope: TransactionScope | null): Promise<TargetEvidence | null>;
  hideForModeration(actor: Actor, targetId: string, scope: TransactionScope): Promise<boolean>;
  deleteForModeration(actor: Actor, targetId: string, now: Date, scope: TransactionScope): Promise<boolean>;
}

export function assertModerationAdministrator(actor: Actor): void {
  if (actor.role !== 'Administrator' || actor.status !== 'Active' || actor.mustChangePassword) {
    throw new ApiException(403, 'ROLE_FORBIDDEN', 'Only an administrator can moderate content');
  }
}
