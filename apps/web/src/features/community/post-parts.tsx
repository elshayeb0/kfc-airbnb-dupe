import type { ReactElement } from 'react';
import Link from 'next/link';
import type { PostSummary } from '../../lib/community-api';

const dateFormat: Intl.DateTimeFormat = new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric', timeZone: 'UTC' });

/** Dates are shown in UTC so every reader sees the same calendar day. */
export function formatDate(instant: string): string {
  return dateFormat.format(new Date(instant));
}

function plural(count: number, word: string): string {
  return `${count} ${word}${count === 1 ? '' : 's'}`;
}

/** BLG-08: every tag links to its exact tag page. */
export function TagLinks({ tags }: { tags: readonly string[] }): ReactElement | null {
  if (tags.length === 0) return null;
  return <ul className="tag-list" aria-label="Tags">
    {tags.map((tag: string): ReactElement => <li key={tag}><Link className="tag-link" href={`/tags/${encodeURIComponent(tag)}`}>#{tag}</Link></li>)}
  </ul>;
}

/** BLG-02/09: author, first publication date and visible like and comment counts. */
export function PostMeta({ post }: { post: PostSummary }): ReactElement {
  return <p className="post-meta">
    <span>By {post.author.id ? <Link href={`/authors/${post.author.id}`}>{post.author.name}</Link> : post.author.name}</span>
    {post.publishedAt !== null && <time dateTime={post.publishedAt}>{formatDate(post.publishedAt)}</time>}
    <span>{plural(post.likeCount, 'like')}</span>
    <span>{plural(post.commentCount, 'comment')}</span>
  </p>;
}

export function PostCard({ post }: { post: PostSummary }): ReactElement {
  return <article className="post-card aero-optical" data-aero-material="panel">
    <h3><Link href={`/posts/${post.id}`}>{post.title}</Link></h3>
    <PostMeta post={post} />
    <p className="post-excerpt">{post.excerpt}</p>
    <TagLinks tags={post.tags} />
  </article>;
}
