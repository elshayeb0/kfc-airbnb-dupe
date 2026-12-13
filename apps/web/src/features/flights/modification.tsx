'use client';

import dynamic from 'next/dynamic';
import Link from 'next/link';
import { useEffect, useState, type FormEvent, type ReactElement } from 'react';
import { Button, ButtonLink } from '../../components/ui/button';
import { Checkbox } from '../../components/ui/form-controls';
import { ApiError } from '../../lib/api';
import { flightError, readable, formatPlatformMoney, type Booking, type SearchResults } from '../../lib/flight-api';
import { confirmModification, openModificationPayment, quoteModification, readModification, reserveModification, type ModificationAvailability, type ModificationJournal, type ModificationQuote, type ModificationReservation, type ModificationSegment } from '../../lib/flight-modification-api';
import { readMatchedPayment, type Payment, type PaymentSession } from '../../lib/payment-api';
import { ValidatedDateField, ValidatedSelect, ValidationScope } from '../foundation/validation-scope';
import { FlightTimes, Pager, ReadNotice, Tiers, TravelFrame, TravelGate, useTravelAction, useTravelRead } from './travel-ui';
import type { CardOutcome } from '../checkout/card-form';

const CardForm = dynamic(() => import('../checkout/card-form').then(module => module.CardForm), { ssr: false, loading: () => <p role="status">Loading secure payment fields…</p> });
const publishableKey = process.env.NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY;
type PendingReservation = { input: ModificationReservation; key: string };
function storageKey(id: string): string { return 'aero:flight-modification-reservation:' + id; }
function loadPending(id: string): PendingReservation | null {
  try {
    const raw = sessionStorage.getItem(storageKey(id));
    if (!raw) return null;
    const value: unknown = JSON.parse(raw);
    if (typeof value !== 'object' || value === null || !('input' in value) || !('key' in value)) return null;
    const input = value.input;
    if (typeof input !== 'object' || input === null || !('segmentIndex' in input) || !('replacementFlightId' in input) || !('quoteFingerprint' in input)) return null;
    if ((input.segmentIndex !== 0 && input.segmentIndex !== 1) || typeof input.replacementFlightId !== 'string' || !/^[a-f\d]{24}$/i.test(input.replacementFlightId) ||
        typeof input.quoteFingerprint !== 'string' || !/^[a-f\d]{64}$/i.test(input.quoteFingerprint) || typeof value.key !== 'string' || !/^[a-f\d-]{36}$/i.test(value.key)) return null;
    return { input: { segmentIndex: input.segmentIndex, replacementFlightId: input.replacementFlightId, quoteFingerprint: input.quoteFingerprint }, key: value.key };
  } catch { return null; }
}
function savePending(id: string, pending: PendingReservation | null): void {
  if (pending) sessionStorage.setItem(storageKey(id), JSON.stringify(pending));
  else sessionStorage.removeItem(storageKey(id));
}
function SnapshotFlight({ label, segment }: {label:string; segment:ModificationSegment}): ReactElement {
  const utc = (instant:string): string => new Date(instant).toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  return <section aria-label={label}><h3>{label}</h3><p><strong>{segment.flightNumber}</strong> · {readable(segment.cabinClass)} · {segment.seatCount} seats</p>
    <dl><div><dt>Departure · {segment.departureAirportCode}</dt><dd><time dateTime={segment.departureAt}>{utc(segment.departureAt)}</time></dd></div>
    <div><dt>Arrival · {segment.arrivalAirportCode}</dt><dd><time dateTime={segment.arrivalAt}>{utc(segment.arrivalAt)}</time></dd></div></dl></section>;
}
function FareReview({ data }: {data: Pick<ModificationJournal, 'originalTotalMinor' | 'replacementTotalMinor' | 'differenceMinor' | 'replacementCancellationPolicy'>}): ReactElement {
  return <><dl><div><dt>Current booking total</dt><dd>{formatPlatformMoney(data.originalTotalMinor)}</dd></div>
    <div><dt>Replacement booking total</dt><dd>{formatPlatformMoney(data.replacementTotalMinor)}</dd></div>
    <div><dt>{data.differenceMinor > 0 ? 'Additional payment' : data.differenceMinor < 0 ? 'Proposed fare refund' : 'Fare difference'}</dt><dd>{formatPlatformMoney(Math.abs(data.differenceMinor))}</dd></div></dl>
    <h3>Effective cancellation policy</h3><Tiers tiers={data.replacementCancellationPolicy.tiers}/></>;
}
function ReplacementSearch({ booking, onReserve, pending, busy }: {booking: Booking; onReserve: (quote: ModificationQuote) => void; pending: boolean; busy: boolean}): ReactElement {
  const [index, setIndex] = useState(0);
  const [date, setDate] = useState('');
  const [today] = useState(() => new Date());
  const [criteria, setCriteria] = useState<{index: number; date: string; page: number} | null>(null);
  const [version, setVersion] = useState(0);
  const [quote, setQuote] = useState<ModificationQuote | null>(null);
  const action = useTravelAction();
  const segment = booking.segments[index];
  const selected = criteria && booking.segments[criteria.index];
  const search = useTravelRead<SearchResults>(selected && criteria ? '/flights/search?' + new URLSearchParams({
    departureAirportCode: selected.flight.departureAirport.id, arrivalAirportCode: selected.flight.arrivalAirport.id,
    departureDate: criteria.date, passengerCount: String(selected.seatCount), cabinClass: selected.cabinClass, page: String(criteria.page),
  }) : null, version);
  if (!segment) return <p role="alert">This booking has no modifiable segment.</p>;
  const minimum = new Intl.DateTimeFormat('en-CA', {timeZone: segment.flight.departureAirport.timeZone, year: 'numeric', month: '2-digit', day: '2-digit'}).format(today);
  function reset(): void { setCriteria(null); setQuote(null); action.clear(); }
  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault(); setQuote(null); action.clear(); setCriteria({index, date, page: 1}); setVersion(value => value + 1);
  }
  return <section className="panel" aria-label="Find a replacement flight">
    <h2>Find a replacement flight</h2><p>Change the date or flight. The original route, cabin and passengers are retained. Availability and prices are confirmed by the server.</p>
    <form onSubmit={submit}><fieldset disabled={busy || action.busy || pending}><ValidationScope errors={search.fields}>
      <label>Flight to change<ValidatedSelect appearance="product" name="segmentIndex" value={index} disabled={busy || action.busy || pending} onChange={event => {setIndex(Number(event.target.value)); setDate(''); reset();}}>
        {booking.segments.map((item, i) => <option key={item.flight.id} value={i}>{item.flight.flightNumber} · {item.flight.departureAirport.id} to {item.flight.arrivalAirport.id}</option>)}
      </ValidatedSelect></label>
      <p>{segment.flight.departureAirport.id} → {segment.flight.arrivalAirport.id} · {readable(segment.cabinClass)} · {segment.seatCount} seats</p>
      <ValidatedDateField name="departureDate" label="New departure date" value={date} minimum={minimum} onChange={value => {setDate(value); reset();}}/>
      <Button appearance="product" type="submit" disabled={!date || busy || action.busy || pending}>Find flights</Button>
    </ValidationScope></fieldset></form>
    <ReadNotice pending={search.pending} error={search.error}/>
    {search.data && selected && <><h3>Replacement options</h3>
      {search.data.outbound.items.filter(flight => flight.id !== selected.flight.id).length === 0 && <p className="empty-state">No other flights on this page. Choose another date or page.</p>}
      <ul>{search.data.outbound.items.filter(flight => flight.id !== selected.flight.id).map(flight => <li key={flight.id}><h4>{flight.flightNumber} · {flight.airline.name}</h4><FlightTimes flight={flight}/>
        <Button appearance="product" tone="secondary" disabled={busy || action.busy || pending} onClick={() => {
          setQuote(null);
          void action.run('quote:' + index + ':' + flight.id, async () => {
            const next = await quoteModification(booking.summary.id, {segmentIndex: index, replacementFlightId: flight.id});
            if (next.bookingId !== booking.summary.id || next.segmentIndex !== index || next.originalFlightId !== selected.flight.id || next.replacement.flight.id !== flight.id || next.replacement.cabinClass !== selected.cabinClass) throw new Error('Replacement quote does not match your selection.');
            setQuote(next);
          });
        }}>Review {flight.flightNumber}</Button></li>)}</ul>
      <Pager result={search.data.outbound} change={page => {if (!criteria || busy || action.busy || pending) return; setQuote(null);setCriteria({...criteria,page});}}/>
    </>}
    <ReadNotice pending={action.busy} error={action.error}/>
    {quote && <section aria-label="Replacement quote"><h3>Review {quote.replacement.flight.flightNumber}</h3><FlightTimes flight={quote.replacement.flight}/>
      <FareReview data={quote}/><p>Quotation only. Seats are not reserved until the next step.</p>
      <Button appearance="product" disabled={busy || pending} onClick={() => onReserve(quote)}>Reserve replacement</Button>
    </section>}
  </section>;
}
function Workflow({ id, booking, initialJournal }: {id:string; booking:Booking; initialJournal:string|null}): ReactElement {
  const [journalId, setJournalId] = useState(initialJournal);
  const [journal, setJournal] = useState<ModificationJournal|null>(null);
  const [pending, setPending] = useState<PendingReservation|null>(null);
  const [recovered, setRecovered] = useState(false);
  const [consent, setConsent] = useState(false);
  const [session, setSession] = useState<PaymentSession|null>(null);
  const [payment, setPayment] = useState<Payment|null>(null);
  const [outcome, setOutcome] = useState<CardOutcome|null>(null);
  const [message, setMessage] = useState('');
  const [readError, setReadError] = useState('');
  const [deadlinePassed, setDeadlinePassed] = useState(false);
  const [revision, refresh] = useState(0);
  const action = useTravelAction();
  const bookingHref = '/flights/bookings/' + id;
  const route = bookingHref + '/change-flight';
  useEffect(() => {
    let active = true;
    void Promise.resolve().then(() => {if (active) {setPending(loadPending(id));setRecovered(true);}});
    return () => {active = false;};
  }, [id]);
  useEffect(() => {
    if (!journalId) return;
    const abort = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    async function check(): Promise<void> {
      if (!journalId) return;
      try {
        const next = await readModification(id, journalId, abort.signal);
        if (next.id !== journalId || next.bookingId !== id || next.original?.flightId !== next.originalFlightId || next.replacement?.flightId !== next.replacementFlightId) throw new Error('Modification does not match this booking or its reserved flights.');
        if (abort.signal.aborted) return;
        setJournal(next); setReadError('');
        if (next.status === 'Held') {
          window.history.replaceState(null, '', '/flights/bookings/' + id + '/change-flight?modification=' + encodeURIComponent(next.id));
          // The server's matching journal supersedes an unresolved local request.
          const stored = loadPending(id);
          if (stored?.input.quoteFingerprint === next.quoteFingerprint && stored.input.replacementFlightId === next.replacementFlightId && stored.input.segmentIndex === next.segmentIndex) {
            try {savePending(id,null);setPending(null);} catch { /* Server recovery remains available. */ }
          }
        }
        const pastDeadline = Date.parse(next.deadline) <= Date.now();
        setDeadlinePassed(pastDeadline);
        if (next.status !== 'Held' || pastDeadline) setSession(null);
        if (next.status === 'Held' && next.paymentId) {
          const current = await readMatchedPayment('Flight', id, next.paymentId, abort.signal);
          if (abort.signal.aborted) return;
          setPayment(current);
          if (current.status === 'Processing' || current.status === 'Succeeded' || current.status === 'Cancelled') setSession(null);
        }
        if (next.status === 'Held') timer = setTimeout(() => void check(), 4000);
      } catch (cause: unknown) {
        if (!abort.signal.aborted) {setReadError(flightError(cause)); setSession(null);}
      }
    }
    void check();
    return () => {abort.abort(); if (timer !== undefined) clearTimeout(timer);};
  }, [id, journalId, revision]);
  useEffect(() => {
    if (journal?.status !== 'Held') return;
    const timer = window.setTimeout(() => {setDeadlinePassed(true);setSession(null);}, Math.max(0, Date.parse(journal.deadline) - Date.now()));
    return () => window.clearTimeout(timer);
  }, [journal?.status, journal?.deadline]);
  function rememberJournal(next: ModificationJournal): void {
    if (next.bookingId !== id || next.original?.flightId !== next.originalFlightId || next.replacement?.flightId !== next.replacementFlightId) throw new Error('Reserved modification does not match this booking or its reserved flights.');
    window.history.replaceState(null, '', route + '?modification=' + encodeURIComponent(next.id));
    setJournalId(next.id); setJournal(next); setPending(null);setDeadlinePassed(Date.parse(next.deadline) <= Date.now());
    try {savePending(id, null);} catch { /* The journal URL is already retained. */ }
  }
  async function reserve(request: PendingReservation): Promise<void> {
    await action.run('reserve:' + request.key, async () => {
      savePending(id, request); setPending(request);
      const next = await reserveModification(id, request.input, request.key);
      if (next.segmentIndex !== request.input.segmentIndex || next.replacementFlightId !== request.input.replacementFlightId || next.quoteFingerprint !== request.input.quoteFingerprint) throw new Error('Reserved modification differs from the reviewed quote.');
      rememberJournal(next);
    }, { onFailure: cause => {
      if (cause instanceof ApiError && cause.code === 'MODIFICATION_IN_PROGRESS') {setReadError('An active reservation exists. Reload this workspace to recover it from the server.');}
      if (cause instanceof ApiError && [400, 403, 404, 409, 503].includes(cause.status) && cause.code !== 'MODIFICATION_IN_PROGRESS') {
        try {savePending(id,null);setPending(null);} catch { /* Preserve the recoverable request if storage is unavailable. */ }
      }
    }});
  }
  async function confirm(): Promise<void> {
    if (!journal || !consent || journal.status !== 'Held' || deadlinePassed || readError) return;
    await action.run('confirm:' + journal.id, async () => {await confirmModification(id, journal);refresh(value => value + 1);});
  }
  async function beginPayment(): Promise<void> {
    if (!journal?.paymentId || journal.status !== 'Held' || deadlinePassed || readError || !payment || !['Pending','Failed'].includes(payment.status)) return;
    await action.run('pay:' + journal.id, async () => {
      const next = await openModificationPayment(id,journal.id);
      if (next.payment.id !== journal.paymentId || next.payment.bookingKind !== 'Flight' || next.payment.bookingId !== id || next.payment.amountMinor !== journal.differenceMinor || next.payment.currency !== 'EGP') throw new Error('Payment session does not match the reserved fare difference.');
      if (next.payment.status === 'Processing' || next.payment.status === 'Succeeded' || next.payment.status === 'Cancelled') {
        setSession(null);setOutcome('uncertain');setMessage('Checking the verified payment and modification status.');
      } else {setSession(next);setOutcome(null);setMessage('');}
      refresh(value => value + 1);
    }, {onFailure: () => refresh(value => value + 1)});
  }
  function startAgain(): void {
    if (!journal || journal.status !== 'Released') return;
    window.history.replaceState(null,'',route);
    setJournalId(null);setJournal(null);setDeadlinePassed(false);setConsent(false);setPayment(null);setSession(null);setOutcome(null);setMessage('');setReadError('');action.clear();
  }
  const active = journal?.status === 'Held';
  const expired = active && deadlinePassed;
  const mayPay = Boolean(active && !expired && !readError && journal?.paymentId && payment && ['Pending','Failed'].includes(payment.status) && (outcome === null || outcome === 'declined' || payment.status === 'Failed'));
  const confirmed = booking.summary.status === 'Confirmed';
  return <>
    <p><Link href={bookingHref}>Back to booking</Link></p>
    <section className="panel"><h2>Change booking {booking.summary.reference || ''}</h2><p>Current booking: {readable(booking.summary.status)} · {formatPlatformMoney(booking.summary.totalMinor)}</p>
      <p>Your existing booking remains unchanged until the server applies the replacement.</p></section>
    {!journalId && recovered && confirmed && <>
      {pending && <section className="panel" aria-label="Recover replacement reservation"><h2>Unresolved reservation request</h2><p>Retry the same request to recover its result. Do not create a second reservation.</p><Button appearance="product" loading={action.busy} onClick={() => void reserve(pending)}>Recover reservation</Button></section>}
      <ReplacementSearch booking={booking} pending={Boolean(pending)} busy={action.busy} onReserve={quote => void reserve({input:{segmentIndex:quote.segmentIndex,replacementFlightId:quote.replacement.flight.id,quoteFingerprint:quote.fingerprint},key:crypto.randomUUID()})}/>
    </>}
    {!journalId && readError && <><ReadNotice pending={false} error={readError}/><Button appearance="product" tone="secondary" onClick={() => window.location.reload()}>Recover active flight change</Button></>}
    {!journalId && !confirmed && <p role="status">Only confirmed bookings may be changed.</p>}
    {journalId && !journal && <ReadNotice pending={!readError} error={readError}/>}
    {journal && <section className="panel" aria-label="Modification settlement">
      <h2>Modification status</h2><p role="status">{readable(journal.status)}</p>
      <p>{journal.segmentIndex === 1 ? 'Return flight change' : 'Outbound flight change'} · Reserved schedule (UTC)</p>
      <SnapshotFlight label="Original flight" segment={journal.original}/><SnapshotFlight label="Replacement flight" segment={journal.replacement}/>
      {journal.segmentIndex === 1 && <p>The accepted outbound cancellation policy remains in effect.</p>}
      <FareReview data={journal}/>
      {active && <p>Reservation expires <time dateTime={journal.deadline}>{new Date(journal.deadline).toLocaleString()}</time>.</p>}
      {expired && <p role="status">The deadline has passed. Check the server status before taking another action.</p>}
      {active && !expired && !journal.paymentId && <form onSubmit={event => {event.preventDefault();void confirm();}}>
        <label><Checkbox appearance="product" required checked={consent} onChange={event => setConsent(event.target.checked)}/> I accept the replacement fare and cancellation policy and confirm this flight change.</label>
        <Button appearance="product" type="submit" loading={action.busy} disabled={!consent || Boolean(readError)}>Confirm flight change</Button></form>}
      {active && journal.paymentId && <><h3>Additional payment</h3><p>Pay only the fare difference. The original booking remains confirmed until verified settlement.</p>
        {payment && <p>Payment status: {readable(payment.status)}</p>}
        {message && <p role="status">{message}</p>}
        {mayPay && !session && <Button appearance="product" loading={action.busy} disabled={!publishableKey} onClick={() => void beginPayment()}>Open secure payment</Button>}
        {!publishableKey && <p role="alert">Stripe payment fields are unavailable in this deployment.</p>}
        {session && publishableKey && !expired && !readError && <CardForm key={session.payment.id} session={session} publishableKey={publishableKey} returnPath={route+'?modification='+journal.id} onOutcome={(result,detail) => {setSession(null);setOutcome(result);setMessage(detail);refresh(value => value + 1);}}/>}
      </>}
      {journal.status === 'Applied' && <><p role="status">The flight change has been applied by the server.</p>
        {journal.differenceMinor < 0 && <p>A fare-difference refund of {formatPlatformMoney(-journal.differenceMinor)} is owed. Check the booking refund summary for the verified provider outcome.</p>}
        <ButtonLink href={bookingHref} tone="primary">View updated booking</ButtonLink></>}
      {journal.status === 'Released' && <><p>Replacement reservation released{journal.releaseReason ? ': '+readable(journal.releaseReason) : '.'} Check your booking and any outstanding refund before starting another change.</p><ButtonLink href={bookingHref} tone="secondary">View booking status</ButtonLink><Button appearance="product" tone="quiet" onClick={startAgain}>Find another flight</Button></>}
    </section>}
    <ReadNotice pending={action.busy} error={action.error || (journal ? readError : '')}/>
    {journalId && <Button appearance="product" tone="secondary" disabled={action.busy} onClick={() => refresh(value => value+1)}>Refresh modification status</Button>}
  </>;
}
function OwnerWorkspace({id, initialJournal}: {id:string; initialJournal:string|null}): ReactElement {
  const booking = useTravelRead<Booking>('/flight-bookings/'+encodeURIComponent(id),0);
  const availability = useTravelRead<ModificationAvailability>(booking.data ? '/flight-bookings/'+encodeURIComponent(id)+'/modifications' : null,0);
  return <><ReadNotice pending={booking.pending || availability.pending} error={booking.error || availability.error}/>
    {availability.error && <Button appearance="product" tone="secondary" onClick={() => window.location.reload()}>Retry availability</Button>}
    {availability.data && !availability.data.enabled && <p role="status">Flight changes are unavailable in this deployment.</p>}
    {booking.data && availability.data?.enabled && <Workflow id={id} booking={booking.data} initialJournal={initialJournal ?? availability.data.active?.id ?? null}/>}</>;
}
export function FlightModificationWorkspace({id, initialJournal}: {id:string; initialJournal:string|null}): ReactElement {
  return <TravelFrame title="Change flight"><TravelGate roles={['RegisteredUser']}>{() => <OwnerWorkspace key={id} id={id} initialJournal={initialJournal}/>}</TravelGate></TravelFrame>;
}
