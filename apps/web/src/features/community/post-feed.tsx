'use client';

import { useCallback, useState, type FormEvent, type ReactElement } from 'react';
import Image from 'next/image';
import { Search } from 'lucide-react';
import { listPosts, type PostPage, type PostSummary } from '../../lib/community-api';
import { FeaturedStory } from './featured-story';
import { PostResults } from './post-results';
import { Input } from '../../components/ui/form-controls';
import { Button } from '../../components/ui/button';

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

  return <section className="community-feed" aria-labelledby="feed-title">
    <header className="community-feed-header">
      <div className="community-feed-intro">
        <h1 id="feed-title" className="page-title">Travel <em>stories</em></h1>
        <form className="search-form" role="search" aria-label="Travel stories" onSubmit={search}>
          <label htmlFor="post-search">Search stories</label>
          <div className="search-row">
            <Input appearance="product" id="post-search" type="search" value={draft} maxLength={100} placeholder="Title, tag or author" onChange={(event): void => setDraft(event.target.value)} />
            <Button appearance="product" tone="primary" type="submit"><Search size={16} aria-hidden="true" /> Search</Button>
          </div>
        </form>
      </div>
      <figure className="community-feed-photo">
        <Image src="/art/dolomites.jpg" alt="A hiker at Lago di Braies in the Dolomites" fill sizes="(max-width: 720px) 100vw, (max-width: 1344px) 50vw, 670px" preload />
        <figcaption>
          Lago di Braies · <a href="https://homegets.com/">David Stewart / Homegets</a>
          {' · '}<a href="https://commons.wikimedia.org/wiki/File:Lago_di_Braies_in_the_Dolomites.jpg">Source</a>
          {' · '}<a href="https://creativecommons.org/licenses/by/2.0/">CC BY 2.0</a>
          {' · Resized and cropped'}
        </figcaption>
      </figure>
    </header>
    <PostResults load={load} page={page} onPage={setPage} emptyMessage={keyword ? `No stories match “${keyword}”.` : 'No stories yet. Check back soon.'}
      renderLead={page === 1 && keyword === '' ? (post: PostSummary): ReactElement => <FeaturedStory key={post.id} post={post} /> : undefined} />
  </section>;
}
