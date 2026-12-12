'use client';

import { TransactionLedger } from '../../components/ui/product-workflow';

import { PaginatedList } from '../../components/ui/paginated-list';

import Link from 'next/link';
import { useEffect, useRef, useState, type FormEvent, type ReactElement } from 'react';
import { bookingGroups, changeTravel, downloadTravel, readTravel, readable, formatPlatformMoney, type Booking, type CancellationQuote, type Page } from '../../lib/flight-api';
import styles from '../booking-browse.module.css';
import history from '../booking-history.module.css';
import { Button, ButtonLink } from '../../components/ui/button';
import { Select } from '../../components/ui/form-controls';
import { ValidationScope, ValidatedInput, ValidatedSelect } from '../foundation/validation-scope';
import { ProductDialog } from '../../components/ui/product-dialog';
import { SegmentBreakdown } from './reserve';
import { Pager, ReadNotice, TravelFrame, TravelGate, useTravelAction, useTravelRead } from './travel-ui';
import type { ModificationAvailability } from '../../lib/flight-modification-api';

export function BookingRows({ items }: {items: Booking[]}): ReactElement {
  return items.length ? <ul className={history.list}>{items.map(booking => <li className={history.record} key={booking.summary.id}>
    <div><h3><Link href={`/flights/bookings/${booking.summary.id}`}>{booking.segments.map(segment => `${segment.flight.departureAirport.id} → ${segment.flight.arrivalAirport.id}`).join(' / ')}</Link></h3>
      <p className={history.recordData}><time dateTime={booking.summary.travelStartDate}>{booking.summary.travelStartDate}</time> · {booking.segments.map(segment => `${segment.flight.flightNumber} ${readable(segment.cabinClass)}`).join(' / ')}</p>
      {booking.summary.reference && <p className={history.recordData}>Reference {booking.summary.reference}</p>}
      <p className={history.recordData}>{booking.passengers.map(passenger => passenger.fullName + (passenger.seats.length ? ` (${passenger.seats.map(seat => seat.seatNumber).join(', ')})` : '')).join(', ')}</p>
    </div>
    <div className={history.recordTotal}><span className={styles.bookingStatus} data-confirmed={booking.summary.status === 'Confirmed'}>{readable(booking.summary.status)}</span>
      <strong>{formatPlatformMoney(booking.summary.totalMinor)}</strong></div>
  </li>)}</ul> : <div className={history.empty}>
      <h2>No flight bookings</h2>
      <p>No bookings in this group.</p>
    </div>;
}
function History(): ReactElement {
  const [group,setGroup]=useState('');
  const [page,setPage]=useState(1);
  const result = useTravelRead<Page<Booking>>('/flight-bookings?page='+page+(group?'&group='+group:''),0);
  return <section aria-label="Flight booking history" className={history.history}><label className={`aero-search-console ${history.filter}`}>
      Booking group<Select appearance="product" className="aero-optical-select" value={group} onChange={e=>{setGroup(e.target.value);setPage(1);}}><option value="">All bookings</option>{bookingGroups.map(g=><option key={g} value={g}>{readable(g)}</option>)}</Select></label>
    <ReadNotice {...result}/>{result.data && <><BookingRows items={result.data.items}/><Pager result={result.data} change={setPage}/></>}</section>;
}
export function FlightHistory(): ReactElement {
  return <TravelFrame title="My flight bookings" trail={{ancestors:[{label:"Flights",href:"/flights"}],current:"Bookings"}}
    headingAction={<ButtonLink tone="secondary" href="/flights">
      Find a flight
    </ButtonLink>}><TravelGate roles={['RegisteredUser']}>{()=><History/>}</TravelGate></TravelFrame>;
}
function SeatForm({ booking, changed }: { booking: Booking; changed: () => void }): ReactElement | null {
  const [segment, setSegment] = useState(0);
  const action = useTravelAction();
  const choices = booking.segments.map((s,i)=>({index:i,segment:s,layout:s.flight.cabins.find(c=>c.cabinClass===s.cabinClass)?.seatLayout})).filter(s=>s.layout);
  if (!choices.length) return null;
  const active = choices.find(c=>c.index===segment) ?? choices[0]!;
  async function choose(e: FormEvent<HTMLFormElement>): Promise<void> {
    e.preventDefault();
    const d = new FormData(e.currentTarget);
    const body = {segmentIndex:active.index, passengerIndex:Number(d.get('passenger')),seatNumber:String(d.get('seat')).trim().toUpperCase()};
    await action.run(JSON.stringify(body), async key=>{await changeTravel('PATCH','/flight-bookings/'+booking.summary.id+'/seat',body,key);changed();}, {
      fieldsByCode: { INVALID_SEAT: 'seatNumber', SEAT_TAKEN: 'seatNumber', SEAT_NOT_APPLICABLE: 'passengerIndex' }
    });
  }
  return <form className="panel" aria-label="Choose a seat" onSubmit={choose} onChange={action.clear}><ValidationScope errors={action.fields}><h2>Choose a seat</h2><p>Seat selection closes one hour before departure.</p><label>Flight<ValidatedSelect validationField="segmentIndex" appearance="product" disabled={action.busy} value={active.index} onChange={e=>setSegment(Number(e.target.value))}>{choices.map(c=><option key={c.index} value={c.index}>{c.segment.flight.flightNumber}</option>)}</ValidatedSelect></label>
    <label>Passenger<ValidatedSelect validationField="passengerIndex" appearance="product" name="passenger" disabled={action.busy} required>{active.segment.charges.filter(c=>c.seatCount>0).map(c=><option key={c.passengerIndex} value={c.passengerIndex}>{booking.passengers[c.passengerIndex]?.fullName}</option>)}</ValidatedSelect></label>
    <label>Seat number<ValidatedInput validationField="seatNumber" appearance="product" disabled={action.busy} name="seat" pattern="[1-9][0-9]{0,2}[A-Za-z]" maxLength={4} required/></label><p className="muted">Rows {active.layout?.firstRow}–{active.layout?.lastRow} · Letters {active.layout?.letters.join(', ')}</p>
    <Button appearance="product" type="submit" loading={action.busy}>Save seat</Button><ReadNotice pending={false} error={action.error}/></ValidationScope></form>;
}
function Detail({ id, traveler }: { id:string; traveler:boolean }): ReactElement {
  const [version,setVersion]=useState(0);
  const result=useTravelRead<Booking>('/flight-bookings/'+encodeURIComponent(id),version);
  const [quote,setQuote]=useState<CancellationQuote|null>(null);
  const cancellationDialog = useRef<HTMLDialogElement>(null);
  const cancellationTrigger = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    if (quote && cancellationDialog.current && !cancellationDialog.current.open) {
      cancellationDialog.current.showModal();
    }
  }, [quote]);
  const action=useTravelAction();
  const b=result.data;
  const modification = useTravelRead<ModificationAvailability>(traveler && b?.summary.status === 'Confirmed' ? '/flight-bookings/'+encodeURIComponent(id)+'/modifications' : null, version);
  return <><ReadNotice {...result}/>{b && <><TransactionLedger as="section" className={`panel ${history.bookingDetail}`}>
    <div className={history.receiptHeader}>
      <div>
        {b.summary.reference && <p>Booking reference</p>}
        <h2>{b.summary.reference || b.summary.providerName}</h2>
      </div>
      <div className={history.receiptTotal}>
        <span role="status" className={styles.bookingStatus} data-confirmed={b.summary.status === 'Confirmed'}>{readable(b.summary.status)}</span>
        <strong>{formatPlatformMoney(b.summary.totalMinor)}</strong>
      </div>
    </div>
    <SegmentBreakdown segments={b.segments} passengers={b.passengers}/>
    {b.summary.invalidationReason && <p>{readable(b.summary.invalidationReason)}</p>}
    <PaginatedList items={b.passengers.map((passenger, index) => ({passenger, index})).filter(row => row.passenger.seats.length > 0)} label="Assigned passenger seats">{rows => rows.map(({passenger:p,index:i})=><p key={i}>{p.fullName} · {p.seats.map(s=>b.segments[s.segmentIndex]?.flight.flightNumber+' seat '+s.seatNumber).join(' / ')}</p>)}</PaginatedList>
    {b.summary.holdExpiresAt && <p>Hold expires {new Date(b.summary.holdExpiresAt).toLocaleString()}.</p>}
    {b.summary.status==='PendingPayment' && traveler && <ButtonLink tone="primary" href={'/checkout/Flight/'+id}>Continue to checkout</ButtonLink>}
    {b.cancellation && <p>Cancelled by {b.cancellation.cause.toLowerCase()} · {new Date(b.cancellation.occurredAt).toLocaleString()}{b.cancellation.refundMinor!==null?' · Refund amount '+formatPlatformMoney(b.cancellation.refundMinor):''}</p>}
    {b.summary.refundSummary ? <section aria-label="Booking refund summary"><h3>Refunds</h3><p>Verified refunded: {formatPlatformMoney(b.summary.refundSummary.refundedMinor)} · Pending: {formatPlatformMoney(b.summary.refundSummary.pendingMinor)} · Failed: {formatPlatformMoney(b.summary.refundSummary.failedMinor)}</p></section> : b.summary.refund && <p>Refund · {formatPlatformMoney(b.summary.refund.amountMinor)} · {b.summary.refund.status}</p>}
    {b.summary.status==='Confirmed' && traveler && <div className="action-row"><Button appearance="product" disabled={action.busy} onClick={()=>void action.run('ticket',()=>downloadTravel('/flight-bookings/'+id+'/e-ticket','e-ticket-'+id+'.pdf'))}>Download e-ticket</Button>
      {modification.data?.enabled && <ButtonLink tone="secondary" href={'/flights/bookings/'+id+'/change-flight'}>{modification.data.active ? 'Resume flight change' : 'Change flight'}</ButtonLink>}
      <Button ref={cancellationTrigger} appearance="product" tone="quiet" disabled={action.busy} aria-haspopup="dialog" onClick={()=>void action.run('quote',async()=>setQuote(await readTravel<CancellationQuote>('/flight-bookings/'+id+'/cancellation-quote',new AbortController().signal)))}>Review cancellation</Button></div>}
    {quote && b.summary.status === 'Confirmed' && <ProductDialog
      dialogRef={cancellationDialog}
      title="Cancel the entire booking?"
      pending={action.busy}
      onClose={() => { setQuote(null); cancellationTrigger.current?.focus(); }}
    >
      <p>Quoted refund <strong>{formatPlatformMoney(quote.refundMinor)}</strong></p>
      <p>Eligible until {new Date(quote.eligibleUntil).toLocaleString()}.</p>
      <ReadNotice pending={false} error={action.error}/>
      <Button appearance="product" tone="danger" loading={action.busy}
        onClick={() => void action.run('cancel:' + quote.fingerprint, async key => {
          await changeTravel('POST', '/flight-bookings/' + id + '/cancel', { confirmed: true, quoteFingerprint: quote.fingerprint }, key);
          cancellationDialog.current?.close();
          setQuote(null);
          setVersion(value => value + 1);
        })}>Confirm cancellation</Button>
    </ProductDialog>}
    <ReadNotice pending={false} error={action.error}/><button className="secondary" disabled={action.busy} onClick={()=>{setQuote(null);setVersion(v=>v+1);}}>Refresh booking status</button></TransactionLedger>
    {traveler && b.summary.status==='Confirmed' && <SeatForm booking={b} changed={()=>setVersion(v=>v+1)}/>}</>}</>;
}
export function FlightBookingDetail({id}: {id:string}): ReactElement {
  return <TravelFrame title="Flight booking"><TravelGate roles={['RegisteredUser','Administrator','AirlineModerator']}>{actor=><><div><Link className={styles.backLink} href={actor.role==='RegisteredUser'?'/flights/bookings':actor.role==='Administrator'?'/admin':'/flights/manage'}>Back to bookings</Link></div><Detail key={id} id={id} traveler={actor.role==='RegisteredUser'}/></>}</TravelGate></TravelFrame>;
}
