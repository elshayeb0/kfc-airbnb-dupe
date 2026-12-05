'use client';

import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent, type ReactElement, type ReactNode } from 'react';
import { ApiError } from '../../lib/api';
import { getJson, withSession } from '../../lib/community-api';
import { save, type Page } from '../../lib/planner-api';
import { useActor } from '../community/use-actor';

export function requestMessage(cause: unknown): string {
  if (cause instanceof ApiError) return [cause.message, ...cause.fieldErrors.map(item => item.message), ...cause.details, cause.requestId && `Request ${cause.requestId}`].filter(Boolean).join(' ');
  return cause instanceof Error ? cause.message : 'The request failed. Please try again.';
}

/** Keep API reads cancellable on navigation and expose resource-specific errors without losing the surrounding planner. */
export function Resource<T>({ path, revision, children }: { path: string; revision: number; children: (data: T) => ReactNode }): ReactElement {
  const [state, setState] = useState<{ path: string; data: T } | null>(null);
  const [error, setError] = useState<{ path: string; message: string } | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    withSession(() => getJson(path, controller.signal)).then(data => {
      if (!controller.signal.aborted) { setState({ path, data: data as T }); setError(null); }
    }, (cause: unknown) => {
      if (!controller.signal.aborted) setError({ path, message: requestMessage(cause) });
    });
    return () => controller.abort();
  }, [attempt, path, revision]);
  if (error?.path === path) return <div><p role="alert" className="notice error">{error.message}</p><button className="secondary" onClick={() => setAttempt(value => value + 1)}>Retry loading</button></div>;
  if (state?.path !== path) return <p role="status" className="muted">Loading…</p>;
  return <>{children(state.data)}</>;
}

export function Paged<T>({ path, revision, name, empty, children }: { path: string; revision: number; name: string; empty: string; children: (item: T) => ReactNode }): ReactElement {
  const [page, setPage] = useState(1);
  return <Resource<Page<T>> path={`${path}${path.includes('?') ? '&' : '?'}page=${page}`} revision={revision}>{result => <>
    {result.items.length > 0 ? <ul className="planner-rows">{result.items.map(children)}</ul> : <p className="empty-state">{empty}</p>}
    {(result.total > result.pageSize || page > 1) && <nav aria-label={`${name} pages`} className="pagination">
      <button type="button" className="secondary" disabled={page === 1} onClick={() => setPage(page - 1)}>Previous</button>
      <span>Page {page} of {Math.max(1, Math.ceil(result.total / result.pageSize))}</span>
      <button type="button" className="secondary" disabled={page * result.pageSize >= result.total} onClick={() => setPage(page + 1)}>Next</button>
    </nav>}
  </>}</Resource>;
}

/** A form owns its request key until acknowledged. Unknown outcomes keep the same key for a deliberate retry. */
export function ActionForm({ label, action, children, done, disabled }: {
  label: string; action: (fields: FormData, key: string) => Promise<unknown>; children?: ReactNode; done?: () => void; disabled?: boolean;
}): ReactElement {
  const requestKey = useRef<string | null>(null);
  const working = useRef(false);
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  const [error, setError] = useState('');
  async function submit(event: FormEvent<HTMLFormElement>): Promise<void> {
    event.preventDefault();
    if (working.current) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    working.current = true; setPending(true); setMessage(''); setError('');
    requestKey.current ??= crypto.randomUUID();
    try {
      await action(data, requestKey.current);
      requestKey.current = null;
      form.reset(); setMessage('Saved.'); done?.();
    } catch (cause: unknown) { setError(requestMessage(cause)); }
    finally { working.current = false; setPending(false); }
  }
  return <form aria-label={label} onSubmit={submit} className="planner-form"><fieldset disabled={pending || disabled}>
    {children}<button type="submit">{pending ? 'Working…' : label}</button>
  </fieldset>{error && <p role="alert" className="notice error">{error}</p>}{message && <p role="status" className="notice success">{message}</p>}</form>;
}

export function Remove({ path, label, description, done }: { path: string; label: string; description: string; done: () => void }): ReactElement {
  return <details className="planner-fold"><summary>{label}</summary>
    <ActionForm label={label} action={() => save('DELETE', path, { confirmed: true })} done={done}>
      <label className="planner-check"><input type="checkbox" required />{description}</label>
    </ActionForm>
  </details>;
}

export function TravelerGate({ children }: { children: ReactNode }): ReactElement {
  const state = useActor();
  if (state.kind === 'checking') return <p role="status">Checking your session…</p>;
  if (state.kind === 'failed') return <p role="alert" className="notice error">{state.message}</p>;
  if (state.kind === 'signedOut') return <section className="panel"><h2>Sign in to plan your trip</h2><Link className="hero-link" href="/account">Sign in or register</Link></section>;
  if (state.actor.role !== 'RegisteredUser' || state.actor.mustChangePassword || state.actor.status !== 'Active') return <p className="notice">An active traveler account is required to manage itineraries.</p>;
  return <>{children}</>;
}
