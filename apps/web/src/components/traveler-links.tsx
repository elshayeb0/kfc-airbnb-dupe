'use client';

import { useEffect, useState, type ReactElement } from 'react';
import { UserRound } from 'lucide-react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { useActor } from '../features/community/use-actor';
import { getJson, withSession } from '../lib/community-api';

/** GEN-01: the inbox announces read changes so the navigation unread count follows them. */
export const notificationsChangedEvent = 'aero:notifications-changed';

/** GEN-01: reads the existing unread-count operation on navigation and after inbox read changes. */
function useUnreadCount(enabled: boolean): number | null {
  const pathname = usePathname();
  const [revision, setRevision] = useState(0);
  const [count, setCount] = useState<number | null>(null);
  useEffect(() => {
    const refresh = (): void => setRevision(value => value + 1);
    window.addEventListener(notificationsChangedEvent, refresh);
    return () => window.removeEventListener(notificationsChangedEvent, refresh);
  }, []);
  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    withSession(() => getJson('/notifications/unread-count', controller.signal)).then(data => {
      if (!controller.signal.aborted) setCount((data as { unreadCount: number }).unreadCount);
    }, () => {
      // The inbox page reports read failures; the navigation hides a count it cannot confirm.
      if (!controller.signal.aborted) setCount(null);
    });
    return () => controller.abort();
  }, [enabled, pathname, revision]);
  return enabled ? count : null;
}

export function TravelerLinks(): ReactElement {
  const session = useActor();
  const actor = session.kind === 'signedIn' ? session.actor : null;
  const showsAccountLinks = actor?.status === 'Active' && !actor.mustChangePassword;
  const unread = useUnreadCount(showsAccountLinks);

  return <nav className="aero-account-nav" aria-label="Account">
    {showsAccountLinks && <>
      <Link href="/notifications" aria-label={unread ? `Updates, ${unread} unread` : undefined}>Updates{unread ? <span className="aero-unread-count" aria-hidden="true">{unread}</span> : null}</Link>
      {actor.role === 'Administrator' && <Link href="/admin">Admin</Link>}
      {actor.role === 'AirlineModerator' && <Link href="/flights/manage">Manage flights</Link>}
      {actor.role === 'HotelModerator' && <Link href="/hotels/manage">Manage hotel</Link>}
    </>}
    <Link className="account-link" href="/account"><UserRound size={16} aria-hidden="true" />{actor ? 'Account' : 'My account'}</Link>
  </nav>;
}
