'use client';

import { useEffect, useRef, useState, type ReactElement } from 'react';
import Link from 'next/link';
import { ResultsHeading } from '../../components/ui/discovery-patterns';
import { Breadcrumb } from '../../components/ui/breadcrumb';
import { listMyPosts, type PostPage, type PostSummary } from '../../lib/community-api';
import { ErrorMessage, errorMessage } from '../foundation/error-message';
import { DeletePostButton } from './delete-post-button';
import { PostMeta } from './post-parts';
import { ButtonLink } from '../../components/ui/button';

/** BLG-03: moderation hiding is shown first, because it overrides publication for everyone but the author. */
function statusLabel(post: PostSummary): string {
  if (post.moderationState === 'Hidden') return 'Hidden';
  return post.publicationStatus;
}

function MyPostCard({ post, onDeleted }: { post: PostSummary; onDeleted: () => void }): ReactElement {
  return <article className="post-card aero-optical" data-aero-material="panel">
    <div className="card-heading">
      <h3><Link href={`/posts/${post.id}`}>{post.title}</Link></h3>
      <span className={`status-badge status-${statusLabel(post).toLowerCase()}`}>{statusLabel(post)}</span>
    </div>
    <PostMeta post={post} />
    <p className="post-excerpt">{post.excerpt}</p>
    <div className="action-row">
      <ButtonLink tone="secondary" href={`/posts/${post.id}/edit`}>Edit</ButtonLink>
      <DeletePostButton id={post.id} title={post.title} onDeleted={onDeleted} />
    </div>
  </article>;
}

/** BLG-03: the author's own drafts, published and hidden stories, newest edit first. */
export function MyPosts(): ReactElement {
  const [page, setPage] = useState<number>(1);
  const [data, setData] = useState<PostPage | null>(null);
  const [error, setError] = useState<string>('');
  const [attempt, setAttempt] = useState<number>(0);
  const listHeading = useRef<HTMLHeadingElement>(null);

  useEffect((): (() => void) => {
    const controller: AbortController = new AbortController();
    async function run(): Promise<void> {
      setError('');
      try {
        const result: PostPage = await listMyPosts(page, controller.signal);
        if (!controller.signal.aborted) {
          const lastPage: number = Math.max(1, Math.ceil(result.total / result.pageSize));
          if (page > lastPage) { setData(null); setPage(lastPage); }
          else setData(result);
        }
      } catch (cause: unknown) {
        if (!controller.signal.aborted) { setData(null); setError(errorMessage(cause)); }
      }
    }
    void run();
    return (): void => controller.abort();
  }, [page, attempt]);

  const pages: number = data === null ? 1 : Math.max(1, Math.ceil(data.total / data.pageSize));
  function goToPage(nextPage: number): void {
    listHeading.current?.focus();
    setData(null);
    setPage(nextPage);
  }

  return <section className="community-mine" aria-labelledby="mine-title">
    <div className="panel-heading community-section-heading">
      <div><Breadcrumb ancestors={[{label: "Community", href: "/posts"}]} current="My stories"/><h1 id="mine-title" className="page-title">My stories</h1></div>
      <ButtonLink tone="primary" href="/posts/new">Write a new story</ButtonLink>
    </div>
    <div className="post-results" aria-busy={data === null && error === ''}>
      <ResultsHeading headingRef={listHeading} title="Your story list" count={data ? `${data.total} ${data.total === 1 ? 'story' : 'stories'} · Page ${data.page} of ${pages}` : undefined}/>
      {data === null && error === '' && <p role="status" className="muted">Loading your stories…</p>}
      <ErrorMessage message={error} />
      {error && <button className="secondary" onClick={(): void => setAttempt(attempt + 1)}>Retry</button>}
      {data && <>
        {data.items.length === 0
          ? <p className="empty-state">You have not written any stories yet.</p>
          : <div className="post-grid">{data.items.map((post: PostSummary): ReactElement => <MyPostCard key={post.id} post={post} onDeleted={(): void => setAttempt(attempt + 1)} />)}</div>}
        {data.total > data.pageSize && <nav className="pagination" aria-label="My story pages">
          <button type="button" className="secondary" disabled={page <= 1} onClick={(): void => goToPage(page - 1)}>Previous</button>
          <span>Page {data.page} of {pages}</span>
          <button type="button" className="secondary" disabled={page >= pages} onClick={(): void => goToPage(page + 1)}>Next</button>
        </nav>}
      </>}
    </div>
  </section>;
}
