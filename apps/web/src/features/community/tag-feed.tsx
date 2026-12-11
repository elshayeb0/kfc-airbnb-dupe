'use client';

import { useCallback, useState, type ReactElement } from 'react';
import { Breadcrumb } from '../../components/ui/breadcrumb';
import { listTagPosts, type PostPage } from '../../lib/community-api';
import { PostResults } from './post-results';

/** BLG-08: public stories with one exact tag, ranked like the feed. The API trims and lowercases the tag. */
export function TagFeed({ tag }: { tag: string }): ReactElement {
  const [page, setPage] = useState<number>(1);
  const load = useCallback((current: number, signal: AbortSignal): Promise<PostPage> => listTagPosts(tag, current, signal), [tag]);
  return <section className="community-tag" aria-labelledby="tag-title">
    <header className="community-section-heading">
      <Breadcrumb ancestors={[{label: "Community", href: "/posts"}]} current="Tag results"/>
      <h1 id="tag-title" className="page-title">#{tag}</h1>
    </header>
    <PostResults load={load} page={page} onPage={setPage} emptyMessage={`No stories yet for #${tag}.`} />
  </section>;
}
