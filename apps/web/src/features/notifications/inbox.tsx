'use client';

import { TransactionHeading } from '../../components/ui/product-workflow';

import { ButtonLink } from '../../components/ui/button';
import { notificationsChangedEvent } from '../../components/traveler-links';
import { useRef, useState, type ReactElement } from 'react';
import { save } from '../../lib/planner-api';
import { useActor } from '../community/use-actor';
import { ActionForm, Paged, Resource } from '../itineraries/workflow';

interface Notification { id: string; kind: string; message: string; subjectKind: string; subjectId: string; createdAt: string; readAt: string | null }

function InboxNotice({ notice, refresh }: { notice: Notification; refresh: () => void }): ReactElement {
  const message = useRef<HTMLParagraphElement>(null);
  const readAction = useRef<HTMLDivElement>(null);

  function markReadComplete(): void {
    const active: Element | null = document.activeElement;
    if (active === document.body || readAction.current?.contains(active)) message.current?.focus();
    refresh();
    window.dispatchEvent(new Event(notificationsChangedEvent));
  }

  return <li className="aero-notification-row" data-unread={!notice.readAt}>
    <p className="aero-notification-meta"><span className={notice.readAt ? 'aero-notification-read' : 'aero-notification-unread'}>{notice.readAt ? 'Read' : 'Unread'}</span>
      <time dateTime={notice.createdAt}>{new Date(notice.createdAt).toLocaleString()}</time></p>
    <p className="aero-notification-message" ref={message} tabIndex={-1}>{notice.message}</p>
    <div className="aero-notification-actions">
      {(notice.subjectKind === 'HotelBooking' || notice.subjectKind === 'FlightBooking') && <ButtonLink tone="secondary" href={`/${notice.subjectKind === 'HotelBooking' ? 'hotels' : 'flights'}/bookings/${notice.subjectId}`}>Open booking</ButtonLink>}
      {!notice.readAt && <div ref={readAction}><ActionForm appearance="product" tone="quiet" label="Mark as read" action={() => save('PATCH', `/notifications/${notice.id}/read`, {})} done={markReadComplete} /></div>}
    </div>
  </li>;
}

/** GEN-01: both unread count and page reflect the recipient established by the current cookie session. */
export function Inbox(): ReactElement {
  const actor = useActor(); const [revision, setRevision] = useState(0);
  return <main id="main" data-aero-product-journey="" data-aero-operational="notifications" data-aero-optics="actions" className="planner-workspace domain-stack aero-notification-workspace" tabIndex={-1}>
    <TransactionHeading ancestors={[]} current="Notifications" title={<>Your <em>updates.</em></>} description="Booking updates and account notifications." />
    {actor.kind === 'checking' && <p role="status">Checking your session…</p>}{actor.kind === 'failed' && <p role="alert">{actor.message}</p>}
    {actor.kind === 'signedOut' && <section className="panel"><h2>Sign in to see your notifications</h2><ButtonLink tone="secondary" href="/account?returnTo=%2Fnotifications">Sign in or register</ButtonLink></section>}
    {actor.kind === 'signedIn' && <section className="panel aero-notification-inbox"><div className="aero-notification-summary"><Resource<{ unreadCount: number }> path="/notifications/unread-count" revision={revision}>{count => <p role="status">{count.unreadCount} unread</p>}</Resource></div>
      <Paged<Notification> path="/notifications" revision={revision} name="Notifications" empty="Your inbox is empty.">{notice =>
        <InboxNotice key={notice.id} notice={notice} refresh={() => setRevision(value => value + 1)} />
      }</Paged></section>}
  </main>;
}
