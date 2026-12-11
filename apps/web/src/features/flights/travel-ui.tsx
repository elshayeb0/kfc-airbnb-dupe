'use client';

import { TransactionHeading } from '../../components/ui/product-workflow';

import { PaginatedList } from '../../components/ui/paginated-list';

import Link from 'next/link';
import { useEffect, useRef, useState, type ReactElement, type ReactNode } from 'react';
import { ApiError, type Actor, type ApiFieldError } from '../../lib/api';
import { associateFailure } from '../foundation/validation-scope';
import { flightError, readTravel, readable, formatPlatformMoney, type Flight, type Page, type Tier } from '../../lib/flight-api';
import styles from '../booking-browse.module.css';
import { useActor } from '../community/use-actor';

export function TravelGate({ roles, children }: { roles: readonly Actor['role'][]; children: (actor: Actor) => ReactNode }): ReactElement {
  const state = useActor();
  if (state.kind === 'checking') return <p role="status">Checking your session…</p>;
  if (state.kind === 'failed') return <p role="alert">{state.message}</p>;
  if (state.kind === 'signedOut') {
    const returnTo: string = window.location.pathname + window.location.search;
    return <p className="panel">Sign in to continue. <Link href={'/account?' + new URLSearchParams({ returnTo })}>Sign in</Link></p>;
  }
  if (!roles.includes(state.actor.role) || state.actor.status !== 'Active' || state.actor.mustChangePassword) return <p className="panel">This action is unavailable for your account. <Link href="/account">View account</Link></p>;
  return <>{children(state.actor)}</>;
}
export function TravelFrame({
  title, children, headingAction, trail
}: {
  title: string;
  children: ReactNode;
  headingAction?: ReactNode;
  trail?: { ancestors: readonly { label: string; href: string }[]; current: string };
}): ReactElement {
  return <main id="main" tabIndex={-1} data-aero-flight-journey="" data-aero-optics={trail ? "actions" : undefined} className={`community-main ${styles.page} ${styles.workspace}`}>
    {trail ? <TransactionHeading {...trail} title={title} action={headingAction}/> : <header className={`${styles.header}${headingAction ? ' aero-workspace-heading' : ''}`}>
      <h1 className="page-title">{title}</h1>
      {headingAction}
    </header>}
    {children}
  </main>;
}
type ReadState<T> = { data: T; error: ''; pending: false; fields: readonly ApiFieldError[] } | { data: null; error: string; pending: boolean; fields: readonly ApiFieldError[] };
/** Ignore stale reads, including the previous route's booking while navigation is in flight. */
export function useTravelRead<T>(path: string | null, generation: number, fieldsByCode?: Readonly<Record<string, string>>): ReadState<T> {
  const [result, setResult] = useState<{ path: string; generation: number; state: ReadState<T> } | null>(null);
  useEffect(() => {
    if (path === null) return;
    const abort = new AbortController();
    void readTravel<T>(path, abort.signal).then(
      data => { if (!abort.signal.aborted) setResult({ path, generation, state: { data, error: '', pending: false, fields: [] } }); },
      cause => { if (!abort.signal.aborted) { const failure = associateFailure(cause, fieldsByCode ?? {}); setResult({ path, generation, state: { data: null, error: flightError(failure), pending: false, fields: failure instanceof ApiError ? failure.fieldErrors : [] } }); } },
    );
    return () => abort.abort();
  }, [path, generation, fieldsByCode]);
  return result && result.path === path && result.generation === generation ? result.state : { data: null, error: '', pending: path !== null, fields: [] };
}
export function ReadNotice({ pending, error }: { pending: boolean; error: string }): ReactElement | null {
  if (error) return <p className="notice error" role="alert">{error}</p>;
  return pending ? <p role="status">Loading…</p> : null;
}
/** Keep a key for an explicitly replayed operation, even if its response was lost. */
export function useTravelAction() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [fields, setFields] = useState<readonly ApiFieldError[]>([]);
  const [failedIntent, setFailedIntent] = useState('');
  const lock = useRef(false);
  const last = useRef<{ intent: string; key: string } | null>(null);
  function clear(): void { setError(''); setFields([]); setFailedIntent(''); }
  const run = async (intent: string, action: (key: string) => Promise<void>, options?: { fieldsByCode?: Readonly<Record<string, string>>; onFailure?: (cause: unknown) => void }): Promise<void> => {
    if (lock.current) return;
    lock.current = true;
    if (!last.current || last.current.intent !== intent) last.current = { intent, key: crypto.randomUUID() };
    setBusy(true); clear();
    try { await action(last.current.key); last.current = null; }
    catch (cause: unknown) { const failure = associateFailure(cause, options?.fieldsByCode ?? {}); setError(flightError(failure)); setFields(failure instanceof ApiError ? failure.fieldErrors : []); setFailedIntent(intent); options?.onFailure?.(failure); }
    finally { lock.current = false; setBusy(false); }
  };
  return { busy, error, fields, failedIntent, clear, run };
}
export function Tiers({ tiers }: { tiers: Tier[] }): ReactElement {
  return <>{tiers.length ? <PaginatedList items={[...tiers].sort((a,b) => b.daysBefore-a.daysBefore)} label="Cancellation tiers">{rows => <ul>{rows.map(t => <li key={t.daysBefore}>{t.daysBefore}+ full days before departure or check-in · {t.refundPercentage}% refund</li>)}</ul>}</PaginatedList> : null}<p className="muted">The highest qualifying threshold applies. Outside these tiers the refund is 0%.</p></>;
}
export function FlightTimes({ flight }: { flight: Flight }): ReactElement {
  return <><p><strong>{flight.departureAirport.id} → {flight.arrivalAirport.id}</strong> · {Math.floor(flight.durationMinutes / 60)}h {flight.durationMinutes % 60}m</p>
    <dl>{[{airport: flight.departureAirport, local: flight.departureLocal}, {airport: flight.arrivalAirport, local: flight.arrivalLocal}].map(({airport, local}) => <div key={airport.id}><dt>{airport.name}</dt><dd>{local.date} · {local.time} ({airport.timeZone}, UTC{local.utcOffset})</dd></div>)}</dl></>;
}
export function Pager<T>({ result, change }: { result: Page<T>; change: (page: number) => void }): ReactElement | null {
  if (result.total <= result.pageSize && result.page === 1) return null;
  return <nav className="pagination" aria-label="Result pages"><button type="button" className="secondary" disabled={result.page <= 1} onClick={() => change(result.page - 1)}>Previous</button><span>Page {result.page}</span><button type="button" className="secondary" disabled={result.page * result.pageSize >= result.total} onClick={() => change(result.page + 1)}>Next</button></nav>;
}
export function CabinFacts({ flight }: { flight: Flight }): ReactElement {
  return <dl>{flight.cabins.map(c => <div key={c.cabinClass}><dt>{readable(c.cabinClass)}</dt><dd>{formatPlatformMoney(c.fareMinor)} · {c.availableSeats} seats remaining · {c.freeBagCount} included bags, {c.maxBagWeightKg} kg each</dd></div>)}</dl>;
}
