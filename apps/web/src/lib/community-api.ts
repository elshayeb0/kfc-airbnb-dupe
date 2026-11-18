import { ApiError, currentActor, readResponse } from './api';

export interface PostAuthor {
  id: string | null;
  name: string;
}

export interface PostSummary {
  id: string;
  author: PostAuthor;
  title: string;
  excerpt: string;
  tags: string[];
  publicationStatus: 'Draft' | 'Published';
  moderationState: 'Visible' | 'Hidden';
  publishedAt: string | null;
  updatedAt: string;
  likeCount: number;
  commentCount: number;
}

export interface PostPage {
  items: PostSummary[];
  page: number;
  pageSize: number;
  total: number;
}

export interface PostComment {
  id: string;
  postId: string;
  author: PostAuthor;
  body: string;
  createdAt: string;
  updatedAt: string;
}

export interface CommentPage {
  items: PostComment[];
  page: number;
  pageSize: number;
  total: number;
}

export interface PostDetail {
  summary: PostSummary;
  body: string;
  images: unknown[];
  comments: CommentPage;
  likedByMe: boolean;
}

export interface FeedFilter {
  keyword: string;
  page: number;
}

async function getJson(path: string, signal: AbortSignal): Promise<unknown> {
  const response: Response = await fetch(`/api${path}`, { signal, cache: 'no-store', credentials: 'same-origin' });
  return readResponse(response);
}

/** BLG-02/09: the public ranked feed; a blank keyword means no keyword filter. */
export async function listPosts(filter: FeedFilter, signal: AbortSignal): Promise<PostPage> {
  const query: URLSearchParams = new URLSearchParams({ page: String(filter.page) });
  if (filter.keyword.trim() !== '') query.set('keyword', filter.keyword.trim());
  return await getJson(`/posts?${query.toString()}`, signal) as PostPage;
}

/** BLG-08: the clickable tag page with the feed's visibility and ranking. */
export async function listTagPosts(tag: string, page: number, signal: AbortSignal): Promise<PostPage> {
  return await getJson(`/tags/${encodeURIComponent(tag)}/posts?page=${page}`, signal) as PostPage;
}

/**
 * BLG-02: one post. The route reads an optional session, so an expired access cookie is 401 rather than a guest read;
 * the shared session refresh runs once and the read is retried, never looped.
 */
export async function getPost(id: string, signal: AbortSignal): Promise<PostDetail> {
  const path: string = `/posts/${encodeURIComponent(id)}`;
  try {
    return await getJson(path, signal) as PostDetail;
  } catch (error: unknown) {
    if (!(error instanceof ApiError) || error.code !== 'ACCESS_EXPIRED') throw error;
    await currentActor();
    return await getJson(path, signal) as PostDetail;
  }
}
