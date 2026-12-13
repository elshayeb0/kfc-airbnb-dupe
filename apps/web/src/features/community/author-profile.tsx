'use client';

import Link from 'next/link';
import { Breadcrumb } from '../../components/ui/breadcrumb';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { getJson, type PostPage } from '../../lib/community-api';
import { ErrorMessage, errorMessage } from '../foundation/error-message';
import { formatDate, PostCard } from './post-parts';

interface PublicItinerarySummary { id: string; title: string; countryCodes: string[] }
interface Profile {
  author: { id: string; name: string };
  joinedAt: string;
  posts: PostPage;
  itineraries: { items: PublicItinerarySummary[]; total: number; page: number; pageSize: number };
}

function Pages({ page, pageSize, total, label, pending, change }: { page: number; pageSize: number; total: number; label: string; pending: boolean; change: (page: number) => void }): ReactElement | null {
  if (total <= pageSize) return null;
  return <nav className="pagination" aria-label={label}>
    <button type="button" className="secondary" disabled={pending || page <= 1} onClick={(): void => change(page - 1)}>Previous</button>
    <span role="status">{pending ? 'Loading…' : `Page ${page} of ${Math.ceil(total / pageSize)}`}</span>
    <button type="button" className="secondary" disabled={pending || page * pageSize >= total} onClick={(): void => change(page + 1)}>Next</button>
  </nav>;
}

/** BLG-12: only the published content and public profile fields exposed by the owning API are shown. */
export function AuthorProfile({ id }: { id: string }): ReactElement {
  const [postsPage, setPostsPage] = useState<number>(1);
  const [itinerariesPage, setItinerariesPage] = useState<number>(1);
  const [result, setResult] = useState<{ profile?: Profile; error?: string } | null>(null);
  const [attempt, setAttempt] = useState<number>(0);
  const storiesHeading = useRef<HTMLHeadingElement>(null);
  const itinerariesHeading = useRef<HTMLHeadingElement>(null);

  useEffect((): (() => void) => {
    const controller = new AbortController();
    void getJson(`/authors/${encodeURIComponent(id)}?postsPage=${postsPage}&itinerariesPage=${itinerariesPage}`, controller.signal)
      .then((profile: unknown): void => { if (!controller.signal.aborted) setResult({ profile: profile as Profile }); },
        (error: unknown): void => { if (!controller.signal.aborted) setResult({ error: errorMessage(error) }); });
    return (): void => controller.abort();
  }, [id, postsPage, itinerariesPage, attempt]);

  if (!result) return <p role="status">Loading author profile…</p>;
  const { profile, error } = result;
  if (!profile) return <section className="panel"><h1>Author unavailable</h1><ErrorMessage message={error ?? 'Profile could not be loaded.'} />
    <button className="secondary" onClick={(): void => { setResult(null); setAttempt(attempt + 1); }}>Retry</button></section>;
  const storiesPending: boolean = profile.posts.page !== postsPage;
  const itinerariesPending: boolean = profile.itineraries.page !== itinerariesPage;
  return <section className="community-author">
    <header className="community-section-heading">
      <Breadcrumb ancestors={[{label: "Community", href: "/posts"}]} current="Author profile"/>
      <h1 className="page-title">{profile.author.name}</h1>
      <p className="muted">Joined <time dateTime={profile.joinedAt}>{formatDate(profile.joinedAt)}</time></p>
    </header>
    <div className="community-author-content">
      <section><h2 ref={storiesHeading} tabIndex={-1}>Published stories</h2>
        {profile.posts.items.length === 0 ? <p className="empty-state">No public stories yet.</p> : profile.posts.items.map((post): ReactElement => <PostCard post={post} key={post.id} />)}
        <Pages {...profile.posts} label="Story pages" pending={storiesPending} change={(page): void => { storiesHeading.current?.focus(); setPostsPage(page); }} />
      </section>
      <section className="community-itineraries"><h2 ref={itinerariesHeading} tabIndex={-1}>Public itineraries</h2>
        {profile.itineraries.items.length === 0 ? <p>No public itineraries yet.</p> : <ul className="reference-list">
          {profile.itineraries.items.map((trip): ReactElement => <li key={trip.id}><Link href={`/itineraries/public/${trip.id}`}>{trip.title}</Link><span>{trip.countryCodes.join(', ')}</span></li>)}
        </ul>}
        <Pages {...profile.itineraries} label="Itinerary pages" pending={itinerariesPending} change={(page): void => { itinerariesHeading.current?.focus(); setItinerariesPage(page); }} />
      </section>
    </div>
  </section>;
}
