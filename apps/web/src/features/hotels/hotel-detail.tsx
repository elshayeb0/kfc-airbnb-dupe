'use client';

import Link from 'next/link';
import { useState, type ReactElement } from 'react';
import { useRouter } from 'next/navigation';
import { displayUsd, hotelAction, propertyPath, type Booking, type Hotel, type HotelPolicies, type Page, type Preview, type Room, type RoomGuests, type RoomQuote, type Stay } from '../../lib/hotels-api';
import { saveFavourite } from '../../lib/accounts-api';
import { useActor } from '../community/use-actor';
import { ImageGallery } from '../community/image-gallery';
import { ActionForm, Loading, Pager, useProductRead } from '../accounts/product-data';
import { readStay, StayFields } from './hotel-search';
import { Reviews } from './reviews';

export function Policies({policies}: {policies: HotelPolicies}): ReactElement {
  return <div><p>Check-in {policies.checkInTime} · Check-out {policies.checkOutTime} ({policies.timeZone})</p>
    <h3>Cancellation policy</h3><ul>{policies.tiers.map(t => <li key={t.daysBefore}>{t.daysBefore} or more days before check-in · {t.refundPercentage}% refund</li>)}</ul></div>;
}
export function QuotedRooms({rooms}: {rooms: RoomQuote[]}): ReactElement {
  return <ul>{rooms.map(q => <li key={q.room.id}><strong>{q.room.type} · {q.room.roomNumber}</strong><br />
    {q.adultCount} adults · {q.childrenAges.length} children{q.childrenAges.length > 0 && ' (ages ' + q.childrenAges.join(', ') + ')'} · {q.nightCount} nights at {displayUsd(q.nightlyPriceUsdMinor)} · {displayUsd(q.stayTotalUsdMinor)}</li>)}</ul>;
}
function ReservationPreview({preview}: {preview: Preview}): ReactElement {
  const router = useRouter();
  return <section className="panel"><h2>Review your reservation</h2><p>{preview.selection.checkInDate} to {preview.selection.checkOutDate}</p><QuotedRooms rooms={preview.rooms} />
    <Policies policies={preview.policies} /><p><strong>Total {displayUsd(preview.totalUsdMinor)}</strong></p>
    <p>Continuing holds all selected rooms together for ten minutes while you pay.</p>
    <ActionForm label="Hold rooms and continue to payment" submit={async (_data, key) => {
      const booking = await hotelAction<Booking>('POST','/hotel-bookings',{selection:preview.selection,expectedPreviewFingerprint:preview.fingerprint},key);
      router.push('/checkout/Hotel/' + booking.summary.id);
    }} /><Link href="/hotels/bookings">Check existing reservations</Link></section>;
}
interface Assignment { room: Room; adults: string; ages: string }
function Availability({id, stay}: {id: string; stay: Stay}): ReactElement {
  const [page, setPage] = useState(1);
  const [chosen, setChosen] = useState<Assignment[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const actor = useActor();
  const query = new URLSearchParams({...stay, page: String(page)});
  const list = useProductRead<Page<Room>>(propertyPath(id) + '/rooms/available?' + query, 0);
  function change(items: Assignment[]): void { setChosen(items); setPreview(null); }
  function update(id: string, values: Partial<Pick<Assignment,'adults'|'ages'>>): void { change(chosen.map(s => s.room.id === id ? {...s, ...values} : s)); }
  const canBook = actor.kind === 'signedIn' && actor.actor.role === 'RegisteredUser' && !actor.actor.mustChangePassword;
  const selected = new Set(chosen.map(a => a.room.id));
  return <section className="domain-stack"><h2>Available rooms</h2>{list.phase !== 'ready' ? <Loading state={list} /> : <>
    {list.data.total === 0 && <p className="empty-state">No rooms are available for the full stay.</p>}
    {list.data.items.map(room => <article key={room.id} className="panel"><h3>{room.type} · {room.roomNumber}</h3>
      <p>{room.bedCount} beds · Sleeps {room.maxOccupancy}</p><p>{displayUsd(room.nightlyPriceUsdMinor)} per night{room.stayTotalUsdMinor !== undefined && ' · ' + displayUsd(room.stayTotalUsdMinor) + ' for your stay'}</p>
      {canBook && <button type="button" className="secondary" aria-pressed={selected.has(room.id)} onClick={() => change(selected.has(room.id) ? chosen.filter(a => a.room.id !== room.id) : [...chosen,{room, adults:'1',ages:''}])}>{selected.has(room.id) ? 'Remove room ' : 'Select room '}{room.roomNumber}</button>}</article>)}
    <Pager page={page} total={list.data.total} size={list.data.pageSize} change={setPage} /></>}
    {actor.kind === 'signedOut' && <Link className="hero-link" href={'/account?returnTo=' + encodeURIComponent(propertyPath(id) + '?' + new URLSearchParams({...stay}) + '#rooms')}>Sign in to reserve rooms</Link>}
    {actor.kind === 'failed' && <p className="notice error" role="alert">{actor.message}</p>}
    {actor.kind === 'signedIn' && actor.actor.mustChangePassword && <Link href="/account">Change your temporary password to continue</Link>}
    {canBook && chosen.length > 0 && <section className="panel"><h2>Guests in each room</h2><ActionForm label="Preview reservation" submit={async () => {
      const rooms: RoomGuests[] = chosen.map(a => {
        const parts = a.ages.trim() === '' ? [] : a.ages.split(',').map(x => x.trim());
        if (parts.some(x => !/^(?:[0-9]|1[0-7])$/.test(x))) throw new Error('Enter each child’s age from 0 to 17, separated by commas.');
        return {roomId:a.room.id, adultCount:Number(a.adults), childrenAges: parts.map(Number)};
      });
      setPreview(await hotelAction<Preview>('POST','/hotel-bookings/preview',{hotelId:id, checkInDate:stay.checkInDate,checkOutDate:stay.checkOutDate,rooms},null));
    }}>{chosen.map(a => <fieldset key={a.room.id}><legend>{a.room.type} · {a.room.roomNumber}</legend><div className="domain-grid">
      <label>Adults<input type="number" min={0} max={a.room.maxOccupancy} value={a.adults} onChange={e => update(a.room.id,{adults:e.target.value})} required /></label>
      <label>Children’s ages, separated by commas<input value={a.ages} onChange={e => update(a.room.id,{ages:e.target.value})} placeholder="e.g. 4, 12" /></label></div></fieldset>)}</ActionForm></section>}
    {preview && <ReservationPreview key={preview.fingerprint} preview={preview} />}</section>;
}
export function HotelDetail({id,query}: {id: string; query: string}): ReactElement {
  const stay = readStay(new URLSearchParams(query));
  const dated = Boolean(stay.checkInDate && stay.checkOutDate);
  const state = useProductRead<Hotel>(propertyPath(id) + (dated ? '?' + new URLSearchParams({...stay}) : ''), 0);
  const actor = useActor();
  if (state.phase !== 'ready') return <Loading state={state} />;
  const hotel = state.data;
  return <div className="domain-stack"><header><Link className="back-link" href="/hotels">Hotel search</Link><p className="eyebrow">{hotel.starClass}-star hotel · {hotel.countryCode}</p>
    <h1>{hotel.name}</h1><p>{hotel.address}</p><p>{hotel.ratingCount ? hotel.averageRating + ' / 5 · ' + hotel.ratingCount + ' ratings' : 'No ratings yet'}</p></header>
    <ImageGallery images={hotel.photos} label={hotel.name} />
    <section className="panel"><h2>About the property</h2>{hotel.description && <p>{hotel.description}</p>}{hotel.amenities.length > 0 && <p>{hotel.amenities.join(' · ')}</p>}
      {hotel.policies ? <Policies policies={hotel.policies} /> : <p>Stay policies have not been configured.</p>}
      {actor.kind === 'signedIn' && actor.actor.role === 'RegisteredUser' && !actor.actor.mustChangePassword && <ActionForm label="Save to favourites" submit={async (_d,key) => {await saveFavourite('Hotel',id,key); return 'Hotel saved to your favourites.';}} />}
    </section><section id="rooms" className="panel"><h2>Your stay</h2><form action={propertyPath(id) + '#rooms'} method="get"><StayFields stay={stay} /><button>Check availability</button></form></section>
    {dated && <Availability key={query} id={id} stay={stay} />}<Reviews id={id} actor={actor} /></div>;
}
