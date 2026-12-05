'use client';

import Link from 'next/link';
import { useState, type ReactElement } from 'react';
import { cabinClasses, readable, usd, type Flight, type SearchResults } from '../../lib/flight-api';
import type { Hotel } from '../../lib/hotels-api';
import { field, filterQuery, save, type BookingLink, type Itinerary, type Page } from '../../lib/planner-api';
import { DaySelect } from './budget';
import { RefSelect, usePlaceName } from './references';
import { ActionForm, Paged, Remove, Resource } from './workflow';

function FlightsList({ title, flights }: { title: string; flights: Page<Flight> }): ReactElement {
  return <><h3>{title}</h3>{!flights.items.length && <p>No matching flights on this page.</p>}<ul className="planner-rows">{flights.items.map(flight => <li key={flight.id}>
    <Link href={`/flights/${flight.id}`}>{flight.airline.name} · {flight.flightNumber}</Link><p>{flight.departureAirport.id} → {flight.arrivalAirport.id} · {flight.departureLocal.date} at {flight.departureLocal.time}</p>
    {flight.cabins.map(cabin => <span key={cabin.cabinClass}>{readable(cabin.cabinClass)} {usd(cabin.fareUsdMinor)} · {cabin.availableSeats} seats<br /></span>)}
  </li>)}</ul></>;
}
function FlightSearch({ trip }: { trip: Itinerary }): ReactElement {
  const [type, setType] = useState('OneWay'); const [query, setQuery] = useState(''); const [page, setPage] = useState(1);
  const city = usePlaceName('cities');
  return <details className="planner-fold"><summary>Flights to {city(trip.days[0]!.cityId)}</summary><form onSubmit={event => { event.preventDefault(); setPage(1); setQuery(filterQuery(new FormData(event.currentTarget))); }}>
    <RefSelect kind="airports" name="originAirportCode" label="Fly from" required /><label>Trip type<select name="trip" value={type} onChange={event => setType(event.target.value)}><option value="OneWay">One way</option><option value="RoundTrip">Round trip</option></select></label>
    <label>Outbound date<input type="date" name="outboundDate" defaultValue={trip.startDate} required /></label>{type === 'RoundTrip' && <label>Return date<input type="date" name="returnDate" defaultValue={trip.days.at(-1)?.date} required /></label>}
    <label>Passengers<input type="number" name="passengerCount" min={1} defaultValue={1} required /></label><label>Cabin<select name="cabinClass"><option value="">Any cabin</option>{cabinClasses.map(value => <option value={value} key={value}>{readable(value)}</option>)}</select></label>
    <button>Find flights</button></form>{query && <Resource<SearchResults> path={`/itineraries/${trip.id}/flights?${query}&page=${page}`} revision={0}>{result => <>
      <FlightsList title="Outbound flights" flights={result.outbound} />{result.return && <FlightsList title="Return flights" flights={result.return} />}
      <nav className="pagination" aria-label="Itinerary flight results"><button disabled={page <= 1} onClick={() => setPage(page - 1)}>Previous</button>Page {page}<button disabled={Math.max(result.outbound.total, result.return?.total ?? 0) <= page * result.outbound.pageSize} onClick={() => setPage(page + 1)}>Next</button></nav>
    </>}</Resource>}</details>;
}
function HotelSearch({ trip }: { trip: Itinerary }): ReactElement {
  const [query, setQuery] = useState(''); const city = usePlaceName('cities');
  const groupStarts = trip.days.filter((day, index, days) => index === 0 || days[index - 1]?.cityId !== day.cityId);
  return <details className="planner-fold"><summary>Hotels for a city stay</summary><form onSubmit={event => { event.preventDefault(); setQuery(filterQuery(new FormData(event.currentTarget))); }}>
    <label>City stay<select name="groupFirstDayId" required>{groupStarts.map(day => <option key={day.id} value={day.id}>{city(day.cityId)} · from {day.date}</option>)}</select></label>
    <label>Guests<input name="guests" type="number" min={1} defaultValue={1} required /></label><label>Rooms<input name="rooms" type="number" min={1} defaultValue={1} required /></label>
    <button>Find hotels</button></form>{query && <Paged<Hotel> key={query} path={`/itineraries/${trip.id}/hotels?${query}`} revision={0} name="Hotel results" empty="No stays match these dates and guests.">{hotel => <li key={hotel.id}>
      <Link href={`/hotels/${hotel.id}`}>{hotel.name}</Link><p>{hotel.address}</p>{hotel.cheapestQualifyingNightlyPriceUsdMinor !== null && <p>From {usd(hotel.cheapestQualifyingNightlyPriceUsdMinor)} per night</p>}
    </li>}</Paged>}</details>;
}
export function TripTravel({ trip }: { trip: Itinerary }): ReactElement {
  return <section className="panel"><h2>Find travel for these dates</h2><FlightSearch trip={trip} /><HotelSearch trip={trip} /></section>;
}
interface BookingChoice { summary: { id: string; reference: string | null; providerName: string; status: string } }
function LinkForm({ trip, kind, done }: { trip: Itinerary; kind: 'Flight' | 'Hotel'; done: () => void }): ReactElement {
  const path = kind === 'Flight' ? '/flight-bookings' : '/hotel-bookings';
  const [group, setGroup] = useState('Upcoming');
  return <><label>Booking group<select value={group} onChange={event => setGroup(event.target.value)}><option>Upcoming</option><option>Past</option></select></label>
    <Paged<BookingChoice> key={group} path={`${path}?group=${group}`} revision={0} name={`${kind} bookings`} empty="No bookings in this group.">{({ summary }) => <li key={summary.id}><strong>{summary.reference ?? summary.providerName}</strong> · {summary.status}
      {['Confirmed','Completed'].includes(summary.status) && <ActionForm label="Link to itinerary day" action={(data, key) => save('POST', `/itineraries/${trip.id}/bookings`, { bookingKind: kind, bookingId: summary.id, dayId: field(data, 'dayId') }, key)} done={done}><DaySelect days={trip.days} /></ActionForm>}
    </li>}</Paged></>;
}
export function LinkedBookings({ trip, revision, done }: { trip: Itinerary; revision: number; done: () => void }): ReactElement {
  const [kind, setKind] = useState<'Flight' | 'Hotel'>('Flight'); const [open, setOpen] = useState(false);
  return <section className="panel"><h2>Linked bookings</h2><Paged<BookingLink> path={`/itineraries/${trip.id}/bookings`} revision={revision} name="Linked bookings" empty="No bookings linked to this trip.">{link => <li key={link.id}>
    <strong>{link.bookingKind} · {link.bookingReference ?? link.bookingStatus}</strong><p>{link.bookingStatus} · Day {trip.days.find(day => day.id === link.dayId)?.position}</p>
    <p>{link.countsInBudget ? `${link.currency} ${link.amount} in budget` : 'Excluded from budget'}</p>
    <Remove path={`/itineraries/${trip.id}/bookings/${link.id}`} label="Unlink booking" description="Remove the itinerary link. The reservation stays in your account." done={done} />
  </li>}</Paged>{trip.days.length > 0 && <details className="planner-fold" onToggle={event => setOpen(event.currentTarget.open)}><summary>Link one of my bookings</summary>{open && <><label>Booking type<select value={kind} onChange={event => setKind(event.target.value === 'Flight' ? 'Flight' : 'Hotel')}><option>Flight</option><option>Hotel</option></select></label><LinkForm key={kind} kind={kind} trip={trip} done={done} /></>}</details>}</section>;
}
