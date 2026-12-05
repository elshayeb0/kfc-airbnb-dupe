'use client';

import type { ReactElement } from 'react';
import Link from 'next/link';
import { useActor } from '../features/community/use-actor';

export function TravelerLinks(): ReactElement {
  const session = useActor();
  const actor = session.kind === 'signedIn' ? session.actor : null;

  return <nav className="aero-account-nav" aria-label="Account">
    {actor?.status === 'Active' && !actor.mustChangePassword && <>
      {actor.role === 'RegisteredUser' && <Link href="/notifications">Updates</Link>}
      {actor.role === 'Administrator' && <Link href="/admin">Admin</Link>}
      {actor.role === 'AirlineModerator' && <Link href="/flights/manage">Manage flights</Link>}
      {actor.role === 'HotelModerator' && <Link href="/hotels/manage">Manage hotel</Link>}
    </>}
    <Link className="account-link" href="/account">{actor ? 'Account' : 'My account'}</Link>
  </nav>;
}
