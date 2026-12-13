'use client';

import { TransactionHeading, TransactionLedger } from '../../components/ui/product-workflow';

import { PaginatedList } from '../../components/ui/paginated-list';

import { ValidationScope, ValidatedInput, validationFailure, IndexedFields } from '../foundation/validation-scope';

import Link from 'next/link';
import { ArrowRight, BedDouble, Building2, CalendarDays, Check, MapPin, ShieldCheck, UserRound } from 'lucide-react';
import { useState, type ReactElement } from 'react';
import type { ApiFieldError } from '../../lib/api';
import { useRouter } from 'next/navigation';
import { formatPlatformMoney, hotelAction, propertyPath, type Booking, type Hotel, type HotelPolicies, type Page, type Preview, type Room, type RoomGuests, type RoomQuote, type Stay } from '../../lib/hotels-api';
import { saveFavourite } from '../../lib/accounts-api';
import { useActor } from '../community/use-actor';
import { ActionForm, Loading, Pager, useProductRead } from '../accounts/product-data';
import discovery from '../catalog-discovery.module.css';
import workspace from './hotel-detail-workspace.module.css';
import { PropertyRating, readStay, StayFields } from './hotel-search';
import { PropertyGallery } from './property-gallery';
import { Reviews } from './reviews';
import { Button, ButtonLink } from '../../components/ui/button';

