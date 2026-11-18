'use client';

import type { ReactElement } from 'react';
import Link from 'next/link';
import { useActor, type ActorState } from '../community/use-actor';
import { isActiveAdministrator } from './admin-gate';

/** GEN-10: the Moderation link appears only for administrators; the pages themselves are gated too. */
export function AdminNavLink(): ReactElement | null {
  const state: ActorState = useActor();
  return state.kind === 'signedIn' && isActiveAdministrator(state.actor) ? <Link href="/admin/moderation">Moderation</Link> : null;
}
