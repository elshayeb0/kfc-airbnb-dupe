'use client';

import Link from 'next/link';
import { useState, type FormEvent, type ReactElement } from 'react';
import { bookingGroups, changeTravel, downloadTravel, readTravel, readable, usd, type Booking, type CancellationQuote, type Page } from '../../lib/flight-api';
import { SegmentBreakdown } from './reserve';
import { Pager, ReadNotice, TravelFrame, TravelGate, useTravelAction, useTravelRead } from './travel-ui';

export function BookingRows({ items }: {items: Booking[]}): ReactElement {
  return <>{items.length ? <ul className="reference-list">{items.map(b=><li key={b.summary.id}><div><strong><Link href={'/flights/bookings/'+b.summary.id}>{b.summary.reference || b.segments.map(s=>s.flight.flightNumber).join(' / ')}</Link></strong>
    <span>{b.summary.travelStartDate} · {b.segments.map(s=>s.flight.flightNumber+' '+readable(s.cabinClass)).join(' / ')} · {readable(b.summary.status)}</span>
    <p className="muted">{b.passengers.map(p=>p.fullName + (p.seats.length ? ' ('+p.seats.map(s=>s.seatNumber).join(', ')+')':'')).join(', ')}</p></div></li>)}</ul> : <p className="empty-state">No bookings in this group.</p>}</>;
}
function History(): ReactElement {
  const [group,setGroup]=useState('');
  const [page,setPage]=useState(1);
  const result = useTravelRead<Page<Booking>>('/flight-bookings?page='+page+(group?'&group='+group:''),0);
  return <section className="panel"><label>Booking group<select value={group} onChange={e=>{setGroup(e.target.value);setPage(1);}}><option value="">All bookings</option>{bookingGroups.map(g=><option key={g} value={g}>{readable(g)}</option>)}</select></label>
    <ReadNotice {...result}/>{result.data && <><BookingRows items={result.data.items}/><Pager result={result.data} change={setPage}/></>}</section>;
}
export function FlightHistory(): ReactElement {
  return <TravelFrame title="My flight bookings"><Link href="/flights">Find a flight</Link><TravelGate roles={['RegisteredUser']}>{()=><History/>}</TravelGate></TravelFrame>;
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
    await action.run(JSON.stringify(body), async key=>{await changeTravel('PATCH','/flight-bookings/'+booking.summary.id+'/seat',body,key);changed();});
  }
  return <form className="panel" onSubmit={choose}><h2>Choose a seat</h2><p>Seat selection closes one hour before departure.</p><label>Flight<select value={active.index} onChange={e=>setSegment(Number(e.target.value))}>{choices.map(c=><option key={c.index} value={c.index}>{c.segment.flight.flightNumber}</option>)}</select></label>
    <label>Passenger<select name="passenger" required>{active.segment.charges.filter(c=>c.seatCount>0).map(c=><option key={c.passengerIndex} value={c.passengerIndex}>{booking.passengers[c.passengerIndex]?.fullName}</option>)}</select></label>
    <label>Seat number<input name="seat" pattern="[1-9][0-9]{0,2}[A-Za-z]" maxLength={4} required/></label><p className="muted">Rows {active.layout?.firstRow}–{active.layout?.lastRow} · Letters {active.layout?.letters.join(', ')}</p>
    <button disabled={action.busy}>Save seat</button><ReadNotice pending={false} error={action.error}/></form>;
}
function Detail({ id, traveler }: { id:string; traveler:boolean }): ReactElement {
  const [version,setVersion]=useState(0);
  const result=useTravelRead<Booking>('/flight-bookings/'+encodeURIComponent(id),version);
  const [quote,setQuote]=useState<CancellationQuote|null>(null);
  const action=useTravelAction();
  const b=result.data;
  return <><ReadNotice {...result}/>{b && <><section className="panel"><h2>{b.summary.reference || b.summary.providerName}</h2><p role="status">{readable(b.summary.status)}</p>
    <SegmentBreakdown segments={b.segments} passengers={b.passengers}/><p><strong>Total · {usd(b.summary.totalUsdMinor)}</strong></p>
    {b.summary.invalidationReason && <p>{readable(b.summary.invalidationReason)}</p>}
    {b.passengers.map((p,i)=>p.seats.length>0 && <p key={i}>{p.fullName} · {p.seats.map(s=>b.segments[s.segmentIndex]?.flight.flightNumber+' seat '+s.seatNumber).join(' / ')}</p>)}
    {b.summary.holdExpiresAt && <p>Hold expires {new Date(b.summary.holdExpiresAt).toLocaleString()}.</p>}
    {b.summary.status==='PendingPayment' && traveler && <Link className="button-link" href={'/checkout/Flight/'+id}>Continue to checkout</Link>}
    {b.cancellation && <p>Cancelled by {b.cancellation.cause.toLowerCase()} · {new Date(b.cancellation.occurredAt).toLocaleString()}{b.cancellation.refundUsdMinor!==null?' · Refund amount '+usd(b.cancellation.refundUsdMinor):''}</p>}
    {b.summary.refund && <p>Refund · {usd(b.summary.refund.amountUsdMinor)} · {b.summary.refund.status}</p>}
    {b.summary.status==='Confirmed' && traveler && <div className="action-row"><button disabled={action.busy} onClick={()=>void action.run('ticket',()=>downloadTravel('/flight-bookings/'+id+'/e-ticket','e-ticket-'+id+'.pdf'))}>Download e-ticket</button>
      <button disabled={action.busy} className="secondary" onClick={()=>void action.run('quote',async()=>setQuote(await readTravel<CancellationQuote>('/flight-bookings/'+id+'/cancellation-quote',new AbortController().signal)))}>Review cancellation</button></div>}
    {quote && b.summary.status==='Confirmed' && <section className="notice"><h3>Cancel the entire booking?</h3><p>Quoted refund · {usd(quote.refundUsdMinor)}. Eligible until {new Date(quote.eligibleUntil).toLocaleString()}.</p><div className="action-row"><button className="danger" disabled={action.busy} onClick={()=>void action.run('cancel:'+quote.fingerprint,async key=>{await changeTravel('POST','/flight-bookings/'+id+'/cancel',{confirmed:true,quoteFingerprint:quote.fingerprint},key);setQuote(null);setVersion(v=>v+1);})}>Confirm cancellation</button><button disabled={action.busy} className="secondary" onClick={()=>setQuote(null)}>Keep booking</button></div></section>}
    <ReadNotice pending={false} error={action.error}/><button className="secondary" disabled={action.busy} onClick={()=>{setQuote(null);setVersion(v=>v+1);}}>Refresh booking status</button></section>
    {traveler && b.summary.status==='Confirmed' && <SeatForm booking={b} changed={()=>setVersion(v=>v+1)}/>}</>}</>;
}
export function FlightBookingDetail({id}: {id:string}): ReactElement {
  return <TravelFrame title="Flight booking"><TravelGate roles={['RegisteredUser','Administrator','AirlineModerator']}>{actor=><><Link href={actor.role==='RegisteredUser'?'/flights/bookings':actor.role==='Administrator'?'/admin':'/flights/manage'}>Back to bookings</Link><Detail key={id} id={id} traveler={actor.role==='RegisteredUser'}/></>}</TravelGate></TravelFrame>;
}
