import type { AttachedItineraryView } from './attached-itinerary';
import type { CommentRecord, PostRecord } from './persistence/post.records';
import { makeExcerpt } from './post-rules';

/** The contract fixes every post and comment page at ten items. */
export const postPageSize: number = 10;

export interface AuthorView {
  readonly id: string | null;
  readonly name: string;
}

export interface PostSummaryView {
  readonly id: string;
  readonly author: AuthorView;
  readonly title: string;
  readonly excerpt: string;
  readonly tags: readonly string[];
  readonly publicationStatus: 'Draft' | 'Published';
  readonly moderationState: 'Visible' | 'Hidden';
  readonly publishedAt: string | null;
  readonly updatedAt: string;
  readonly likeCount: number;
  readonly commentCount: number;
}

export interface CommentView {
  readonly id: string;
  readonly postId: string;
  readonly author: AuthorView;
  readonly body: string;
  readonly createdAt: string;
  readonly updatedAt: string;
}

export interface CommentPageView {
  readonly items: readonly CommentView[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
}

export interface PostPageView {
  readonly items: readonly PostSummaryView[];
  readonly page: number;
  readonly pageSize: number;
  readonly total: number;
}

export interface MediaView {
  readonly id: string;
  readonly url: string;
  readonly mimeType: 'image/jpeg' | 'image/png';
  readonly byteSize: number;
}

export interface PostView {
  readonly summary: PostSummaryView;
  readonly body: string;
  readonly images: readonly MediaView[];
  readonly comments: CommentPageView;
  readonly likedByMe: boolean;
  /** BLG-13: the attached itinerary's public summary while it is currently public, otherwise null. */
  readonly itinerary: AttachedItineraryView | null;
}

/** BLG-01/02: the summary shape shared by detail, feed, own list and author page. */
export function toPostSummaryView(record: PostRecord, author: AuthorView, likeCount: number, commentCount: number): PostSummaryView {
  return {
    id: record._id.toHexString(), author, title: record.title, excerpt: makeExcerpt(record.body), tags: [...record.tags],
    publicationStatus: record.publicationStatus, moderationState: record.moderationState,
    publishedAt: record.publishedAt === null ? null : record.publishedAt.toISOString(),
    updatedAt: record.updatedAt.toISOString(), likeCount, commentCount,
  };
}

export function toCommentView(record: CommentRecord, author: AuthorView): CommentView {
  return {
    id: record._id.toHexString(), postId: record.postId.toHexString(), author, body: record.body,
    createdAt: record.createdAt.toISOString(), updatedAt: record.updatedAt.toISOString(),
  };
}