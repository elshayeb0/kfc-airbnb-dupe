'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState, type ReactElement } from 'react';
import { saveFavourite } from '../../lib/accounts-api';
import { downloadTravel } from '../../lib/flight-api';
import { field, save, type Day, type Itinerary } from '../../lib/planner-api';
import { ReportForm } from '../community/report-form';
import { canWriteStories, useActor } from '../community/use-actor';
import { Budget, TransportCosts } from './budget';
import { ItineraryFields, itineraryInput } from './collections';
import { DayContent } from './day-content';
import { RefSelect, usePlaceName } from './references';
import { LinkedBookings, TripTravel } from './travel';
import { ActionForm, Remove, Resource, TravelerGate } from './workflow';

function DayForm({ trip, day, done }: { trip: Itinerary; day?: Day; done: () => void }): ReactElement {
  return <ActionForm label={day ? 'Save day' : 'Add day'} action={(data, key) => {
    const input = { cityId: field(data, 'cityId'), notes: field(data, 'notes') };
    return day ? save('PATCH', `/itineraries/${trip.id}/days/${day.id}`, input) : save('POST', `/itineraries/${trip.id}/days`, input, key);
  }} done={done}><RefSelect kind="cities" label="City" name="cityId" required initial={day?.cityId} filter={item => trip.countryCodes.includes(item.countryCode ?? '')} />
    <label>Day notes<textarea name="notes" maxLength={1000} defaultValue={day?.notes} /></label></ActionForm>;
}
function Reorder({ trip, day, done }: { trip: Itinerary; day: Day; done: () => void }): ReactElement {
  return <ActionForm label="Move day" action={data => {
    const position = Number(field(data, 'position')) - 1;
    const ids = trip.days.filter(item => item.id !== day.id).map(item => item.id);
    return save('PATCH', `/itineraries/${trip.id}/days/reorder`, { dayIds: [...ids.slice(0, position), day.id, ...ids.slice(position)] });
  }} done={done}><label>Day position<select name="position" defaultValue={day.position}>{trip.days.map(item => <option value={item.position} key={item.id}>{item.position}</option>)}</select></label></ActionForm>;
}
function PublicActions({ trip }: { trip: Itinerary }): ReactElement {
  const actor = useActor(); const router = useRouter();
  if (actor.kind === 'failed') return <p role="alert">{actor.message}</p>;
  if (actor.kind !== 'signedIn' || !canWriteStories(actor.actor)) return actor.kind === 'signedOut' ? <Link href="/account">Sign in to save a copy</Link> : <></>;
  return <div className="action-row"><ActionForm label="Clone to my studio" action={async (_, key) => {
    const copy = await save('POST', `/itineraries/${trip.id}/clone`, {}, key) as Itinerary; router.push(`/itineraries/${copy.id}`);
  }} /><ActionForm label="Save to favourites" action={(_, key) => saveFavourite('Itinerary', trip.id, key)} />
    {actor.actor.id !== trip.owner.id && <ReportForm targetKind="Itinerary" targetId={trip.id} />}</div>;
}
function TripView({ id, owner }: { id: string; owner: boolean }): ReactElement {
  const router = useRouter(); const [revision, setRevision] = useState(0); const done = (): void => setRevision(value => value + 1);
  const city = usePlaceName('cities'); const country = usePlaceName('countries');
  const base = `${owner ? '/itineraries' : '/itineraries/public'}/${encodeURIComponent(id)}`;
  return <Resource<Itinerary> path={base} revision={revision}>{trip => <>
    <header className="planner-title"><Link href={owner ? '/itineraries/mine' : '/itineraries'}>← {owner ? 'My studio' : 'Public itineraries'}</Link><p className="eyebrow">{trip.countryCodes.map(country).join(' · ')}</p>
      <h1>{trip.title}</h1><p>{trip.startDate} · {trip.days.length} {trip.days.length === 1 ? 'day' : 'days'} · By {trip.owner.name} · {trip.visibility}{trip.moderationState === 'Hidden' && ' · Hidden by moderation'}</p>
      {trip.cloneAttribution && <p>Originally by {trip.cloneAttribution.originalAuthor.name}. Copied from {trip.cloneAttribution.sourceAuthor.name}.</p>}
      {owner ? <><ActionForm label="Download itinerary PDF" action={() => downloadTravel(`${base}/pdf`, `itinerary-${trip.id}.pdf`)} />{trip.visibility === 'Public' && trip.moderationState === 'Visible' && <Link href={`/itineraries/public/${trip.id}`}>Open public view</Link>}</> : <PublicActions trip={trip} />}
    </header><div className="planner-columns"><div className="domain-stack"><section className="panel"><h2>Day by day</h2>
      {trip.days.length === 0 && <p>No days planned yet.</p>}<ol className="planner-rows">{trip.days.map(day => <li key={day.id}>
        <p className="eyebrow">Day {day.position} · {day.date}</p><h3>{city(day.cityId)}</h3>{day.notes && <p>{day.notes}</p>}
        <DayContent base={base} day={day} owner={owner} revision={revision} done={done} />{owner && <details className="planner-fold"><summary>Edit day {day.position}</summary>
          <DayForm key={JSON.stringify(day)} trip={trip} day={day} done={done} />{trip.days.length > 1 && <Reorder key={day.position} trip={trip} day={day} done={done} />}
          <Remove path={`${base}/days/${day.id}`} label="Delete day" description="Delete this day and its activities, expenses and booking links." done={done} />
        </details>}</li>)}</ol>
      {owner && trip.days.length < 60 && <details className="planner-fold" open={trip.days.length === 0 || undefined}><summary>New day</summary><DayForm trip={trip} done={done} /></details>}
    </section>{owner && <><TransportCosts trip={trip} revision={revision} done={done} /><LinkedBookings trip={trip} revision={revision} done={done} /></>}</div>
    <div className="domain-stack"><Budget base={base} revision={revision} />{owner && <>{trip.days.length > 0 && <TripTravel key={`${trip.startDate}-${trip.days.map(day => day.cityId).join('-')}`} trip={trip} />}
      <section className="panel"><h2>Trip settings</h2><details className="planner-fold"><summary>Edit itinerary</summary><ActionForm key={`${trip.title}-${trip.startDate}-${trip.countryCodes.join()}-${trip.visibility}`} label="Save itinerary" action={data => save('PATCH', base, { ...itineraryInput(data), visibility: field(data, 'visibility') })} done={done}>
        <ItineraryFields trip={trip} /><label>Visibility<select name="visibility" defaultValue={trip.visibility}><option>Private</option><option>Public</option></select></label></ActionForm></details>
        <Remove label="Delete itinerary" path={base} description={`Permanently delete ${trip.title} and its contents.`} done={() => router.replace('/itineraries/mine')} /></section></>}
    </div></div></>}</Resource>;
}
export function Studio({ id }: { id: string }): ReactElement { return <TravelerGate><TripView id={id} owner /></TravelerGate>; }
export function PublicTrip({ id }: { id: string }): ReactElement { return <TripView id={id} owner={false} />; }
