'use client';

import { useCallback, useState, type FormEvent, type ReactElement } from 'react';
import { listPosts, type PostPage } from '../../lib/community-api';
import { PostResults } from './post-results';

/** BLG-02/09: the public feed with a literal keyword search over titles, tags and author names. */
export function PostFeed(): ReactElement {
  const [draft, setDraft] = useState<string>('');
  const [keyword, setKeyword] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const load = useCallback((current: number, signal: AbortSignal): Promise<PostPage> => listPosts({ keyword, page: current }, signal), [keyword]);

  function search(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setKeyword(draft.trim());
    setPage(1);
  }

  return <section className="panel" aria-labelledby="feed-title">
    <div className="panel-heading"><div><p className="eyebrow">Shared by travellers</p><h1 id="feed-title" className="page-title">Travel stories</h1></div></div>
    <form className="search-form" role="search" onSubmit={search}>
      <label htmlFor="post-search">Search stories</label>
      <div className="search-row">
        <input id="post-search" type="search" value={draft} maxLength={100} placeholder="Title, tag or author" onChange={(event): void => setDraft(event.target.value)} />
        <button type="submit">Search</button>
      </div>
    </form>
    <PostResults load={load} page={page} onPage={setPage} emptyMessage={keyword ? `No stories match “${keyword}”.` : 'No stories yet. Check back soon.'} />
  </section>;
}
