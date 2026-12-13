'use client';

import { TransactionHeading, TransactionLedger } from '../../components/ui/product-workflow';

import Link from 'next/link';
import { ButtonLink } from '../../components/ui/button';
import { ProductDialog } from '../../components/ui/product-dialog';
import { useEffect, useRef, useState, type ReactElement } from 'react';
import { bookedGroups, bookingPath, formatPlatformMoney, hotelAction, readHotelResource, type Booking, type CancellationQuote, type HotelReview, type Page } from '../../lib/hotels-api';
import type { Actor } from '../../lib/api';
import { readable } from '../../lib/flight-api';
import styles from '../booking-browse.module.css';
import history from '../booking-history.module.css';
import { ActionForm, Loading, Pager, formText, useProductRead } from '../accounts/product-data';
import { RoleAccess } from '../accounts/role-access';
import { Policies, QuotedRooms } from './hotel-detail';
import { ReviewFields } from './reviews';
import { Select, Checkbox } from '../../components/ui/form-controls';

export function ReservationList({path}: {path:string}): ReactElement {
  const [group, setGroup] = useState('');
  const [page, setPage] = useState(1);
  const state = useProductRead<Page<Booking>>(path + '?page=' + page + (group ? '&group=' + group : ''), 0);
  return <section className={history.history} aria-label="Hotel reservation history"><label className={`aero-search-console ${history.filter}`}>
      Reservation group<Select appearance="product" className="aero-optical-select" value={group} onChange={e => {setGroup(e.target.value); setPage(1);}}>
    <option value="">All reservations</option>{bookedGroups.map(g => <option value={g} key={g}>{g === 'PendingPayment' ? 'Pending payment' : g}</option>)}</Select></label>
    {state.phase !== 'ready' ? <Loading state={state} /> : <>{!state.data.items.length && <div className={history.empty}>
      <h2>No hotel reservations</h2>
      <p>No reservations in this group.</p>
    </div>}
      {state.data.items.length > 0 && <ul className={history.list}>{state.data.items.map(booking => {
        const guests: number = booking.rooms.reduce((count, room) => count + room.adultCount + room.childrenAges.length, 0);
        return <li className={history.record} key={booking.summary.id}><div>
          <h3><Link href={`/hotels/bookings/${booking.summary.id}`}>{booking.summary.providerName}</Link></h3>
          <p className={history.recordData}><time dateTime={booking.checkInDate}>{booking.checkInDate}</time> – <time dateTime={booking.checkOutDate}>{booking.checkOutDate}</time> · {booking.summary.owner.name}</p>
          <p className={history.recordData}>Rooms {booking.rooms.map(item => item.room.roomNumber).join(', ')} · {guests} {guests === 1 ? 'guest' : 'guests'}</p>
          {booking.summary.reference && <p className={history.recordData}>Reference {booking.summary.reference}</p>}
        </div><div className={history.recordTotal}><span className={styles.bookingStatus} data-confirmed={booking.summary.status === 'Confirmed'}>{readable(booking.summary.status)}</span>
          <strong>{formatPlatformMoney(booking.summary.totalMinor)}</strong></div></li>;
      })}</ul>}<Pager page={page} size={state.data.pageSize} total={state.data.total} change={setPage} /></>}</section>;
}
export function MyReservations(): ReactElement {
  return <RoleAccess roles={['RegisteredUser']} path="/hotels/bookings">{() => <div className="domain-stack aero-history-page" data-aero-optics="actions">
    <TransactionHeading
      ancestors={[{label:'Hotels',href:'/hotels'}]}
      current="Bookings"
      title="Hotel reservations"
      action={<ButtonLink tone="secondary" href="/hotels">Find a stay</ButtonLink>}
    />
    <ReservationList path="/hotel-bookings" /></div>}</RoleAccess>;
}
function Cancellation({id,refresh}: {id:string;refresh: () => void}): ReactElement {
  const [quote, setQuote] = useState<CancellationQuote | null>(null);
  const [pending, setPending] = useState(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const triggerRegion = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (quote && dialog.current && !dialog.current.open) dialog.current.showModal();
  }, [quote]);

  return <section className="panel">
    <h2>Cancel reservation</h2>
    <div ref={triggerRegion}><ActionForm tone="quiet" label="Review cancellation" submit={async () => {
      setQuote(await readHotelResource<CancellationQuote>(bookingPath(id) + '/cancellation-quote', new AbortController().signal));
    }} /></div>
    {quote && <ProductDialog dialogRef={dialog} title="Cancel the entire reservation?" pending={pending}
      onClose={() => { setQuote(null); triggerRegion.current?.querySelector('button')?.focus(); }}>
      <p>Quoted refund <strong>{formatPlatformMoney(quote.refundMinor)}</strong></p>
      <p>Eligible until {new Date(quote.eligibleUntil).toLocaleString()} · Policy version {quote.policyVersion}</p>
      <ActionForm key={quote.fingerprint} tone="danger" label="Confirm cancellation" onPendingChange={setPending}
        submit={async (_data, key) => {
          await hotelAction('POST', bookingPath(id) + '/cancel', { confirmed: true, quoteFingerprint: quote.fingerprint }, key);
          dialog.current?.close();
          refresh();
        }}>
        <label className="consent"><Checkbox appearance="product" required />Cancel all rooms in this reservation.</label>
      </ActionForm>
    </ProductDialog>}
  </section>;
}

