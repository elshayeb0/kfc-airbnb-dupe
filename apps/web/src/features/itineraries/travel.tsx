'use client';

import Link from 'next/link';
import { Select } from '../../components/ui/form-controls';
import { ValidationScope, ValidatedInput, ValidatedSelect, useQueryFeedback } from '../foundation/validation-scope';
import { BedDouble, Link2, Plane } from 'lucide-react';
import { Button } from '../../components/ui/button';
import { ProductDisclosure, ProductSurface } from '../../components/ui/product-workflow';
import product from '../../components/ui/product-workflow.module.css';
import { useState, type FormEvent, type ReactElement } from 'react';
import { cabinClasses, readable, formatPlatformMoney, type Flight, type SearchResults } from '../../lib/flight-api';
import type { Hotel, Stay } from '../../lib/hotels-api';
import { field, filterQuery, save, type BookingLink, type Day, type Itinerary, type Page } from '../../lib/planner-api';
import { DaySelect } from './budget';
import { RefSelect, usePlaceName } from './references';
import { ActionForm, Paged, Remove, Resource } from './workflow';

function FlightsList({ title, flights }: { title: string; flights: Page<Flight> }): ReactElement {
  return <><h3>{title}</h3>{!flights.items.length && <p>No matching flights on this page.</p>}<ul className="planner-rows">{flights.items.map(flight => <li key={flight.id}>
    <Link href={`/flights/${flight.id}`}>{flight.airline.name} · {flight.flightNumber}</Link><p>{flight.departureAirport.id} → {flight.arrivalAirport.id} · {flight.departureLocal.date} at {flight.departureLocal.time}</p>
    {flight.cabins.map(cabin => <span key={cabin.cabinClass}>{readable(cabin.cabinClass)} {formatPlatformMoney(cabin.fareMinor)} · {cabin.availableSeats} seats<br /></span>)}
  </li>)}</ul></>;
}
function FlightSearch({ trip }: { trip: Itinerary }): ReactElement {
  const [type, setType] = useState('OneWay'); const [query, setQuery] = useState(''); const [page, setPage] = useState(1);
  const city = usePlaceName('cities');
  const feedback = useQueryFeedback();
  return <ProductDisclosure
      variant="card"
      title={`Flights to ${city(trip.days[0]!.cityId)}`}
      description="Find a flight for your itinerary"
      icon={<Plane />}
    ><ValidationScope errors={feedback.fields}><form className={product.fieldGrid} onChange={feedback.clear} onSubmit={event => { event.preventDefault(); feedback.begin(); const data = new FormData(event.currentTarget); if (type === 'RoundTrip' && field(data, 'returnDate') < field(data, 'outboundDate')) { feedback.invalid('returnDate', 'Return date cannot be before the outbound date.'); return; } setPage(1); setQuery(filterQuery(data)); }}>
    <RefSelect appearance="product" kind="airports" name="originAirportCode" label="Fly from" required /><label>Trip type<ValidatedSelect appearance="product" name="trip" value={type} onChange={event => setType(event.target.value)}><option value="OneWay">One way</option><option value="RoundTrip">Round trip</option></ValidatedSelect></label>
    <label>Outbound date<ValidatedInput appearance="product" type="date" name="outboundDate" defaultValue={trip.startDate} required /></label>{type === 'RoundTrip' && <label>Return date<ValidatedInput appearance="product" type="date" name="returnDate" defaultValue={trip.days.at(-1)?.date} required /></label>}
    <label>Passengers<ValidatedInput appearance="product" type="number" name="passengerCount" min={1} defaultValue={1} required /></label><label>Cabin<ValidatedSelect appearance="product" name="cabinClass"><option value="">Any cabin</option>{cabinClasses.map(value => <option value={value} key={value}>{readable(value)}</option>)}</ValidatedSelect></label>
    <Button appearance="product" type="submit">Find flights</Button></form></ValidationScope>{query && <Resource<SearchResults> path={`/itineraries/${trip.id}/flights?${query}&page=${page}`} revision={0} onFailure={feedback.capture}>{result => <>
      <FlightsList title="Outbound flights" flights={result.outbound} />{result.return && <FlightsList title="Return flights" flights={result.return} />}
      <nav className="pagination" aria-label="Itinerary flight results"><button disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>Page {page}<button disabled={Math.max(result.outbound.total, result.return?.total ?? 0) <= page * result.outbound.pageSize} onClick={() => setPage(page + 1)}>Next</button></nav>
    </>}</Resource>}</ProductDisclosure>;
}
type HotelSearchState =
  | { kind: 'idle' }
  | { kind: 'error'; message: string }
  | { kind: 'searched'; query: string; stay: Stay };

/** ITN-25 uses calendar dates. Advance in UTC so a local time-zone offset cannot shift the stay. */
function dayAfter(date: string): string {
  const next: Date = new Date(`${date}T00:00:00.000Z`);
  return new Date(next.setUTCDate(next.getUTCDate() + 1)).toISOString().slice(0, 10);
}

