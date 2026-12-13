'use client';

import type { ReactElement, ReactNode } from 'react';
import Link from 'next/link';
import { usePathname } from 'next/navigation';
import type { Actor } from '../../lib/api';
import { ErrorMessage } from '../foundation/error-message';
import { canWriteStories, useActor, type ActorState } from './use-actor';

/** BLG-01/03/04: author pages render only for a registered traveller; everyone else gets a clear next step. */
export function SessionGate({ children }: { children: (actor: Actor) => ReactNode }): ReactElement {
  const path = usePathname();
  const state: ActorState = useActor();
  if (state.kind === 'checking') return <section className="panel"><p role="status" className="muted">Checking your session…</p></section>;
  if (state.kind === 'failed') return <section className="panel"><ErrorMessage message={state.message} /></section>;
  if (state.kind === 'signedOut') {
    return <section className="panel community-gate" aria-labelledby="gate-title">
      <h1 id="gate-title" className="page-title">Sign in to manage your stories</h1>
      <p className="muted">Writing, editing and deleting stories needs a traveller account.</p>
      <Link className="hero-link" href={'/account?returnTo=' + encodeURIComponent(path)}>Sign in or register</Link>
    </section>;
  }
  if (!canWriteStories(state.actor)) {
    return <section className="panel community-gate" aria-labelledby="gate-title">
      <h1 id="gate-title" className="page-title">Stories are for travellers</h1>
      <p className="muted">Only registered traveller accounts can write and manage stories.</p>
    </section>;
  }
  return <>{children(state.actor)}</>;
}
