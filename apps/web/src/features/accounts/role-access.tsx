'use client';

import Link from 'next/link';
import type { ReactElement, ReactNode } from 'react';
import type { Actor } from '../../lib/api';
import { useActor } from '../community/use-actor';

export function RoleAccess({roles,path,children}: {roles: Actor['role'][];path: string;children: (actor: Actor) => ReactNode}): ReactElement {
  const session = useActor();
  if (session.kind === 'checking') return <p role="status">Checking your session…</p>;
  if (session.kind === 'failed') return <p className="notice error" role="alert">{session.message}</p>;
  if (session.kind === 'signedOut') return <section className="panel"><h1>Sign in to continue</h1><Link className="hero-link" href={'/account?returnTo=' + encodeURIComponent(path)}>Sign in or register</Link></section>;
  if (session.actor.mustChangePassword) return <section className="panel"><h1>Update your password</h1><Link href="/account">Change your temporary password</Link></section>;
  if (!roles.includes(session.actor.role)) return <section className="panel"><h1>Access restricted</h1><p>Your account role cannot access this workspace.</p><Link href="/account">Return to account</Link></section>;
  return <>{children(session.actor)}</>;
}
