'use client';

import { useCallback, useState, type ReactElement } from 'react';
import Link from 'next/link';
import { listTagPosts, type PostPage } from '../../lib/community-api';
import { PostResults } from './post-results';

/** BLG-08: public stories with one exact tag, ranked like the feed. The API trims and lowercases the tag. */
export function TagFeed({ tag }: { tag: string }): ReactElement {
  const [page, setPage] = useState<number>(1);
  const load = useCallback((current: number, signal: AbortSignal): Promise<PostPage> => listTagPosts(tag, current, signal), [tag]);
  return <section className="panel" aria-labelledby="tag-title">
    <div className="panel-heading">
      <div><p className="eyebrow">Stories tagged</p><h1 id="tag-title" className="page-title">#{tag}</h1></div>
      <Link className="badge" href="/posts">All stories</Link>
    </div>
    <PostResults load={load} page={page} onPage={setPage} emptyMessage={`No stories yet for #${tag}.`} />
  </section>;
}
