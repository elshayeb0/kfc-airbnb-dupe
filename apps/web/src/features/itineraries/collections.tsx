'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type ReactElement } from 'react';
import { field, filterQuery, save, type Itinerary } from '../../lib/planner-api';
import { RefSelect, usePlaceName } from './references';
import { ActionForm, Paged, TravelerGate } from './workflow';

export function ItineraryFields({ trip }: { trip?: Itinerary }): ReactElement {
  return <><label>Itinerary title<input name="title" defaultValue={trip?.title} maxLength={100} required /></label>
    <label>Start date<input type="date" name="startDate" defaultValue={trip?.startDate} required /></label>
    <RefSelect kind="countries" label="Destination countries (choose one or more)" name="countryCodes" initial={trip?.countryCodes} multiple required />
  </>;
}
export function itineraryInput(data: FormData): { title: string; startDate: string; countryCodes: string[] } {
  return { title: field(data, 'title'), startDate: field(data, 'startDate'), countryCodes: data.getAll('countryCodes').map(String) };
}

function TripList({ path, owner }: { path: string; owner: boolean }): ReactElement {
  const name = usePlaceName('countries');
  return <Paged<Itinerary> key={path} path={path} revision={0} name="Itineraries" empty={owner ? 'Your itineraries will appear here once you create a trip.' : 'No public itineraries match this search.'}>{trip => <li key={trip.id}>
    <p className="eyebrow">{trip.countryCodes.map(name).join(' · ')}</p><h3><Link href={`/itineraries/${owner ? '' : 'public/'}${trip.id}`}>{trip.title}</Link></h3>
    <p>{trip.startDate} · {trip.days.length} {trip.days.length === 1 ? 'day' : 'days'} · {owner ? trip.visibility : trip.owner.name}</p>
  </li>}</Paged>;
}

export function PublicCollection(): ReactElement {
  const [query, setQuery] = useState('');
  return <><header className="planner-title"><h1>Itineraries</h1><Link href="/itineraries/mine">My itinerary studio →</Link></header>
    <section className="panel"><h2>Explore public trips</h2><form onSubmit={event => { event.preventDefault(); setQuery(filterQuery(new FormData(event.currentTarget))); }}>
      <label>Search itineraries<input name="keyword" type="search" placeholder="Title, country or city" maxLength={100} /></label>
      <details className="planner-fold"><summary>Filter by place and duration</summary><div className="domain-grid">
        <RefSelect kind="countries" name="countryCode" label="Country" /><RefSelect kind="cities" name="cityId" label="City" />
        <label>Minimum days<input type="number" min="0" max="60" name="minDays" /></label><label>Maximum days<input type="number" min="0" max="60" name="maxDays" /></label>
      </div></details><button>Search public trips</button></form>
      <TripList path={`/itineraries/public/search?${query}`} owner={false} />
    </section></>;
}

export function OwnCollection(): ReactElement {
  const router = useRouter();
  return <><header className="planner-title"><h1>Itinerary studio</h1><Link href="/itineraries">Explore public trips →</Link></header><TravelerGate><div className="planner-columns">
    <section className="panel"><h2>My itineraries</h2><TripList path="/itineraries" owner /></section>
    <section className="panel"><h2>Start a private itinerary</h2><ActionForm label="Create itinerary" action={async (data, key) => {
      const trip = await save('POST', '/itineraries', itineraryInput(data), key) as Itinerary; router.push(`/itineraries/${trip.id}`);
    }}><ItineraryFields /></ActionForm></section>
  </div></TravelerGate></>;
}
