import type { PublicAuthorSummary } from '../accounts/contracts';
import type { AccountsService } from '../accounts/accounts.service';
import type { AuthorView } from './itinerary-view';

/** ITN-21: public author views keyed by account ID (hexadecimal). */
export type AuthorDirectory = ReadonlyMap<string, AuthorView>;

/** ITN-21/ACC-16: a deactivated author keeps the "Deleted user" label from Accounts and exposes no account ID. */
export function toAuthorView(summary: PublicAuthorSummary): AuthorView {
  return { id: summary.publicProfileVisible ? summary.accountId : null, name: summary.displayName };
}

/** ITN-21: read the current public names of the given authors through Accounts' narrow read operation. */
export async function readAuthorDirectory(accounts: AccountsService, accountIds: readonly string[]): Promise<AuthorDirectory> {
  const unique: string[] = [...new Set(accountIds)];
  if (unique.length === 0) return new Map();
  const summaries: readonly PublicAuthorSummary[] = await accounts.readPublicAuthors(unique);
  return new Map(summaries.map((summary: PublicAuthorSummary): [string, AuthorView] => [summary.accountId, toAuthorView(summary)]));
}

/** ITN-21: true when Accounts reports the author as active enough to keep public content visible (not deactivated). */
export function isPublicAuthor(summary: PublicAuthorSummary): boolean {
  return summary.publicProfileVisible;
}
