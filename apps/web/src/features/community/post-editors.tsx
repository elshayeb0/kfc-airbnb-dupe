'use client';

import { useEffect, useState, type ReactElement, type ReactNode } from 'react';
import Link from 'next/link';
import { Breadcrumb } from '../../components/ui/breadcrumb';
import { useRouter } from 'next/navigation';
import { ApiError, type Actor } from '../../lib/api';
import { createPost, getPost, updatePost, type PostChanges, type PostDetail, type PostInput } from '../../lib/community-api';
import { ErrorMessage, errorMessage } from '../foundation/error-message';
import { PostForm } from './post-form';
import { StoryAssets } from './story-assets';

function isConflict(error: unknown): boolean {
  return error instanceof ApiError && error.status === 409;
}

/** BLG-01: one Idempotency-Key for the life of the form, so retries never create a second story. */
export function NewPost(): ReactElement {
  const router = useRouter();
  const [idempotencyKey] = useState<string>((): string => crypto.randomUUID());

  async function save(input: PostInput): Promise<void> {
    const created: PostDetail = await createPost(input, idempotencyKey);
    router.push(`/posts/${created.summary.id}`);
  }

  function explain(error: unknown): ReactNode {
    return isConflict(error)
      ? <p className="notice">This story may already be saved with different text. Check <Link href="/posts/mine">My stories</Link> before trying again.</p>
      : null;
  }

  return <section className="form-panel community-editor" aria-labelledby="new-title">
    <header className="community-section-heading"><Breadcrumb ancestors={[{label: "Community", href: "/posts"}]} current="Write story"/><h1 id="new-title" className="page-title">Write a story</h1></header>
    <PostForm initial={{ title: '', body: '', tags: '' }} save={save} explain={explain} />
  </section>;
}

/** BLG-04/08: only the fields that differ from the loaded story are sent. */
function changesFrom(post: PostDetail, input: PostInput): PostChanges {
  const tagsChanged: boolean = input.tags.join(',') !== post.summary.tags.join(',');
  return {
    ...(input.title !== post.summary.title ? { title: input.title } : {}),
    ...(input.body !== post.body ? { body: input.body } : {}),
    ...(tagsChanged ? { tags: input.tags } : {}),
    ...(input.publicationStatus !== post.summary.publicationStatus ? { publicationStatus: input.publicationStatus } : {}),
  };
}

type EditState =
  | { readonly kind: 'loading' }
  | { readonly kind: 'notFound' }
  | { readonly kind: 'failed'; readonly message: string }
  | { readonly kind: 'ready'; readonly post: PostDetail };

/** BLG-04: edit or unpublish an own story; only changed fields are sent to the owning operation. */
export function EditPost({ id, actor }: { id: string; actor: Actor }): ReactElement {
  const router = useRouter();
  const [state, setState] = useState<EditState>({ kind: 'loading' });
  const [attempt, setAttempt] = useState<number>(0);

  useEffect((): (() => void) => {
    const controller: AbortController = new AbortController();
    async function run(): Promise<void> {
      setState({ kind: 'loading' });
      try {
        const post: PostDetail = await getPost(id, controller.signal);
        if (!controller.signal.aborted) setState(post.summary.author.id === actor.id ? { kind: 'ready', post } : { kind: 'notFound' });
      } catch (cause: unknown) {
        if (controller.signal.aborted) return;
        setState(cause instanceof ApiError && (cause.status === 404 || cause.status === 400) ? { kind: 'notFound' } : { kind: 'failed', message: errorMessage(cause) });
      }
    }
    void run();
    return (): void => controller.abort();
  }, [id, actor.id, attempt]);

  if (state.kind === 'loading') return <section className="panel"><p role="status" className="muted">Loading story…</p></section>;
  if (state.kind === 'notFound') {
    return <section className="panel"><h1 className="page-title">Post not found</h1><p className="muted">You can only edit your own stories.</p><Link href="/posts/mine">My stories</Link></section>;
  }
  if (state.kind === 'failed') return <section className="panel"><ErrorMessage message={state.message} /><button className="secondary" onClick={(): void => setAttempt(attempt + 1)}>Retry</button></section>;
  const { post } = state;

  async function save(input: PostInput): Promise<void> {
    const changes: PostChanges = changesFrom(post, input);
    if (Object.keys(changes).length > 0) await updatePost(id, changes);
    router.push(`/posts/${id}`);
  }

  function explain(error: unknown): ReactNode {
    return isConflict(error)
      ? <p className="notice">This story changed while you were editing. <button type="button" className="link-button" onClick={(): void => setAttempt(attempt + 1)}>Reload the latest version</button> and apply your edit again.</p>
      : null;
  }

  return <section className="form-panel community-editor" aria-labelledby="edit-title">
    <header className="community-section-heading">
      <Breadcrumb ancestors={[{label: "Community", href: "/posts"}, {label: "Story", href: `/posts/${id}`}]} current="Edit story"/>
      <h1 id="edit-title" className="page-title">Edit story</h1>
    </header>
    {post.summary.moderationState === 'Hidden' && <p className="notice">Hidden by moderation: editing does not make it visible again.</p>}
    <p className="muted">Currently {post.summary.publicationStatus === 'Draft' ? 'a draft' : 'published'}. Saving as a draft keeps its likes and comments.</p>
    <PostForm key={post.summary.updatedAt} initial={{ title: post.summary.title, body: post.body, tags: post.summary.tags.join(', ') }} save={save} explain={explain} />
    <StoryAssets key={post.summary.id} post={post} />
  </section>;
}
