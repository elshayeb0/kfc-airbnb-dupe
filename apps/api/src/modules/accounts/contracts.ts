import type { TransactionScope } from '../../database/transaction';
import type { AccountStatus, Role } from './actor';

export interface AccountEligibility {
  readonly accountId: string;
  readonly role: Role;
  readonly status: AccountStatus;
  readonly eligibilityEpoch: number;
  readonly mustChangePassword: boolean;
  /** ACC-02: false only for a traveller who still has to verify the email while the identity bonus is enabled. */
  readonly emailVerified: boolean;
}
export interface PublicAuthorSummary {
  readonly accountId: string;
  readonly displayName: string;
  readonly publicProfileVisible: boolean;
}
export interface PublicAuthorProfile {
  readonly accountId: string;
  readonly displayName: string;
  readonly joinedAt: Date;
}
export interface AccountReadOperations {
  readPublicAuthorProfile(accountId: string): Promise<PublicAuthorProfile>;
  guardBookingEligibility(accountId: string, acceptedEpoch: number, scope: TransactionScope): Promise<AccountEligibility>;
  guardNewBookingEligibility(accountId: string, acceptedEpoch: number, scope: TransactionScope): Promise<AccountEligibility>;
  readBookingEligibility(accountId: string): Promise<AccountEligibility>;
  guardPublicAuthor(accountId: string, scope: TransactionScope): Promise<PublicAuthorSummary | null>;
  readPublicAuthors(accountIds: readonly string[]): Promise<readonly PublicAuthorSummary[]>;
  findPublicAuthorIdsByName(searchText: string): Promise<readonly string[]>;
  readAccountStatus(accountId: string): Promise<'Active' | 'Suspended' | 'Deactivated' | null>;
}
/** ACC-12/16: public interaction attribution survives deactivation without exposing an author page. */
export function publicAuthorSummary(accountId: string, name: string, status: AccountStatus): PublicAuthorSummary {
  return { accountId, displayName: status === 'Deactivated' ? 'Deleted user' : name, publicProfileVisible: status !== 'Deactivated' };
}
/** ACC-12/15/16: every buyer must still be an eligible traveller at the captured epoch. */
export function isAcceptedTravellerEligible(account: AccountEligibility, acceptedEpoch: number): boolean {
  return account.role === 'RegisteredUser' && account.status === 'Active' && !account.mustChangePassword && account.eligibilityEpoch === acceptedEpoch;
}
