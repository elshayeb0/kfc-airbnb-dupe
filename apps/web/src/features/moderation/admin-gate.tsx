'use client';

import type { ReactElement, ReactNode } from 'react';
import Link from 'next/link';
import type { Actor } from '../../lib/api';
import { ErrorMessage } from '../foundation/error-message';
import { useActor, type ActorState } from '../community/use-actor';

/** GEN-10: an active administrator acting as themselves; the API re-checks this for every request. */
export function isActiveAdministrator(actor: Actor): boolean {
  return actor.role === 'Administrator' && actor.status === 'Active' && !actor.mustChangePassword;
}

/** GEN-10: moderation screens render only for administrators; nobody else sees any moderation data. */
export function AdminGate({ children }: { children: ReactNode }): ReactElement {
  const state: ActorState = useActor();
  if (state.kind === 'checking') return <section className="panel"><p role="status" className="muted">Checking your session…</p></section>;
  if (state.kind === 'failed') return <section className="panel"><ErrorMessage message={state.message} /></section>;
  if (state.kind === 'signedIn' && isActiveAdministrator(state.actor)) return <>{children}</>;
  return <section className="panel" aria-labelledby="admin-only-title">
    <h1 id="admin-only-title" className="page-title">Administrators only</h1>
    <p className="muted">Moderation is available to administrator accounts.</p>
    {state.kind === 'signedOut' && <Link className="hero-link" href={'/account?' + new URLSearchParams({ returnTo: window.location.pathname + window.location.search })}>Sign in</Link>}
  </section>;
}
