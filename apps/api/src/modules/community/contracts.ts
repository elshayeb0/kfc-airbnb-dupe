import type { TransactionScope } from '../../database/transaction';
export interface PublicContentEligibility {
  readonly publicationStatus: 'Draft' | 'Published';
  readonly moderationState: 'Visible' | 'Hidden';
  readonly authorStatus: 'Active' | 'Suspended' | 'Deactivated';
}
export interface PublicPostSummary {
  readonly postId: string;
  readonly authorId: string;
  readonly title: string;
  readonly publishedAt: string;
  readonly publiclyVisibleCommentCount: number;
  readonly likeCount: number;
}
export interface OwnedCommentSummary {
  readonly commentId: string;
  readonly body: string;
  readonly moderationState: 'Visible' | 'Hidden';
}
export interface CommunityReadOperations {
  readPublicPost(postId: string): Promise<PublicPostSummary>;
  readOwnComment(authorId: string, commentId: string, scope: TransactionScope): Promise<OwnedCommentSummary>;
}
/** BLG-01/07, ACC-12/16, GEN-10: public lists/details apply the same current author and moderation visibility. */
export function isContentPubliclyVisible(content: PublicContentEligibility): boolean {
  return content.publicationStatus === 'Published' && content.moderationState === 'Visible' && content.authorStatus !== 'Deactivated';
}
