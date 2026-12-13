'use client';

import { useEffect, useState, type ReactElement } from 'react';
import Link from 'next/link';
import { Breadcrumb } from '../../components/ui/breadcrumb';
import { useRouter } from 'next/navigation';
import { ApiError } from '../../lib/api';
import { getPost, type LikeResult, type PostDetail } from '../../lib/community-api';
import { ErrorMessage, errorMessage } from '../foundation/error-message';
import { CommentSection, type CommentAccess } from './comment-section';
import { DeletePostButton } from './delete-post-button';
import { LikeButton } from './like-button';
import { PostMeta, TagLinks } from './post-parts';
import { ReportForm } from './report-form';
import { StoryPhotoGallery } from './story-photo-gallery';
import { canWriteStories, useActor, type ActorState } from './use-actor';

type LoadState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'notFound' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'ready'; readonly post: PostDetail };

/** BLG-02: plain text keeps the author's line breaks as paragraphs; nothing is rendered as HTML. */
function paragraphs(text: string): string[] {
  return text.split(/\n{2,}/).map((part: string): string => part.trim()).filter((part: string): boolean => part !== '');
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
  const isPublic: boolean = post.summary.publicationStatus === 'Published' && post.summary.moderationState === 'Visible';
  // BLG-05/06, GEN-09: new likes, comments and reports need a public post and a registered traveller.
  const access: CommentAccess = !isPublic ? { kind: 'readOnly' }
    : session.kind === 'signedIn' && canWriteStories(session.actor) ? { kind: 'interactive', viewerId: session.actor.id }
    : session.kind === 'signedOut' ? { kind: 'signInPrompt' } : { kind: 'readOnly' };
  // Functional updates, so a like and a comment finishing close together never overwrite each other's count.
  const update = (summary: Partial<PostDetail['summary']>, likedByMe: boolean | null): void => setState((previous: LoadState): LoadState => previous.kind !== 'ready' ? previous
    : { kind: 'ready', post: { ...previous.post, likedByMe: likedByMe ?? previous.post.likedByMe, summary: { ...previous.post.summary, ...summary } } });
  const body: string[] = paragraphs(post.body);
  return <article className="post-detail community-story" aria-labelledby="post-title">
    <Breadcrumb ancestors={[{label: "Community", href: "/posts"}]} current="Story"/>
    {isAuthor && <div className="action-row author-actions">
      <Link className="button-link" href={`/posts/${post.summary.id}/edit`}>Edit</Link>
      <DeletePostButton id={post.summary.id} title={post.summary.title} onDeleted={(): void => router.push('/posts/mine')} />
    </div>}
    {post.summary.moderationState === 'Hidden' && <p className="notice">Hidden by moderation: only you and administrators can see this story.</p>}
    {post.summary.publicationStatus === 'Draft' && <p className="notice">Draft: only you can see this story.</p>}
    <header className="community-story-header">
      <h1 id="post-title" className="page-title">{post.summary.title}</h1>
      <PostMeta post={post.summary} />
      <TagLinks tags={post.summary.tags} />
    </header>
    <StoryPhotoGallery key={`gallery-${post.summary.id}`} images={post.images} title={post.summary.title} />
    <div className="post-body">{body.map((part: string, index: number): ReactElement => <p key={index}>{part}</p>)}</div>
    {post.itinerary && <p className="community-related"><Link href={`/itineraries/public/${post.itinerary.id}`}>View itinerary: {post.itinerary.title}</Link></p>}
    {access.kind === 'interactive' && <div className="interaction-row">
      <LikeButton postId={post.summary.id} liked={post.likedByMe} onChange={(result: LikeResult): void => update({ likeCount: result.likeCount }, result.liked)} />
      <ReportForm targetKind="Post" targetId={post.summary.id} />
    </div>}
    <CommentSection key={`comments-${post.summary.id}`} postId={post.summary.id} firstPage={post.comments} access={access}
      onTotal={(total: number): void => update({ commentCount: total }, null)} />
  </article>;
}
