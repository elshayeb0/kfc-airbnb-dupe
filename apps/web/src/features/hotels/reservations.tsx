'use client';

import Link from 'next/link';
import { useState, type ReactElement } from 'react';
import { bookedGroups, bookingPath, displayUsd, hotelAction, readHotelResource, type Booking, type CancellationQuote, type HotelReview, type Page } from '../../lib/hotels-api';
import type { Actor } from '../../lib/api';
import { ActionForm, Loading, Pager, formText, useProductRead } from '../accounts/product-data';
import { RoleAccess } from '../accounts/role-access';
import { Policies, QuotedRooms } from './hotel-detail';
import { ReviewFields } from './reviews';

export function ReservationList({path}: {path:string}): ReactElement {
  const [group, setGroup] = useState('');
  const [page, setPage] = useState(1);
  const state = useProductRead<Page<Booking>>(path + '?page=' + page + (group ? '&group=' + group : ''), 0);
  return <section className="domain-stack"><label>Reservation group<select value={group} onChange={e => {setGroup(e.target.value); setPage(1);}}>
    <option value="">All reservations</option>{bookedGroups.map(g => <option value={g} key={g}>{g === 'PendingPayment' ? 'Pending payment' : g}</option>)}</select></label>
    {state.phase !== 'ready' ? <Loading state={state} /> : <>{!state.data.items.length && <p className="empty-state">No reservations in this group.</p>}
      {state.data.items.map(b => <article className="panel" key={b.summary.id}><p className="eyebrow">{b.summary.status}</p>
        <h3><Link href={'/hotels/bookings/' + b.summary.id}>{b.summary.providerName}</Link></h3><p>{b.checkInDate} – {b.checkOutDate} · {b.summary.owner.name}</p>
        <p>{b.rooms.map(q => q.room.roomNumber).join(', ')} · {b.rooms.reduce((n,q) => n + q.adultCount + q.childrenAges.length,0)} guests · {displayUsd(b.summary.totalUsdMinor)}</p>
        {b.summary.reference && <p>Reference {b.summary.reference}</p>}<Link href={'/hotels/bookings/' + b.summary.id}>Reservation details</Link>
      </article>)}<Pager page={page} size={state.data.pageSize} total={state.data.total} change={setPage} /></>}</section>;
}
export function MyReservations(): ReactElement {
  return <RoleAccess roles={['RegisteredUser']} path="/hotels/bookings">{() => <div className="domain-stack"><header><Link className="back-link" href="/account">Your account</Link><h1>Hotel reservations</h1></header>
    <ReservationList path="/hotel-bookings" /></div>}</RoleAccess>;
}
function Cancellation({id,refresh}: {id:string;refresh: () => void}): ReactElement {
  const [quote,setQuote] = useState<CancellationQuote | null>(null);
  return <section className="panel"><h2>Cancel reservation</h2><p>Check the current refund amount before confirming cancellation.</p>
    <ActionForm label={quote ? 'Refresh cancellation quote' : 'Get cancellation quote'} submit={async () => {
      setQuote(null); setQuote(await readHotelResource<CancellationQuote>(bookingPath(id) + '/cancellation-quote', new AbortController().signal));
    }}/>
    {quote && <div><h3>Quoted refund {displayUsd(quote.refundUsdMinor)}</h3><p>Policy version {quote.policyVersion} · Eligible until {new Date(quote.eligibleUntil).toLocaleString()}</p>
      <ActionForm key={quote.fingerprint} label="Confirm cancellation" submit={async (_data,key) => { await hotelAction('POST',bookingPath(id) + '/cancel',{confirmed:true,quoteFingerprint:quote.fingerprint},key); refresh(); }}>
        <label className="consent"><input type="checkbox" required />Cancel all rooms in this reservation.</label></ActionForm></div>}</section>;
}
function Reservation({id,actor}: {id:string;actor:Actor}): ReactElement {
  const [revision,refresh] = useState(0);
  const [review,setReview] = useState<HotelReview | null>(null);
  const state = useProductRead<Booking>(bookingPath(id), revision);
  if (state.phase !== 'ready') return <Loading state={state} />;
  const b = state.data;
  const own = actor.role === 'RegisteredUser' && b.summary.owner.id === actor.id;
  return <div className="domain-stack"><header><Link className="back-link" href={own ? '/hotels/bookings' : actor.role === 'HotelModerator' ? '/hotels/manage' : '/admin'}>Back to reservations</Link>
    <p className="eyebrow">Hotel reservation · {b.summary.status}</p><h1>{b.hotel.name}</h1><p>{b.checkInDate} – {b.checkOutDate} · {b.summary.owner.name}</p>
    {b.summary.reference && <p>Booking reference <strong>{b.summary.reference}</strong></p>}</header>
    <section className="panel"><h2>Reservation details</h2><QuotedRooms rooms={b.rooms} /><Policies policies={b.policies} />
      <p>Total <strong>{displayUsd(b.summary.totalUsdMinor)}</strong></p>
      {b.summary.holdExpiresAt && <p>Payment deadline {new Date(b.summary.holdExpiresAt).toLocaleString()}</p>}
      {b.summary.invalidationReason && <p role="status">{b.summary.invalidationReason}</p>}
      {b.policyAcceptedAt && <p>Policies accepted {new Date(b.policyAcceptedAt).toLocaleString()}</p>}
      {b.cancellation && <p>Cancelled {new Date(b.cancellation.occurredAt).toLocaleString()} · Refund amount {displayUsd(b.cancellation.refundUsdMinor)}</p>}
      {b.summary.refund && <p>Refund {b.summary.refund.status} · {displayUsd(b.summary.refund.amountUsdMinor)}</p>}
      {own && b.summary.status === 'PendingPayment' && !b.summary.invalidationReason && <Link className="hero-link" href={'/checkout/Hotel/' + id}>Continue payment</Link>}
      <button type="button" className="secondary" onClick={() => refresh(x => x + 1)}>Refresh reservation status</button></section>
    {own && b.summary.status === 'Confirmed' && <Cancellation id={id} refresh={() => refresh(x => x + 1)} />}
    {own && b.summary.status === 'Completed' && <section className="panel"><h2>Review your stay</h2>{review ? <p role="status">Your review was published.</p> : <ActionForm label="Publish review" submit={async (data,key) => {
      setReview(await hotelAction<HotelReview>('POST',bookingPath(id) + '/review',{rating:Number(data.get('rating')),body:formText(data,'body')},key));
    }}><ReviewFields review={null} /></ActionForm>}<Link href={'/hotels/' + b.hotel.id}>View and manage reviews</Link></section>}</div>;
}
export function ReservationDetail({id}: {id:string}): ReactElement {
  return <RoleAccess roles={['RegisteredUser','Administrator','HotelModerator']} path={'/hotels/bookings/' + id}>{actor => <Reservation id={id} actor={actor} />}</RoleAccess>;
}