function HotelSearch({ trip }: { trip: Itinerary }): ReactElement {
  const [search, setSearch] = useState<HotelSearchState>({ kind: 'idle' });
  const feedback = useQueryFeedback();
  const city = usePlaceName('cities');
  const groupStarts: Day[] = trip.days.filter((day, index, days) => index === 0 || days[index - 1]?.cityId !== day.cityId);

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault();
    feedback.begin();
    const data: FormData = new FormData(event.currentTarget);
    const groupId: string = field(data, 'groupFirstDayId');
    const groupIndex: number = groupStarts.findIndex(day => day.id === groupId);
    const firstDay: Day | undefined = groupStarts[groupIndex];
    const lastDay: Day | undefined = trip.days.at(-1);
    if (!firstDay || !lastDay) {
      feedback.invalid('groupFirstDayId', 'Choose a city stay from this itinerary.');
      setSearch({ kind: 'error', message: 'Choose a city stay from this itinerary.' });
      return;
    }
    setSearch({
      kind: 'searched',
      query: filterQuery(data),
      stay: {
        checkInDate: firstDay.date,
        checkOutDate: groupStarts[groupIndex + 1]?.date ?? dayAfter(lastDay.date),
        guests: field(data, 'guests'),
        rooms: field(data, 'rooms')
      }
    });
  }

  return <ProductDisclosure
      variant="card"
      title="Hotels for a city stay"
      description="Find accommodation for your travel dates"
      icon={<BedDouble />}
    ><ValidationScope errors={feedback.fields}><form className={product.fieldGrid} onChange={feedback.clear} onSubmit={submit}>
    <label>City stay<ValidatedSelect appearance="product" name="groupFirstDayId" required>{groupStarts.map(day => <option key={day.id} value={day.id}>{city(day.cityId)} · from {day.date}</option>)}</ValidatedSelect></label>
    <label>Guests<ValidatedInput appearance="product" name="guests" type="number" min={1} defaultValue={1} required /></label><label>Rooms<ValidatedInput appearance="product" name="rooms" type="number" min={1} defaultValue={1} required /></label>
    <Button appearance="product" type="submit">Find hotels</Button></form></ValidationScope>
    {search.kind === 'error' && <p role="alert" className="notice error">{search.message}</p>}
    {search.kind === 'searched' && <>
      <p>Check-in {search.stay.checkInDate} · Check-out {search.stay.checkOutDate}</p>
      <Paged<Hotel> key={search.query} path={`/itineraries/${trip.id}/hotels?${search.query}`} revision={0} onFailure={feedback.capture} name="Hotel results" empty="No stays match these dates and guests.">{hotel => <li key={hotel.id}>
        <Link href={{ pathname: `/hotels/${hotel.id}`, query: { ...search.stay } }}>{hotel.name}</Link>
        <p>{hotel.address}</p>{hotel.cheapestQualifyingNightlyPriceMinor !== null && <p>From {formatPlatformMoney(hotel.cheapestQualifyingNightlyPriceMinor)} per night</p>}
      </li>}</Paged>
    </>}</ProductDisclosure>;
}
export function TripTravel({ trip }: { trip: Itinerary }): ReactElement {
  return <ProductSurface title="Find travel for these dates" plain>
    <div className={product.searchGrid}>
      <FlightSearch trip={trip} />
      <HotelSearch trip={trip} />
    </div>
  </ProductSurface>;
}
interface BookingChoice { summary: { id: string; reference: string | null; providerName: string; status: string } }
function LinkForm({ trip, kind, done }: { trip: Itinerary; kind: 'Flight' | 'Hotel'; done: () => void }): ReactElement {
  const path = kind === 'Flight' ? '/flight-bookings' : '/hotel-bookings';
  const [group, setGroup] = useState('Upcoming');
  return <><label>Booking group<Select appearance="product" value={group} onChange={event => setGroup(event.target.value)}><option>Upcoming</option><option>Past</option></Select></label>
    <Paged<BookingChoice> key={group} path={`${path}?group=${group}`} revision={0} name={`${kind} bookings`} empty="No bookings in this group.">{({ summary }) => <li key={summary.id}><strong>{summary.reference ?? summary.providerName}</strong> · {summary.status}
      {['Confirmed','Completed'].includes(summary.status) && <ActionForm appearance="product" label="Link to itinerary day" action={(data, key) => save('POST', `/itineraries/${trip.id}/bookings`, { bookingKind: kind, bookingId: summary.id, dayId: field(data, 'dayId') }, key)} done={done}><DaySelect days={trip.days} /></ActionForm>}
    </li>}</Paged></>;
}
export function LinkedBookings({ trip, revision, done }: { trip: Itinerary; revision: number; done: () => void }): ReactElement {
  const [kind, setKind] = useState<'Flight' | 'Hotel'>('Flight'); const [open, setOpen] = useState(false);
  return <ProductSurface title="Linked bookings"><Paged<BookingLink> path={`/itineraries/${trip.id}/bookings`} revision={revision} name="Linked bookings" empty="No bookings linked to this trip.">{link => <li key={link.id}>
    <strong>{link.bookingKind} · {link.bookingReference ?? link.bookingStatus}</strong><p>{link.bookingStatus} · Day {trip.days.find(day => day.id === link.dayId)?.position}</p>
    <p>{link.countsInBudget ? `${link.currency} ${link.amount} in budget` : 'Excluded from budget'}</p>
    <Remove appearance="product" path={`/itineraries/${trip.id}/bookings/${link.id}`} label="Unlink booking" description="Remove the itinerary link. The reservation stays in your account." done={done} />
  </li>}</Paged>{trip.days.length > 0 && <ProductDisclosure
      title="Link one of my bookings"
      icon={<Link2 />}
      onToggle={event => setOpen(event.currentTarget.open)}
    >{open && <><label>Booking type<Select appearance="product" value={kind} onChange={event => setKind(event.target.value === 'Flight' ? 'Flight' : 'Hotel')}><option>Flight</option><option>Hotel</option></Select></label><LinkForm key={kind} kind={kind} trip={trip} done={done} /></>}</ProductDisclosure>}</ProductSurface>;
}