function Reservation({id,actor}: {id:string;actor:Actor}): ReactElement {
  const [revision,refresh] = useState(0);
  const [review,setReview] = useState<HotelReview | null>(null);
  const state = useProductRead<Booking>(bookingPath(id), revision);
  if (state.phase !== 'ready') return <Loading state={state} />;
  const b = state.data;
  const own = actor.role === 'RegisteredUser' && b.summary.owner.id === actor.id;
  return <div className="domain-stack"><header><Link className="back-link" href={own ? '/hotels/bookings' : actor.role === 'HotelModerator' ? '/hotels/manage' : '/admin'}>Back to reservations</Link>
    <p className={styles.bookingStatus} data-confirmed={b.summary.status === 'Confirmed'}>Hotel reservation · {readable(b.summary.status)}</p><h1>{b.hotel.name}</h1><p>{b.checkInDate} – {b.checkOutDate} · {b.summary.owner.name}</p>
    {b.summary.reference && <p>Booking reference <strong>{b.summary.reference}</strong></p>}</header>
    <TransactionLedger as="section" className={`panel ${history.bookingDetail}`}><h2>Reservation details</h2><QuotedRooms rooms={b.rooms} /><Policies policies={b.policies} />
      <p>Total <strong>{formatPlatformMoney(b.summary.totalMinor)}</strong></p>
      {b.summary.holdExpiresAt && <p>Payment deadline {new Date(b.summary.holdExpiresAt).toLocaleString()}</p>}
      {b.summary.invalidationReason && <p role="status">{b.summary.invalidationReason}</p>}
      {b.policyAcceptedAt && <p>Policies accepted {new Date(b.policyAcceptedAt).toLocaleString()}</p>}
      {b.cancellation && <p>Cancelled {new Date(b.cancellation.occurredAt).toLocaleString()} · Refund amount {formatPlatformMoney(b.cancellation.refundMinor)}</p>}
      {b.summary.refund && <p>Refund {b.summary.refund.status} · {formatPlatformMoney(b.summary.refund.amountMinor)}</p>}
      {own && b.summary.status === 'PendingPayment' && !b.summary.invalidationReason && <ButtonLink tone="primary" href={'/checkout/Hotel/' + id}>Continue payment</ButtonLink>}
      <button type="button" className="secondary" onClick={() => refresh(x => x + 1)}>Refresh reservation status</button></TransactionLedger>
    {own && b.summary.status === 'Confirmed' && <Cancellation id={id} refresh={() => refresh(x => x + 1)} />}
    {own && b.summary.status === 'Completed' && <section className="panel"><h2>Review your stay</h2>{review ? <p role="status">Your review was published.</p> : <ActionForm label="Publish review" submit={async (data,key) => {
      setReview(await hotelAction<HotelReview>('POST',bookingPath(id) + '/review',{rating:Number(data.get('rating')),body:formText(data,'body')},key));
    }}><ReviewFields review={null} /></ActionForm>}<Link href={'/hotels/' + b.hotel.id}>View and manage reviews</Link></section>}</div>;
}
export function ReservationDetail({id}: {id:string}): ReactElement {
  return <RoleAccess roles={['RegisteredUser','Administrator','HotelModerator']} path={'/hotels/bookings/' + id}>{actor => <Reservation id={id} actor={actor} />}</RoleAccess>;
}