export function Policies({policies}: {policies: HotelPolicies}): ReactElement {
  return <div><p>Check-in {policies.checkInTime} · Check-out {policies.checkOutTime} ({policies.timeZone})</p>
    <h3>Cancellation policy</h3><PaginatedList items={policies.tiers} label="Hotel cancellation tiers">{tiers => <ul>{tiers.map(t => <li key={t.daysBefore}>{t.daysBefore} or more days before check-in · {t.refundPercentage}% refund</li>)}</ul>}</PaginatedList></div>;
}
export function QuotedRooms({rooms}: {rooms: RoomQuote[]}): ReactElement {
  return <PaginatedList items={rooms} label="Quoted rooms">{rows => <ul>{rows.map(q => <li key={q.room.id}><strong>{q.room.type} · {q.room.roomNumber}</strong><br />
    {q.adultCount} adults · {q.childrenAges.length} children{q.childrenAges.length > 0 && ' (ages ' + q.childrenAges.join(', ') + ')'} · {q.nightCount} nights at {formatPlatformMoney(q.nightlyPriceMinor)} · {formatPlatformMoney(q.stayTotalMinor)}</li>)}</ul>}</PaginatedList>;
}
function ReservationPreview({preview}: {preview: Preview}): ReactElement {
  const router = useRouter();
  return <section className={workspace.quote}><h2>Review your reservation</h2><p>{preview.selection.checkInDate} to {preview.selection.checkOutDate}</p><QuotedRooms rooms={preview.rooms} />
    <div className={workspace.policy}><Policies policies={preview.policies} /></div><p className={workspace.quoteTotal}><span>Booking total</span><strong>{formatPlatformMoney(preview.totalMinor)}</strong></p>
    <p className={workspace.hold}><ShieldCheck size={18} aria-hidden="true" /> Continuing holds all selected rooms together for ten minutes while you pay.</p>
    <div className={workspace.primaryForm}><ActionForm label="Hold rooms and continue to payment" submit={async (_data, key) => {
      const booking = await hotelAction<Booking>('POST','/hotel-bookings',{selection:preview.selection,expectedPreviewFingerprint:preview.fingerprint},key);
      router.push('/checkout/Hotel/' + booking.summary.id);
    }} /></div><Link className={workspace.textAction} href="/hotels/bookings">Check existing reservations</Link></section>;
}
interface Assignment { room: Room; adults: string; ages: string }
function Availability({id, stay}: {id: string; stay: Stay}): ReactElement {
  const [page, setPage] = useState(1);
  const [chosen, setChosen] = useState<Assignment[]>([]);
  const [preview, setPreview] = useState<Preview | null>(null);
  const [previewPending, setPreviewPending] = useState(false);
  const actor = useActor();
  const query = new URLSearchParams({...stay, page: String(page)});
  const list = useProductRead<Page<Room>>(propertyPath(id) + '/rooms/available?' + query, 0);
  function change(items: Assignment[]): void { setChosen(items); setPreview(null); }
  function update(id: string, values: Partial<Pick<Assignment,'adults'|'ages'>>): void { change(chosen.map(s => s.room.id === id ? {...s, ...values} : s)); }
  const canBook = actor.kind === 'signedIn' && actor.actor.role === 'RegisteredUser' && !actor.actor.mustChangePassword;
  const selected = new Set(chosen.map(a => a.room.id));
  const capacity = chosen.reduce((sum, a) => sum + a.room.maxOccupancy, 0);
  const requestedGuests = Number(stay.guests);
  const requestedRooms = Number(stay.rooms);
  const estimate = chosen.length > 0 && chosen.every(a => a.room.stayTotalMinor !== undefined)
    ? chosen.reduce((sum, a) => sum + (a.room.stayTotalMinor ?? 0), 0) : null;
  return <section className={workspace.roomWorkspace} aria-labelledby="available-rooms-heading">
    <header className={workspace.sectionHeading}><div><h2 id="available-rooms-heading">Choose your room.</h2><p className={workspace.muted}>{stay.checkInDate} to {stay.checkOutDate} · {stay.guests} {stay.guests === '1' ? 'guest' : 'guests'} · {stay.rooms} {stay.rooms === '1' ? 'room' : 'rooms'}</p></div>{list.phase === 'ready' && <span className={workspace.muted}>{list.data.total} available</span>}</header>
    <div className={workspace.columns}><div className={workspace.roomMain}>
    {list.phase !== 'ready' ? <Loading state={list} /> : <>
    {list.data.total === 0 && <p className="empty-state">No rooms are available for the full stay.</p>}
    <div className={workspace.roomGrid}>{list.data.items.map(room => {
      const active = selected.has(room.id);
      const insufficient = requestedRooms === 1 && room.maxOccupancy < requestedGuests;
      return <article key={room.id} className={workspace.roomCard} data-aero-transaction-option="" data-selected={active}>
      <div className={workspace.roomTop}><span className={workspace.marker}><BedDouble size={23} aria-hidden="true" /></span><div><h3>{room.type}</h3><p className={workspace.muted}>Room {room.roomNumber}</p></div>{active && <Check className={workspace.check} size={19} aria-hidden="true" />}</div>
      <p className={discovery.roomFacts}><span><BedDouble size={16} aria-hidden="true" />{room.bedCount} {room.bedCount === 1 ? 'bed' : 'beds'}</span><span><UserRound size={16} aria-hidden="true" /> Sleeps {room.maxOccupancy}</span></p>
      {insufficient && <p className={workspace.capacityNote}>This room alone cannot accommodate {requestedGuests} guests.</p>}
      <div className={workspace.roomFare}><strong>{formatPlatformMoney(room.nightlyPriceMinor)}</strong><span>per room, per night</span>{room.stayTotalMinor !== undefined && <p>{formatPlatformMoney(room.stayTotalMinor)} for your stay</p>}</div>
      {canBook && <Button appearance="product" tone="secondary" className={workspace.roomSelect} aria-pressed={active} disabled={previewPending} onClick={() => change(active ? chosen.filter(a => a.room.id !== room.id) : [...chosen,{room, adults:'1',ages:''}])}><span>{active ? 'Remove room ' : 'Select room '}{room.roomNumber}</span>{active ? <Check size={16} aria-hidden="true" /> : <ArrowRight size={16} aria-hidden="true" />}</Button>}
      </article>;
    })}</div><Pager page={page} total={list.data.total} size={list.data.pageSize} change={setPage} /></>}
    {actor.kind === 'signedOut' && <Link className="hero-link" href={'/account?returnTo=' + encodeURIComponent(propertyPath(id) + '?' + new URLSearchParams({...stay}) + '#rooms')}>Sign in to reserve rooms</Link>}
    {actor.kind === 'failed' && <p className="notice error" role="alert">{actor.message}</p>}
    {actor.kind === 'signedIn' && actor.actor.mustChangePassword && <Link href="/account">Change your temporary password to continue</Link>}
    {canBook && chosen.length > 0 && <section id="room-guests" className={workspace.guests}><h2>Guests in each room</h2><p className={workspace.muted}>Assign each traveller to a selected room before requesting your final quote.</p><div className={workspace.primaryForm}><ActionForm key={chosen.map(a => a.room.id).join(",")} label="Preview reservation" noValidate onPendingChange={setPreviewPending} submit={async () => {
      const rooms: RoomGuests[] = chosen.map((a,i) => {
        const parts = a.ages.trim() === '' ? [] : a.ages.split(',').map(x => x.trim());
        if (parts.some(x => !/^(?:[0-9]|1[0-7])$/.test(x))) throw validationFailure(`rooms.${i}.childrenAges`, 'Enter each child’s age from 0 to 17, separated by commas.');
        const adultCount = Number(a.adults);
        if (a.adults.trim() === '' || !Number.isSafeInteger(adultCount) || adultCount < 0) throw validationFailure('rooms.' + i + '.adultCount', 'Enter a whole number of adults.');
        if (adultCount + parts.length > a.room.maxOccupancy) throw validationFailure('rooms.' + i + '.adultCount', 'The assigned guests exceed this room’s maximum occupancy.');
        return {roomId:a.room.id, adultCount, childrenAges: parts.map(Number)};
      });
      if (!rooms.some(room => room.adultCount > 0)) throw validationFailure('rooms.0.adultCount', 'A reservation needs at least one adult.');
      setPreview(await hotelAction<Preview>('POST','/hotel-bookings/preview',{hotelId:id, checkInDate:stay.checkInDate,checkOutDate:stay.checkOutDate,rooms},null));
    }}><IndexedFields items={chosen} label="Room guest assignments" prefix="rooms" rowKey={a => a.room.id}>{(a,i) => <fieldset key={a.room.id}><legend>{a.room.type} · {a.room.roomNumber}</legend><div className="domain-grid">
      <label>Adults<ValidatedInput validationField={`rooms.${i}.adultCount`} appearance="product" type="number" min={0} max={a.room.maxOccupancy} value={a.adults} onChange={e => update(a.room.id,{adults:e.target.value})} required /></label>
      <label>Children’s ages, separated by commas<ValidatedInput validationField={`rooms.${i}.childrenAges`} appearance="product" value={a.ages} onChange={e => update(a.room.id,{ages:e.target.value})} placeholder="e.g. 4, 12" /></label></div></fieldset>}</IndexedFields></ActionForm></div></section>}
    {preview && <ReservationPreview key={preview.fingerprint} preview={preview} />}</div>
    <TransactionLedger className={workspace.rail} aria-label="Stay selection summary"><h2>Your selection</h2><p className={workspace.stayDates}><CalendarDays size={18} aria-hidden="true" /> {stay.checkInDate} — {stay.checkOutDate}</p>
      <dl className={workspace.facts}><div><dt>Requested</dt><dd>{stay.guests} guests · {stay.rooms} {requestedRooms === 1 ? 'room' : 'rooms'}</dd></div><div><dt>Selected rooms</dt><dd>{chosen.length}</dd></div><div><dt>Selected capacity</dt><dd>{capacity} guests</dd></div></dl>
      {chosen.length > 0 && <PaginatedList items={chosen} label="Selected rooms">{rows => <ul className={workspace.selectedList}>{rows.map(a => <li key={a.room.id}><span>{a.room.type} · {a.room.roomNumber}</span><strong>{formatPlatformMoney(a.room.nightlyPriceMinor)} / night</strong></li>)}</ul>}</PaginatedList>}
      <div className={workspace.total} aria-live="polite"><span>{preview ? 'Booking total' : 'Estimated room charges'}</span><strong>{preview ? formatPlatformMoney(preview.totalMinor) : estimate !== null ? formatPlatformMoney(estimate) : '—'}</strong></div>
      {chosen.length === 0 ? <p className={workspace.muted}>Select a room to start building your stay.</p> : <>{(capacity < requestedGuests || chosen.length !== requestedRooms) && <p className={workspace.capacityNote}>Check that your room selection matches your requested guests and rooms.</p>}{!preview && <a className={workspace.textAction} href="#room-guests">Assign guests <ArrowRight size={16} aria-hidden="true" /></a>}</>}
      {!preview && <p className={workspace.muted}>Final charges are calculated by the booking service when you preview your reservation.</p>}
    </TransactionLedger></div></section>;
}
const stayErrors = { HOTEL_STAY_DATES_INVALID: 'checkOutDate', HOTEL_STAY_IN_PAST: 'checkInDate' } as const;
function StayForm({id, stay, errors = []}: {id: string; stay: Stay; errors?: readonly ApiFieldError[]}): ReactElement {
  const [edited, setEdited] = useState(false);
  return <ValidationScope errors={edited ? [] : errors}><form action={propertyPath(id) + '#rooms'} method="get" className={workspace.stayForm} onChange={() => setEdited(true)}>
    <StayFields stay={stay} onEdit={() => setEdited(true)} /><Button appearance="product" tone="primary" type="submit">Check availability <ArrowRight size={16} aria-hidden="true" /></Button>
  </form></ValidationScope>;
}
export function HotelDetail({id,query}: {id: string; query: string}): ReactElement {
  const stay = readStay(new URLSearchParams(query));
  const dated = Boolean(stay.checkInDate && stay.checkOutDate);
  const state = useProductRead<Hotel>(propertyPath(id) + (dated ? '?' + new URLSearchParams({...stay}) : ''), 0, stayErrors);
  const actor = useActor();
  if (state.phase === 'error' && state.fields.length > 0) return <div className={workspace.page}><Link href="/hotels">Hotel search</Link><section id="rooms" className={workspace.stayPanel}><h1>Check your stay details</h1><StayForm key={query} id={id} stay={stay} errors={state.fields} /><Loading state={state} /></section></div>;
  if (state.phase !== 'ready') return <Loading state={state} />;
  const hotel = state.data;
  const backQuery = new URLSearchParams({cityId: hotel.cityId, ...stay});
  return <div className={workspace.page}>
    <TransactionHeading
      ancestors={[{label:'Hotel search',href:'/hotels?' + backQuery}]}
      current="Property details"
      title={hotel.name}
      description={<p className={workspace.address}><MapPin size={17} aria-hidden="true"/> {hotel.address}</p>}
      action={<div className={workspace.classification}><span>{hotel.starClass}-star hotel · {hotel.countryCode}</span><PropertyRating hotel={hotel}/></div>}
    />
    <div className={workspace.overview}><div className={workspace.galleryArea}><PropertyGallery key={hotel.id} images={hotel.photos} name={hotel.name} />{hotel.photos.length === 0 && <div className={workspace.noPhoto}><Building2 size={34} aria-hidden="true" /><p>No property photos available.</p></div>}</div>
    <section className={workspace.about}><h2>About the property</h2>{hotel.description && <p className={workspace.description}>{hotel.description}</p>}{hotel.amenities.length > 0 && <PaginatedList items={hotel.amenities} label="Amenities">{(amenities, first) => <ul className={discovery.amenities} aria-label="Amenities">{amenities.map((amenity, index) => <li key={amenity + (first + index)}>{amenity}</li>)}</ul>}</PaginatedList>}
      <details className={workspace.policy}><summary>Stay and cancellation policies</summary>{hotel.policies ? <Policies policies={hotel.policies} /> : <p>Stay policies have not been configured.</p>}</details>
      <ButtonLink tone="primary" href="#rooms">Explore available rooms <ArrowRight size={17} aria-hidden="true" /></ButtonLink>
      {actor.kind === 'signedIn' && actor.actor.role === 'RegisteredUser' && !actor.actor.mustChangePassword && <div className={workspace.favourite}><ActionForm label="Save to favourites" submit={async (_d,key) => {await saveFavourite('Hotel',id,key); return 'Hotel saved to your favourites.';}} /></div>}
    </section></div>
    <section id="rooms" tabIndex={-1} className={workspace.stayPanel}><header className={workspace.sectionHeading}><div><p className={workspace.kicker}><CalendarDays size={16} aria-hidden="true" /> Your stay</p><h2>Dates and guests</h2></div><p className={workspace.muted}>Choose dates and occupancy to see available rooms.</p></header>
      <StayForm key={query} id={id} stay={stay} /></section>
    {dated && <Availability key={query} id={id} stay={stay} />}<Reviews id={id} actor={actor} /></div>;
}
