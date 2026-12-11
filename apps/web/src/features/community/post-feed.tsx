'use client';

import { useCallback, useState, type FormEvent, type ReactElement, type ReactNode } from 'react';
import { Search } from 'lucide-react';
import { Breadcrumb } from '../../components/ui/breadcrumb';
import { listPosts, type PostPage, type PostSummary } from '../../lib/community-api';
import { FeaturedStory } from './featured-story';
import { PostResults } from './post-results';
import { Input } from '../../components/ui/form-controls';
import { Button } from '../../components/ui/button';

/** BLG-02/09: the public feed with a literal keyword search over titles, tags and author names. */
export function PostFeed({
  navigation
}: { navigation?: ReactNode }): ReactElement {
  const [draft, setDraft] = useState<string>('');
  const [keyword, setKeyword] = useState<string>('');
  const [page, setPage] = useState<number>(1);
  const load = useCallback((current: number, signal: AbortSignal): Promise<PostPage> => listPosts({ keyword, page: current }, signal), [keyword]);

  function search(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    setKeyword(draft.trim());
    setPage(1);
  }

  return <section className="community-feed aero-discovery-layout" aria-labelledby="feed-title" data-aero-scene="orbital" data-aero-optics="product">
    <header className="community-feed-header aero-discovery-heading">
      <div>
        <Breadcrumb ancestors={[]} current="Community"/>
        <h1 id="feed-title" className="page-title">Travel <em>stories.</em></h1>
        <p className="aero-discovery-description">
          Discover the world through the experiences of other travelers.
        </p>
      </div>
    </header>
    {navigation}
        <form className="search-form aero-search-console aero-compact-search aero-optical" data-aero-material="console" role="search" aria-label="Travel stories" onSubmit={search}>
          <div className="aero-compact-search-row">
          <div className="aero-compact-search-field">
            <label htmlFor="post-search">Search stories</label>
            <Input appearance="product" id="post-search" type="search" value={draft} maxLength={100} placeholder="Title, tag or author" onChange={(event): void => setDraft(event.target.value)} />
            </div>
            <Button appearance="product" tone="secondary"
              density="large" className="aero-search-action"
              type="submit">
              Search stories <Search size={17} aria-hidden="true" />
            </Button>
          </div>
        </form>
    <PostResults load={load} page={page} onPage={setPage} emptyMessage={keyword ? `No stories match “${keyword}”.` : 'No stories yet. Check back soon.'}
      renderLead={page === 1 && keyword === '' ? (post: PostSummary): ReactElement => <FeaturedStory key={post.id} post={post} /> : undefined} />
  </section>;
}
