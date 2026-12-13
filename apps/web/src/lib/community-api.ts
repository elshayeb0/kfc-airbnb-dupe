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
  images: MediaImage[];
  itinerary: { id: string; title: string; countryCodes: string[]; startDate: string; dayCount: number } | null;
  comments: CommentPage;
  likedByMe: boolean;
}

export interface FeedFilter {
  keyword: string;
  page: number;
}

export interface MediaImage {
  id: string;
  url: string;
  mimeType: 'image/jpeg' | 'image/png';
  byteSize: number;
}

export async function getJson(path: string, signal: AbortSignal): Promise<unknown> {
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
  return await withSession(() => getJson(`/posts/${encodeURIComponent(id)}`, signal)) as PostDetail;
}

export type PublicationStatus = 'Draft' | 'Published';

export interface PostInput {
  title: string;
  body: string;
  tags: string[];
  publicationStatus: PublicationStatus;
}

export type PostChanges = Partial<PostInput>;

/** The route rejected an expired access cookie before any effect, so one refresh and one retry are safe. */
export async function withSession<T>(request: () => Promise<T>): Promise<T> {
  try {
    return await request();
  } catch (error: unknown) {
    if (!(error instanceof ApiError) || error.code !== 'ACCESS_EXPIRED') throw error;
    await currentActor();
    return await request();
  }
}

export async function send(method: 'POST' | 'PATCH' | 'DELETE', path: string, payload: object, headers: Record<string, string>): Promise<unknown> {
  const response: Response = await fetch(`/api${path}`, {
    method, credentials: 'same-origin', cache: 'no-store',
    headers: { 'Content-Type': 'application/json', ...headers },
    body: JSON.stringify(payload),
  });
  return readResponse(response);
}

/** BLG-08: comma-separated tags; empty pieces are dropped and the API trims, lowercases and checks the rest. */
export function parseTags(text: string): string[] {
  return text.split(',').map((tag: string): string => tag.trim()).filter((tag: string): boolean => tag !== '');
}

/**
 * BLG-01: the caller keeps one Idempotency-Key per form until it succeeds,
 * so a double submit or a retry after a lost response never creates a second post.
 */
export async function createPost(input: PostInput, idempotencyKey: string): Promise<PostDetail> {
  return await withSession(() => send('POST', '/posts', input, { 'Idempotency-Key': idempotencyKey })) as PostDetail;
}

/** BLG-03: the signed-in author's own drafts, published and hidden posts. */
export async function listMyPosts(page: number, signal: AbortSignal): Promise<PostPage> {
  return await withSession(() => getJson(`/posts/mine?page=${page}`, signal)) as PostPage;
}

/** BLG-04/08: only changed fields are sent; the server keeps the first publication date and moderation state. */
export async function updatePost(id: string, changes: PostChanges): Promise<PostDetail> {
  return await withSession(() => send('PATCH', `/posts/${encodeURIComponent(id)}`, changes, {})) as PostDetail;
}

/** BLG-04: deletion needs the explicit confirmation the API requires. */
export async function deletePost(id: string): Promise<void> {
  await withSession(() => send('DELETE', `/posts/${encodeURIComponent(id)}`, { confirmed: true }, {}));
}

export interface LikeResult {
  liked: boolean;
  likeCount: number;
}

export type ReportTargetKind = 'Post' | 'Comment' | 'Review' | 'Itinerary';

/** BLG-06: liking twice keeps one like; the key is required by the contract but a repeat is harmless either way. */
export async function likePost(id: string): Promise<LikeResult> {
  return await withSession(() => send('POST', `/posts/${encodeURIComponent(id)}/like`, {}, { 'Idempotency-Key': crypto.randomUUID() })) as LikeResult;
}

/** BLG-06: unliking a post that is not liked still answers liked false. */
export async function unlikePost(id: string): Promise<LikeResult> {
  return await withSession(() => send('DELETE', `/posts/${encodeURIComponent(id)}/like`, {}, {})) as LikeResult;
}

/** BLG-05: visible comments, oldest first, ten per page. */
export async function listComments(postId: string, page: number, signal: AbortSignal): Promise<CommentPage> {
  return await withSession(() => getJson(`/posts/${encodeURIComponent(postId)}/comments?page=${page}`, signal)) as CommentPage;
}

/** BLG-05: the caller keeps one Idempotency-Key per comment form until it succeeds. */
export async function createComment(postId: string, body: string, idempotencyKey: string): Promise<PostComment> {
  return await withSession(() => send('POST', `/posts/${encodeURIComponent(postId)}/comments`, { body }, { 'Idempotency-Key': idempotencyKey })) as PostComment;
}

/** BLG-07: edit the own comment's text. */
export async function updateComment(id: string, body: string): Promise<PostComment> {
  return await withSession(() => send('PATCH', `/comments/${encodeURIComponent(id)}`, { body }, {})) as PostComment;
}

/** BLG-07: delete the own comment with the explicit confirmation the API requires. */
export async function deleteComment(id: string): Promise<void> {
  await withSession(() => send('DELETE', `/comments/${encodeURIComponent(id)}`, { confirmed: true }, {}));
}

/** GEN-09: one report per item; the caller keeps one Idempotency-Key per open report form. */
export async function reportContent(targetKind: ReportTargetKind, targetId: string, reason: string, idempotencyKey: string): Promise<void> {
  await withSession(() => send('POST', '/reports', { targetKind, targetId, reason }, { 'Idempotency-Key': idempotencyKey }));
}
