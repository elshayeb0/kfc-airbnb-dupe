'use client';

import Link from 'next/link';
import { useState, type ReactElement } from 'react';
import { save } from '../../lib/planner-api';
import { useActor } from '../community/use-actor';
import { ActionForm, Paged, Resource } from '../itineraries/workflow';

interface Notification { id: string; kind: string; message: string; subjectKind: string; subjectId: string; createdAt: string; readAt: string | null }

/** GEN-01: both unread count and page reflect the recipient established by the current cookie session. */
export function Inbox(): ReactElement {
  const actor = useActor(); const [revision, setRevision] = useState(0);
  return <div className="planner-workspace domain-stack"><header className="planner-title"><h1>Notifications</h1></header>
    {actor.kind === 'checking' && <p role="status">Checking your session…</p>}{actor.kind === 'failed' && <p role="alert">{actor.message}</p>}
    {actor.kind === 'signedOut' && <section className="panel"><h2>Sign in to see your notifications</h2><Link href="/account">Sign in or register</Link></section>}
    {actor.kind === 'signedIn' && <section className="panel"><h2>Inbox</h2><Resource<{ unreadCount: number }> path="/notifications/unread-count" revision={revision}>{count => <p role="status">{count.unreadCount} unread</p>}</Resource>
      <Paged<Notification> path="/notifications" revision={revision} name="Notifications" empty="Your inbox is empty.">{notice => <li key={notice.id}><p className="eyebrow">{notice.readAt ? 'Read' : 'Unread'} · <time dateTime={notice.createdAt}>{new Date(notice.createdAt).toLocaleString()}</time></p><p>{notice.message}</p>
        {(notice.subjectKind === 'HotelBooking' || notice.subjectKind === 'FlightBooking') && <Link href={`/${notice.subjectKind === 'HotelBooking' ? 'hotels' : 'flights'}/bookings/${notice.subjectId}`}>Open booking</Link>}
        {!notice.readAt && <ActionForm label="Mark as read" action={() => save('PATCH', `/notifications/${notice.id}/read`, {})} done={() => setRevision(value => value + 1)} />}</li>}</Paged></section>}
  </div>;
}
