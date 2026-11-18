'use client';

import { useEffect, useState, type ReactElement } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { ApiError } from '../../lib/api';
import { getPost, type PostComment, type PostDetail } from '../../lib/community-api';
import { ErrorMessage, errorMessage } from '../foundation/error-message';
import { DeletePostButton } from './delete-post-button';
import { formatDate, PostMeta, TagLinks } from './post-parts';
import { useActor, type ActorState } from './use-actor';

type LoadState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'notFound' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'ready'; readonly post: PostDetail };

/** BLG-02: plain text keeps the author's line breaks as paragraphs; nothing is rendered as HTML. */
function paragraphs(text: string): string[] {
  return text.split(/\n{2,}/).map((part: string): string => part.trim()).filter((part: string): boolean => part !== '');
}

function CommentItem({ comment }: { comment: PostComment }): ReactElement {
  return <li className="comment">
    <p className="post-meta"><strong>{comment.author.name}</strong><span>{formatDate(comment.createdAt)}</span></p>
    <p className="comment-body">{comment.body}</p>
  </li>;
}

/** BLG-02: one post with body, tags, counts and its first page of visible comments, oldest first. */
export function PostView({ id }: { id: string }): ReactElement {
  const [state, setState] = useState<LoadState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState<number>(0);
  const session: ActorState = useActor();
  const router = useRouter();

  useEffect((): (() => void) => {
    const controller: AbortController = new AbortController();
    async function run(): Promise<void> {
      setState({ kind: 'loading' });
      try {
        const post: PostDetail = await getPost(id, controller.signal);
        if (!controller.signal.aborted) setState({ kind: 'ready', post });
      } catch (cause: unknown) {
        if (controller.signal.aborted) return;
        // A missing post and one this reader may not see are the same 404 by design.
        if (cause instanceof ApiError && (cause.status === 404 || cause.status === 400)) setState({ kind: 'notFound' });
        else setState({ kind: 'failed', message: errorMessage(cause) });
      }
    }
    void run();
    return (): void => controller.abort();
  }, [id, attempt]);

  if (state.kind === 'loading') return <section className="panel"><p role="status" className="muted">Loading story…</p></section>;
  if (state.kind === 'notFound') {
    return <section className="panel" aria-labelledby="missing-title">
      <h1 id="missing-title" className="page-title">Post not found</h1>
      <p className="muted">This story does not exist or is not available to you.</p>
      <Link href="/posts">Back to all stories</Link>
    </section>;
  }
  if (state.kind === 'failed') {
    return <section className="panel"><ErrorMessage message={state.message} /><button className="secondary" onClick={(): void => setAttempt(attempt + 1)}>Retry</button></section>;
  }
  const { post } = state;
  const isAuthor: boolean = session.kind === 'signedIn' && post.summary.author.id === session.actor.id;
  return <article className="panel post-detail" aria-labelledby="post-title">
    <Link className="back-link" href="/posts">← All stories</Link>
    {isAuthor && <div className="action-row author-actions">
      <Link className="button-link" href={`/posts/${post.summary.id}/edit`}>Edit</Link>
      <DeletePostButton id={post.summary.id} title={post.summary.title} onDeleted={(): void => router.push('/posts/mine')} />
    </div>}
    {post.summary.moderationState === 'Hidden' && <p className="notice">Hidden by moderation: only you and administrators can see this story.</p>}
    {post.summary.publicationStatus === 'Draft' && <p className="notice">Draft: only you can see this story.</p>}
    <h1 id="post-title" className="page-title">{post.summary.title}</h1>
    <PostMeta post={post.summary} />
    <TagLinks tags={post.summary.tags} />
    <div className="post-body">{paragraphs(post.body).map((part: string, index: number): ReactElement => <p key={index}>{part}</p>)}</div>
    <section className="comments" aria-labelledby="comments-title">
      <h2 id="comments-title">Comments</h2>
      {post.comments.total === 0
        ? <p className="muted">No comments yet.</p>
        : <>
          <ol className="comment-list">{post.comments.items.map((comment: PostComment): ReactElement => <CommentItem key={comment.id} comment={comment} />)}</ol>
          {post.comments.total > post.comments.items.length && <p className="muted">Showing the first {post.comments.items.length} of {post.comments.total} comments.</p>}
        </>}
    </section>
  </article>;
}
