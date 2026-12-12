'use client';

import { useEffect, useRef, useState, type ReactElement } from 'react';
import type { PostPage, PostSummary } from '../../lib/community-api';
import { ErrorMessage, errorMessage } from '../foundation/error-message';
import { PostCard } from './post-parts';
import { ResultsHeading } from '../../components/ui/discovery-patterns';

interface PostResultsProps {
  /** Loads one page; it must be stable for the same filter (useCallback), or the list reloads on every render. */
  load: (page: number, signal: AbortSignal) => Promise<PostPage>;
  page: number;
  onPage: (page: number) => void;
  emptyMessage: string;
  renderLead?: (post: PostSummary) => ReactElement;
}

/** BLG-02/08/09: one page of post cards with loading, empty, error and paging states. */
export function PostResults({ load, page, onPage, emptyMessage, renderLead }: PostResultsProps): ReactElement {
  const [data, setData] = useState<PostPage | null>(null);
  const [loading, setLoading] = useState<boolean>(true);
  const [error, setError] = useState<string>('');
  const [attempt, setAttempt] = useState<number>(0);
  const resultsHeading = useRef<HTMLHeadingElement>(null);

  useEffect((): (() => void) => {
    const controller: AbortController = new AbortController();
    async function run(): Promise<void> {
      setLoading(true);
      setError('');
      try {
        const result: PostPage = await load(page, controller.signal);
        if (!controller.signal.aborted) setData(result);
      } catch (cause: unknown) {
        if (!controller.signal.aborted) {
          setData(null);
          setError(errorMessage(cause));
        }
      } finally {
        if (!controller.signal.aborted) setLoading(false);
      }
    }
    void run();
    return (): void => controller.abort();
  }, [load, page, attempt]);

  const pages: number = data === null ? 1 : Math.max(1, Math.ceil(data.total / data.pageSize));
  function goToPage(nextPage: number): void {
    resultsHeading.current?.focus();
    onPage(nextPage);
  }

  return <div className="post-results" aria-busy={loading}>
    <ResultsHeading headingRef={resultsHeading} title="Story results" count={!loading && data ? `${data.total} ${data.total === 1 ? 'story' : 'stories'} · Page ${data.page} of ${pages}` : undefined}/>
    {loading && <p role="status" className="muted">Loading stories…</p>}
    <ErrorMessage message={error} />
    {error && <button className="secondary" onClick={(): void => setAttempt(attempt + 1)}>Retry</button>}
    {!loading && data && <>
      {data.items.length === 0
        ? <p className="empty-state">{emptyMessage}</p>
        : <div className="post-grid">{data.items.map((post: PostSummary, index: number): ReactElement =>
          index === 0 && renderLead ? renderLead(post) : <PostCard key={post.id} post={post} />)}</div>}
      {data.total > data.pageSize && <nav className="pagination" aria-label="Story pages">
        <button type="button" className="secondary" disabled={page <= 1} onClick={(): void => goToPage(page - 1)}>Previous</button>
        <span>Page {data.page} of {pages}</span>
        <button type="button" className="secondary" disabled={page >= pages} onClick={(): void => goToPage(page + 1)}>Next</button>
      </nav>}
    </>}
  </div>;
}
